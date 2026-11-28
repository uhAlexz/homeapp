import { existsSync as fsExistsSync } from "node:fs";
import { eq } from "drizzle-orm";
import type {
  AdapterContext,
  AdapterHealth,
  DiscoveredApp,
  ImportApplyOptions,
  ImportPlan,
  ImportResult,
  ImporterAdapter,
  ImporterConfig,
} from "@/lib/adapters";
import { getDb } from "@/lib/db/client";
import { projects, type Project } from "@/lib/db/schema";
import { getDocker, type DockerClient } from "@/lib/docker";
import type { ContainerSummary } from "@/lib/docker/types";
import { ServiceError } from "@/lib/errors";
import { slugify } from "@/lib/projects/service";
import { createProject, createStack, type StackDeps } from "@/lib/stacks/service";
import { envTextToRecord, errorMessage, namedVolumesOf, normalizeBaseUrl, traefikDomains } from "./shared";

/**
 * Dokploy importer: reads `GET <base>/api/project.all` (x-api-key auth) which
 * nests compose services and applications under each project (flat or under
 * `environments[]` on newer versions); `/api/application.all` is merged in as
 * a fallback for versions that don't nest applications. Per app, `compose.one`
 * / `application.one` provides the deployment name (`appName`), env and domains.
 *
 * Dokploy apps become `local` stacks — one Home project per Dokploy project,
 * one stack per app, `composeProject = appName` so grouping matches the running
 * containers' `com.docker.compose.project` / `com.docker.swarm.service.name`
 * labels. Compose stacks point at `/etc/dokploy/compose/<appName>/code/
 * docker-compose.yml` on the Docker host; when Home can't read it (running in a
 * container without the mount) the stack is still created — grouping works off
 * the label — and the plan + result carry the `-v /etc/dokploy:/etc/dokploy:ro`
 * hint. Swarm apps (gitea/nixpacks applications) have no compose file at all.
 */

export const DRY_RUN_PROJECT_ID = "dry-run";

/** Where Dokploy keeps compose checkouts on the Docker host. */
export const DOKPLOY_COMPOSE_ROOT = "/etc/dokploy/compose";

/** Post-import hint when the Dokploy compose root isn't visible to Home. */
export const DOKPLOY_MOUNT_HINT =
  "Home can't read /etc/dokploy inside its container, so those stacks show a missing compose file. " +
  "Add `-v /etc/dokploy:/etc/dokploy:ro` to the home service in compose.yaml and recreate it to browse and edit their files — grouping and start/stop already work.";

export interface DokployDeps extends StackDeps {
  /** Injectable fetch (tests / fake servers). Default global fetch. */
  fetch?: typeof fetch;
  /** Request timeout in ms (default 15s). */
  timeoutMs?: number;
  /** Injectable readability probe (tests). Default fs.existsSync. */
  existsSync?: (path: string) => boolean;
  /** Dokploy compose root on the Docker host (tests). Default /etc/dokploy/compose. */
  composeRoot?: string;
}

type DokployApiType = "compose" | "application";

