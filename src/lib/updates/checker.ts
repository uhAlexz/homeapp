import { createHash } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { getDb, type Db } from "@/lib/db/client";
import { notificationEvents, projects, stacks, type Project, type Stack } from "@/lib/db/schema";
import { getDocker, type DockerClient } from "@/lib/docker";
import { runPool } from "@/lib/pool";
import { parseImageRef, type ImageRef } from "@/lib/updates/ref";
import { getStackCompose, getStackEnv, getStackOr404 } from "@/lib/stacks/service";
import { parseCompose } from "@/lib/compose/parse";
import { notify } from "@/lib/notifications/service";

/**
 * Update checker: compares the registry digest each compose image advertises
 * today with the digest the local engine recorded for it (RepoDigests), and
 * reports images that moved on since the last pull. No image content is
 * downloaded — a HEAD on the manifest plus the Docker Hub / registry token
 * flow is all it takes.
 *
 * Results cache for 6h so the stack cards can ask `?stack=<id>` on every
 * project render without hammering registries; `?refresh=1` bypasses.
 *
 * Demo mode (MockDockerClient) pretends the registry answered: jellyfin's
 * digest differs (the demo fixture showing "Update available"), everything
 * else matches its local digest.
 */

const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
/** Remote digest checks in flight at once — registries rate-limit aggressively. */
const REGISTRY_CONCURRENCY = 6;
const MANIFEST_ACCEPT = [
  "application/vnd.docker.distribution.manifest.v2+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.oci.image.index.v1+json",
].join(", ");
const REGISTRY_TIMEOUT_MS = 15_000;

export interface ImageUpdate {
  /** Image as written in the compose file (after .env interpolation). */
  image: string;
  /** Digest the engine recorded for this repo, or null when it was never pulled. */
  current: string | null;
  /** Digest the registry advertises now; null when unknown (skipped/failed). */
  latest: string | null;
  /** True only when both digests are known and differ. */
  outdated: boolean;
  /** Per-image failure — auth, tag not found, network, unparsable reference. */
  error?: string;
}

export interface StackUpdateCheck {
  stackId: string;
  stackName: string;
  projectSlug: string;
  checkedAt: string;
  /** Count of images with outdated === true. */
  outdated: number;
  images: ImageUpdate[];
  /** Stack-level failure (missing/invalid compose file). */
  error?: string;
}

export interface UpdateCheckDeps {
  db?: Db;
  docker?: DockerClient;
  /** Injectable for tests; defaults to globalThis.fetch. */
  fetch?: typeof fetch;
  /** Force the demo fixture path; defaults to `docker.mode === "demo"`. */
  demo?: boolean;
  /** Emit update.available events for newly-seen digests (default true). */
  notifyEvents?: boolean;
  /** Skip the in-memory cache (the ?refresh=1 API flag). */
  force?: boolean;
}

interface CacheState {
  all?: { at: number; results: StackUpdateCheck[] };
  perStack: Map<string, { at: number; result: StackUpdateCheck }>;
}

const g = globalThis as { __homeUpdateCache?: CacheState };
function cacheState(): CacheState {
  g.__homeUpdateCache ??= { perStack: new Map() };
  return g.__homeUpdateCache;
}

/** Tests reset this so fixtures don't leak between cases. */
export function resetUpdateCheckerForTests(): void {
  g.__homeUpdateCache = undefined;
}

// ---------------------------------------------------------------------------
// Local digests
// ---------------------------------------------------------------------------

/** `digestKey("jellyfin/jellyfin:10.9")` → "docker.io/jellyfin/jellyfin" (matches RepoDigest names). */
function digestKey(image: string): string | null {
  const ref = parseImageRef(image);
  return ref ? `${ref.registry}/${ref.repository}` : null;
}