interface DokployEntry {
  /** composeId or applicationId. */
  id: string;
  name: string;
  apiType: DokployApiType;
  /** From the project listing (may be refined by the detail record). */
  projectId: string;
  projectName: string;
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** Peel tRPC wrappers (`{result:{data:{json:X}}}` or `[{...}]`) when present. */
function unwrap(data: unknown): unknown {
  if (Array.isArray(data) && data.length === 1 && data[0] && typeof data[0] === "object") {
    return unwrap(data[0]);
  }
  if (data && typeof data === "object" && "result" in data) {
    const result = (data as { result?: unknown }).result;
    if (result && typeof result === "object" && "data" in result) {
      const inner = (result as { data?: unknown }).data;
      if (inner && typeof inner === "object" && "json" in inner) {
        return (inner as { json?: unknown }).json;
      }
    }
  }
  return data;
}

/** `project[key]` plus every `environments[]` `[key]` array, concatenated. */
function nestedServices(project: Record<string, unknown>, key: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const push = (list: unknown) => {
    if (Array.isArray(list)) {
      for (const item of list) if (item && typeof item === "object") out.push(item as Record<string, unknown>);
    }
  };
  push(project[key]);
  if (Array.isArray(project.environments)) {
    for (const env of project.environments) {
      if (env && typeof env === "object") push((env as Record<string, unknown>)[key]);
    }
  }
  return out;
}

function domainHostsOf(one: Record<string, unknown>): string[] {
  const raw = one.domains;
  if (!Array.isArray(raw)) return [];
  const hosts = new Set<string>();
  for (const d of raw) {
    if (d && typeof d === "object" && typeof (d as Record<string, unknown>).host === "string") {
      const h = ((d as Record<string, unknown>).host as string).trim();
      if (h) hosts.add(h);
    }
  }
  return [...hosts];
}

/**
 * Last-resort project name from the appName shape `<project-slug>-<app-slug>-<rand>`:
 * strip the random tail and the app slug, then title-case the project slug.
 */
export function deriveProjectName(appName: string, appSlug: string): string | null {
  let base = appName.trim().replace(/-[a-z0-9]{4,8}$/i, "");
  if (appSlug && base.endsWith(`-${appSlug}`)) base = base.slice(0, -(appSlug.length + 1));
  else base = base.replace(/-[a-z0-9]+$/, "");
  const words = base.replace(/[-_]+/g, " ").trim();
  if (!words) return null;
  return words.replace(/\b\w/g, (c) => c.toUpperCase());
}

/** `unwrap` peels single-element arrays (tRPC wrappers) — rewrap a lone object back into a list. */
function asList(data: unknown): Record<string, unknown>[] {
  if (Array.isArray(data)) return data.filter((x): x is Record<string, unknown> => !!x && typeof x === "object");
  return data && typeof data === "object" ? [data as Record<string, unknown>] : [];
}

export class DokployImporter implements ImporterAdapter {
  readonly id = "dokploy";
  readonly displayName = "Dokploy";
  readonly source = "dokploy" as const;

  private baseUrl = "";
  private apiToken = "";
  /** Reason the last `detect()` failed (for the connect form). */
  private lastError: ServiceError | null = null;
  /** projectId → name, resolved once per scan. */
  private projectNames = new Map<string, string>();

  constructor(private readonly deps: DokployDeps = {}) {}

  async configure(config: ImporterConfig): Promise<void> {
    const baseUrl = normalizeBaseUrl(config.baseUrl);
    if (!baseUrl) {
      throw new ServiceError(400, "Enter your Dokploy URL, e.g. https://dokploy.example.com.", {
        code: "invalid_request",
        field: "baseUrl",
      });
    }
    const token = config.apiToken?.trim() ?? "";
    if (!token) {
      throw new ServiceError(400, "Paste a Dokploy API key.", { code: "invalid_request", field: "apiToken" });
    }
    this.baseUrl = baseUrl;
    this.apiToken = token;
  }

  async healthCheck(_ctx?: AdapterContext): Promise<AdapterHealth> {
    const ok = await this.detect();
    return {
      ok,
      message: ok ? "Dokploy is reachable." : (this.lastError?.message ?? "Dokploy isn't reachable."),
      checkedAt: new Date().toISOString(),
    };
  }

  /** Why the last detect() returned false (null when it succeeded or never ran). */
  detectionError(): { message: string; hint?: string } | null {
    return this.lastError ? { message: this.lastError.message, ...(this.lastError.hint ? { hint: this.lastError.hint } : {}) } : null;
  }

  private get fetcher(): typeof fetch {
    return this.deps.fetch ?? fetch;
  }

  private get exists(): (path: string) => boolean {
    return this.deps.existsSync ?? fsExistsSync;
  }

  private get composeRoot(): string {
    return (this.deps.composeRoot ?? DOKPLOY_COMPOSE_ROOT).replace(/\/+$/, "");
  }