/** Map "registry/repo" → sha256 the engine last pulled, from every image's RepoDigests. */
export async function localDigestMap(docker: DockerClient): Promise<Map<string, string>> {
  const { images } = await docker.diskUsage().catch(() => ({ images: [] as const }));
  const map = new Map<string, string>();
  for (const img of images) {
    for (const d of img.repoDigests ?? []) {
      const at = d.lastIndexOf("@");
      if (at <= 0) continue;
      const key = digestKey(d.slice(0, at));
      const digest = d.slice(at + 1);
      if (key && digest.startsWith("sha256:") && !map.has(key)) map.set(key, digest);
    }
  }
  return map;
}

// ---------------------------------------------------------------------------
// Remote digest (registry v2)
// ---------------------------------------------------------------------------

interface BearerParams {
  realm: string;
  service?: string;
  scope?: string;
}

function parseBearerChallenge(header: string | null): BearerParams | null {
  if (!header || !/^bearer\s/i.test(header)) return null;
  const grab = (key: string) => new RegExp(`${key}="([^"]*)"`).exec(header)?.[1];
  const realm = grab("realm");
  return realm ? { realm, service: grab("service"), scope: grab("scope") } : null;
}

async function fetchToken(f: typeof fetch, url: string): Promise<string | null> {
  const res = await f(url, { signal: AbortSignal.timeout(REGISTRY_TIMEOUT_MS) });
  if (!res.ok) return null;
  const json = (await res.json().catch(() => null)) as { token?: string; access_token?: string } | null;
  return json?.token ?? json?.access_token ?? null;
}

/**
 * HEAD the manifest for `ref` and return its Docker-Content-Digest. Docker Hub
 * gets a preemptive anonymous pull token; every other registry answers a 401
 * Bearer challenge (realm/service/scope) — covers ghcr.io, lscr.io, quay.io…
 * Throws with a short message on transport/auth failures; returns null when
 * the registry answered but published no digest.
 */
export async function remoteDigest(ref: ImageRef, deps: UpdateCheckDeps = {}): Promise<string | null> {
  const f = deps.fetch ?? fetch;
  const host = ref.registry === "docker.io" ? "registry-1.docker.io" : ref.registry;
  const url = `https://${host}/v2/${ref.repository}/manifests/${encodeURIComponent(ref.tag)}`;
  const headers: Record<string, string> = { Accept: MANIFEST_ACCEPT };

  if (ref.registry === "docker.io") {
    const scope = `repository:${ref.repository}:pull`;
    const token = await fetchToken(
      f,
      `https://auth.docker.io/token?service=registry.docker.io&scope=${encodeURIComponent(scope)}`,
    ).catch((err) => {
      throw new Error(`Docker Hub auth failed: ${err instanceof Error ? err.message : String(err)}`);
    });
    if (!token) throw new Error("Docker Hub auth failed.");
    headers.Authorization = `Bearer ${token}`;
  }

  const head = (h: Record<string, string>) =>
    f(url, { method: "HEAD", headers: h, signal: AbortSignal.timeout(REGISTRY_TIMEOUT_MS) });

  let res = await head(headers);
  if (res.status === 401) {
    const challenge = parseBearerChallenge(res.headers.get("www-authenticate"));
    if (!challenge) throw new Error("The registry denied anonymous access.");
    const realm = new URL(challenge.realm);
    if (challenge.service) realm.searchParams.set("service", challenge.service);
    realm.searchParams.set("scope", challenge.scope ?? `repository:${ref.repository}:pull`);
    realm.searchParams.set("client_id", "home");
    const token = await fetchToken(f, realm.toString());
    if (!token) throw new Error("The registry denied anonymous access.");
    headers.Authorization = `Bearer ${token}`;
    res = await head(headers);
  }
  if (res.status === 404) throw new Error("Image or tag not found on the registry.");
  if (!res.ok) throw new Error(`The registry responded ${res.status}.`);

  let digest = res.headers.get("docker-content-digest");
  if (!digest) {
    // Some registries only return the digest header on GET.
    const get = await f(url, { headers, signal: AbortSignal.timeout(REGISTRY_TIMEOUT_MS) });
    digest = get.headers.get("docker-content-digest");
    if (!digest && get.ok) {
      const body = Buffer.from(await get.arrayBuffer());
      digest = `sha256:${createHash("sha256").update(body).digest("hex")}`;
    }
  }
  return digest;
}