  /** Compose file path for an app on the Docker host (posix separators — it's never local syntax). */
  private composePathFor(appName: string): string {
    return `${this.composeRoot}/${appName}/code/docker-compose.yml`;
  }

  private tryGetDocker(): DockerClient | null {
    if (this.deps.docker !== undefined) return this.deps.docker;
    try {
      return getDocker();
    } catch {
      return null;
    }
  }

  private async request(path: string): Promise<unknown> {
    if (!this.baseUrl) {
      throw new ServiceError(400, "Configure the Dokploy URL and API key first.", { code: "not_configured" });
    }
    let res: Response;
    try {
      res = await this.fetcher(`${this.baseUrl}${path}`, {
        headers: { accept: "application/json", "x-api-key": this.apiToken },
        signal: AbortSignal.timeout(this.deps.timeoutMs ?? 15_000),
      });
    } catch (err) {
      throw new ServiceError(502, `Couldn't reach ${this.baseUrl}: ${errorMessage(err)}`, {
        code: "unreachable",
        hint: "Check the URL and that the Dokploy instance is up, then try again.",
      });
    }
    if (res.status === 401 || res.status === 403) {
      throw new ServiceError(401, "Dokploy rejected the API key.", {
        code: "bad_token",
        hint: "Create a key under Dokploy › Settings › Profile › API/CLI keys and paste it here.",
      });
    }
    if (res.status === 404) {
      throw new ServiceError(502, `Dokploy answered 404 for ${path}.`, {
        code: "bad_response",
        hint: "Check that this is a Dokploy instance (the API lives under /api).",
      });
    }
    if (!res.ok) {
      throw new ServiceError(502, `Dokploy answered ${res.status} for ${path}.`, { code: "bad_response" });
    }
    const data = await res.json().catch(() => null);
    if (data === null) {
      throw new ServiceError(502, `Dokploy answered ${res.status} with no JSON for ${path}.`, { code: "bad_response" });
    }
    return unwrap(data);
  }

  async detect(): Promise<boolean> {
    try {
      this.lastError = null;
      await this.request("/api/project.all");
      return true;
    } catch (err) {
      this.lastError = err instanceof ServiceError ? err : new ServiceError(502, errorMessage(err));
      return false;
    }
  }

  /** projectId → display name: listing → the app record itself → project.one → appName prefix. */
  private async projectNameFor(projectId: string, one: Record<string, unknown>): Promise<string | null> {
    if (projectId) {
      const known = this.projectNames.get(projectId);
      if (known) return known;
    }
    const embedded =
      str(one.projectName) ||
      (one.project && typeof one.project === "object" ? str((one.project as Record<string, unknown>).name) : "");
    if (embedded) {
      if (projectId) this.projectNames.set(projectId, embedded);
      return embedded;
    }
    if (projectId) {
      try {
        const project = (await this.request(`/api/project.one?projectId=${encodeURIComponent(projectId)}`)) as Record<
          string,
          unknown
        > | null;
        const name = project ? str(project.name) : "";
        if (name) {
          this.projectNames.set(projectId, name);
          return name;
        }
      } catch {
        /* older Dokploy without project.one — the appName prefix fallback covers it */
      }
    }
    return null;
  }

  /**
   * Live container labels classify apps the API can't: an appName on
   * `com.docker.swarm.service.name` = swarm deploy (no compose file); on
   * `com.docker.compose.project` = compose deploy.
   */
  private async containerIndex(): Promise<{ swarmServices: Set<string>; composeProjects: Set<string> }> {
    const docker = this.tryGetDocker();
    const containers: ContainerSummary[] = docker ? await docker.listContainers().catch(() => []) : [];
    const pick = (key: (c: ContainerSummary) => string | undefined) =>
      new Set(containers.map(key).filter((v): v is string => !!v));
    return { swarmServices: pick((c) => c.swarmService), composeProjects: pick((c) => c.composeProject) };
  }