/** Demo fixture: only jellyfin reports a moved digest; everything else is up to date. */
function demoLatest(ref: ImageRef, current: string | null): string | null {
  if (!current) return null;
  if (ref.repository === "jellyfin/jellyfin") {
    return `sha256:${createHash("sha256").update(`demo-newer:${ref.repository}:${ref.tag}`).digest("hex")}`;
  }
  return current;
}

// ---------------------------------------------------------------------------
// Stack checks
// ---------------------------------------------------------------------------

async function stackProject(stack: Stack, db: Db): Promise<Project | null> {
  const rows = await db.select().from(projects).where(eq(projects.id, stack.projectId)).limit(1);
  return rows[0] ?? null;
}

/** Compose images for a stack, deduped, env-interpolated; null when the compose can't be read. */
async function stackImages(
  stack: Stack,
  db: Db,
): Promise<{ images: string[]; error?: string }> {
  const compose = await getStackCompose(stack.id, { db });
  if (!compose.content) {
    return { images: [], error: compose.validation.error?.message ?? "This stack has no compose file." };
  }
  const { vars } = stack.composePath ? await getStackEnv(stack.id, { db }) : { vars: [] };
  const env = Object.fromEntries(vars.map((v) => [v.key, v.value]));
  const parsed = parseCompose(compose.content, { env });
  if (!parsed.ok) return { images: [], error: parsed.error.message };
  const images = [...new Set(parsed.model.services.map((s) => s.image).filter((x): x is string => !!x))];
  return { images };
}

/** Emit one update.available event per stack the first time a new digest is seen. */
async function notifyOutdated(
  stack: Stack,
  project: Project | null,
  outdated: ImageUpdate[],
  db: Db,
  deps: UpdateCheckDeps,
): Promise<void> {
  const target = project ? `${project.slug}/${stack.slug}` : stack.name;
  const rows = await db
    .select({ body: notificationEvents.body })
    .from(notificationEvents)
    .where(and(eq(notificationEvents.kind, "update.available"), eq(notificationEvents.target, target)))
    .orderBy(desc(notificationEvents.createdAt))
    .limit(50);
  const seen = new Set(
    rows.flatMap((r) => [...(r.body?.match(/sha256:[0-9a-f]{64}/g) ?? [])]),
  );
  const fresh = outdated.filter((img) => img.latest && !seen.has(img.latest));
  if (fresh.length === 0) return;
  const names = fresh.map((img) => img.image).join(", ");
  await notify(
    db,
    "update.available",
    fresh.length === 1 ? `Update available for ${stack.name}` : `${fresh.length} updates available for ${stack.name}`,
    {
      body: `${names} — new digest${fresh.length > 1 ? "s" : ""} ${fresh.map((i) => i.latest).join(", ")}. Pull and redeploy to update.`,
      target,
      href: project ? `/projects/${project.slug}/containers` : null,
    },
    { fetch: deps.fetch },
  ).catch((err) => console.error("update notification failed", err));
}