  async scan(): Promise<ImportPlan> {
    const raw = await this.request("/api/project.all");
    const projects = asList(raw);
    this.projectNames = new Map();
    const apps: DiscoveredApp[] = [];
    const warnings: string[] = [];
    const entries: DokployEntry[] = [];
    const seen = new Set<string>();

    for (const project of projects) {
      const projectId = str(project.projectId) || str(project.id);
      const projectName = str(project.name);
      if (projectId && projectName) this.projectNames.set(projectId, projectName);
      for (const svc of nestedServices(project, "compose")) {
        const id = str(svc.composeId);
        if (!id || seen.has(`compose:${id}`)) continue;
        seen.add(`compose:${id}`);
        entries.push({ id, name: str(svc.name), apiType: "compose", projectId, projectName });
      }
      for (const svc of nestedServices(project, "applications")) {
        const id = str(svc.applicationId);
        if (!id || seen.has(`application:${id}`)) continue;
        seen.add(`application:${id}`);
        entries.push({ id, name: str(svc.name), apiType: "application", projectId, projectName });
      }
    }

    // Flat listing fallback for Dokploy versions that don't nest applications.
    try {
      for (const a of asList(await this.request("/api/application.all"))) {
        const id = str(a.applicationId);
        if (!id || seen.has(`application:${id}`)) continue;
        seen.add(`application:${id}`);
        entries.push({ id, name: str(a.name), apiType: "application", projectId: str(a.projectId), projectName: "" });
      }
    } catch {
      /* no application.all on this Dokploy — the nested listing is enough */
    }

    const labels = await this.containerIndex();

    for (const entry of entries) {
      const query =
        entry.apiType === "compose"
          ? `/api/compose.one?composeId=${encodeURIComponent(entry.id)}`
          : `/api/application.one?applicationId=${encodeURIComponent(entry.id)}`;
      try {
        const one = ((await this.request(query)) ?? {}) as Record<string, unknown>;
        const app = await this.toApp(entry, one, labels);
        if (typeof app === "string") warnings.push(app);
        else apps.push(app);
      } catch (err) {
        warnings.push(`Skipped ${entry.name || entry.id}: ${errorMessage(err)}`);
      }
    }
    return { source: "dokploy", apps, warnings };
  }

  private async toApp(
    entry: DokployEntry,
    one: Record<string, unknown>,
    labels: { swarmServices: Set<string>; composeProjects: Set<string> },
  ): Promise<DiscoveredApp | string> {
    const name = str(one.name) || entry.name || entry.id;
    const appName = str(one.appName);
    if (!appName) {
      return `Skipped ${name}: Dokploy didn't report a deployment name, so its containers can't be matched.`;
    }

    const projectId = str(one.projectId) || entry.projectId;
    const projectName =
      (await this.projectNameFor(projectId, one)) || entry.projectName || deriveProjectName(appName, slugify(name)) || "Imported";

    // Swarm when the service label says so, or when the API type does
    // (applications / swarmSettings / composeType "stack") and no compose
    // project label contradicts it — labels are the ground truth.
    const apiSaysSwarm =
      entry.apiType === "application" || one.swarmSettings != null || str(one.composeType).toLowerCase() === "stack";
    const swarm =
      labels.swarmServices.has(appName) || (!labels.composeProjects.has(appName) && apiSaysSwarm);

    const composeYaml = !swarm && typeof one.composeFile === "string" ? one.composeFile : "";
    const domains = new Set<string>([...traefikDomains(composeYaml), ...domainHostsOf(one)]);
    const app: DiscoveredApp = {
      externalId: entry.id,
      name,
      kind: swarm ? "application" : "compose",
      composeYaml: composeYaml || undefined,
      env: envTextToRecord(str(one.env)),
      volumes: namedVolumesOf(composeYaml),
      domains: [...domains].sort(),
      projectName,
      appName,
    };

    if (swarm) {
      if (str(one.serverId)) {
        app.warning = "Deploys to a remote server in Dokploy — its containers won't appear on this host.";
      }
    } else {
      app.composePath = this.composePathFor(appName);
      if (!this.exists(app.composePath)) {
        app.warning = `Home can't see ${app.composePath} — the stack still groups its containers, but mount /etc/dokploy into Home to manage files.`;
      }
    }
    return app;
  }