/** One compose image → ImageUpdate; per-image registry failures land on `error`. */
async function checkImage(
  image: string,
  local: Map<string, string>,
  demo: boolean,
  deps: UpdateCheckDeps,
): Promise<ImageUpdate> {
  const ref = parseImageRef(image);
  if (!ref) {
    return { image, current: null, latest: null, outdated: false, error: "The image is pinned by digest." };
  }
  const current = local.get(`${ref.registry}/${ref.repository}`) ?? null;
  try {
    const latest = demo ? demoLatest(ref, current) : await remoteDigest(ref, deps);
    return {
      image,
      current,
      latest,
      outdated: current !== null && latest !== null && current !== latest,
    };
  } catch (err) {
    return {
      image,
      current,
      latest: null,
      outdated: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function checkStackUpdates(stackId: string, deps: UpdateCheckDeps = {}): Promise<StackUpdateCheck> {
  const db = deps.db ?? getDb();
  const state = cacheState();
  const hit = state.perStack.get(stackId);
  if (!deps.force && hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.result;

  const docker = deps.docker ?? getDocker();
  const stack = await getStackOr404(stackId, db);
  const project = await stackProject(stack, db);
  const base: StackUpdateCheck = {
    stackId: stack.id,
    stackName: stack.name,
    projectSlug: project?.slug ?? "",
    checkedAt: new Date().toISOString(),
    outdated: 0,
    images: [],
  };

  const { images: imageNames, error } = await stackImages(stack, db);
  if (error) {
    base.error = error;
    state.perStack.set(stackId, { at: Date.now(), result: base });
    return base;
  }
  const local = await localDigestMap(docker);
  const demo = deps.demo ?? docker.mode === "demo";

  base.images = await runPool(imageNames, REGISTRY_CONCURRENCY, (image) =>
    checkImage(image, local, demo, deps),
  );
  base.outdated = base.images.filter((i) => i.outdated).length;

  if (base.outdated > 0 && deps.notifyEvents !== false) {
    await notifyOutdated(stack, project, base.images.filter((i) => i.outdated), db, deps).catch((err) =>
      console.error("update notification failed", err),
    );
  }
  state.perStack.set(stackId, { at: Date.now(), result: base });
  return base;
}

/** All registered stacks; cached for 6h since it touches every registry. */
export async function checkAllUpdates(deps: UpdateCheckDeps = {}): Promise<StackUpdateCheck[]> {
  const db = deps.db ?? getDb();
  const state = cacheState();
  if (!deps.force && state.all && Date.now() - state.all.at < CACHE_TTL_MS) return state.all.results;

  const docker = deps.docker ?? getDocker();
  const demo = deps.demo ?? docker.mode === "demo";
  const rows = await db.select().from(stacks);

  // Phase 1 is local work only (compose parse + env interpolation), so it can
  // fan out freely; per-stack failures land on the stack's `error` field.
  const work = await Promise.all(
    rows.map(async (stack) => {
      const base: StackUpdateCheck = {
        stackId: stack.id,
        stackName: stack.name,
        projectSlug: "",
        checkedAt: new Date().toISOString(),
        outdated: 0,
        images: [],
      };
      let project: Project | null = null;
      let imageNames: string[] = [];
      try {
        project = await stackProject(stack, db);
        base.projectSlug = project?.slug ?? "";
        const found = await stackImages(stack, db);
        if (found.error) base.error = found.error;
        else imageNames = found.images;
      } catch {
        base.error = "The update check failed for this stack.";
      }
      return { stack, project, base, imageNames };
    }),
  );

  // Phase 2: one local digest map, then the union of unique images checked
  // with bounded concurrency — N stacks × M images stay within the pool limit
  // instead of serialising per stack or bursting unbounded.
  const local = await localDigestMap(docker);
  const uniqueImages = [...new Set(work.flatMap((w) => w.imageNames))];
  const updatesByImage = new Map(
    (await runPool(uniqueImages, REGISTRY_CONCURRENCY, (image) => checkImage(image, local, demo, deps))).map(
      (u) => [u.image, u],
    ),
  );

  const results: StackUpdateCheck[] = [];
  for (const { stack, project, base, imageNames } of work) {
    base.images = imageNames.map((image) => updatesByImage.get(image)!);
    base.outdated = base.images.filter((i) => i.outdated).length;
    if (base.outdated > 0 && deps.notifyEvents !== false) {
      await notifyOutdated(stack, project, base.images.filter((i) => i.outdated), db, deps).catch((err) =>
        console.error("update notification failed", err),
      );
    }
    state.perStack.set(stack.id, { at: Date.now(), result: base });
    results.push(base);
  }
  state.all = { at: Date.now(), results };
  return results;
}

/** Convenience for cards: `GET /api/updates` → { stackId → StackUpdateCheck }. */
export function byStack(results: StackUpdateCheck[]): Record<string, StackUpdateCheck> {
  return Object.fromEntries(results.map((r) => [r.stackId, r]));
}