  async apply(plan: ImportPlan, opts: ImportApplyOptions): Promise<ImportResult> {
    const wanted = new Set(opts.selectedIds);
    const deps: DokployDeps = { ...this.deps, ...(opts.targetDir ? { dataDir: opts.targetDir } : {}) };
    const db = deps.db ?? getDb();
    const created: ImportResult["created"] = [];
    const skipped: ImportResult["skipped"] = [];
    const hints = new Set<string>();

    // One Home project per Dokploy project; one stack per app inside it.
    const groups = new Map<string, { name: string; apps: DiscoveredApp[] }>();
    for (const app of plan.apps) {
      if (!wanted.has(app.externalId)) continue;
      const key = app.projectName ?? "";
      const group = groups.get(key) ?? { name: app.projectName || "Imported", apps: [] };
      group.apps.push(app);
      groups.set(key, group);
    }

    for (const group of groups.values()) {
      if (opts.dryRun === true) {
        for (const app of group.apps) {
          if (app.appName?.trim()) created.push({ externalId: app.externalId, projectId: DRY_RUN_PROJECT_ID });
          else skipped.push({ externalId: app.externalId, reason: "Dokploy didn't report a deployment name." });
        }
        continue;
      }
      // Reuse the project an earlier import created for this Dokploy project.
      let project: Project | null =
        (await db.select().from(projects).where(eq(projects.name, group.name)).limit(1))[0] ?? null;
      let fresh = false;
      if (!project) {
        try {
          project = await createProject(
            { name: group.name.slice(0, 60), description: "Imported from Dokploy." },
            deps,
          );
          fresh = true;
        } catch (err) {
          const reason = errorMessage(err);
          for (const app of group.apps) skipped.push({ externalId: app.externalId, reason });
          continue;
        }
      }

      let made = 0;
      for (const app of group.apps) {
        const outcome = await this.importOne(project, app, deps);
        if (outcome.ok) {
          created.push({ externalId: app.externalId, projectId: project.id });
          made++;
          if (outcome.hint) hints.add(outcome.hint);
        } else {
          skipped.push({ externalId: app.externalId, reason: outcome.reason });
        }
      }
      // A brand-new project whose stacks all failed leaves nothing behind.
      if (fresh && made === 0) {
        await db.delete(projects).where(eq(projects.id, project.id));
      }
    }

    for (const id of wanted) {
      if (!plan.apps.some((a) => a.externalId === id)) skipped.push({ externalId: id, reason: "Not in the scan." });
    }
    return { created, skipped, ...(hints.size ? { hints: [...hints] } : {}) };
  }

  /**
   * One app → one `local` stack: `composeProject` is the appName so grouping
   * matches the running containers. Compose apps keep the Dokploy compose path
   * (recorded even when Home can't read it yet — a missing file is a first-
   * class state); swarm apps have no compose file.
   */
  private async importOne(
    project: Project,
    app: DiscoveredApp,
    deps: DokployDeps,
  ): Promise<{ ok: true; hint?: string } | { ok: false; reason: string }> {
    const appName = app.appName?.trim();
    if (!appName) return { ok: false, reason: "Dokploy didn't report a deployment name." };
    const composePath = app.kind === "compose" ? (app.composePath ?? this.composePathFor(appName)) : undefined;
    try {
      await createStack(
        project.id,
        {
          source: "local",
          name: app.name.slice(0, 60) || appName,
          composeProject: appName,
          ...(composePath ? { composePath } : {}),
        },
        deps,
      );
      return {
        ok: true,
        ...(composePath && !this.exists(composePath) ? { hint: DOKPLOY_MOUNT_HINT } : {}),
      };
    } catch (err) {
      return { ok: false, reason: errorMessage(err) };
    }
  }
}
