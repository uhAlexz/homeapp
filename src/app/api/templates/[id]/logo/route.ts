import { promises as fs } from "node:fs";
import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { errorJson, guard, isAuthError } from "@/lib/api/http";
import { appIconUrl } from "@/lib/app-icons";
import { dataDir } from "@/lib/db/client";
import { listTemplates } from "@/lib/templates/catalog";
import { vendoredTemplateIcon } from "@/components/templates/logo-source";

export const dynamic = "force-dynamic";

/**
 * Same-origin template logo: vendored icon (redirect) → cached copy of the selfh.st icon or
 * Dokploy blueprint logo (HOME_DATA_DIR/cache/template-logos, 7 days) → 404. Never touches
 * the network when the catalog is the bundled snapshot (offline, demo, tests).
 * Only fetches from the catalog's CDNs, sniffs the bytes (png/jpeg/webp/gif/svg) and serves
 * SVGs under a sandboxing CSP, so a hostile logo can't run script on this origin.
 */

interface Ctx {
  params: Promise<{ id: string }>;
}

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,99}$/;
const ALLOWED_HOSTS = new Set(["cdn.jsdelivr.net", "raw.githubusercontent.com"]);
const MAX_BYTES = 512 * 1024;
const FETCH_TIMEOUT_MS = 8_000;
const TTL_MS = 7 * 24 * 60 * 60 * 1000;
const FAILURE_TTL_MS = 10 * 60 * 1000;

type Kind = "svg" | "png" | "jpg" | "webp" | "gif";
const KINDS: readonly Kind[] = ["svg", "png", "jpg", "webp", "gif"];
const MIME: Record<Kind, string> = {
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

const g = globalThis as unknown as { __homeTemplateLogoFailures?: Map<string, number> };
const failures = (g.__homeTemplateLogoFailures ??= new Map<string, number>());

function cacheDir(): string {
  return path.join(dataDir(), "cache", "template-logos");
}

function sniff(buf: Uint8Array): Kind | null {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf.length >= 12) {
    const riff = String.fromCharCode(...buf.slice(0, 4));
    const webp = String.fromCharCode(...buf.slice(8, 12));
    if (riff === "RIFF" && webp === "WEBP") return "webp";
  }
  if (buf.length >= 4 && String.fromCharCode(...buf.slice(0, 4)) === "GIF8") return "gif";
  const head = new TextDecoder().decode(buf.slice(0, 1024)).replace(/^\uFEFF/, "").trimStart().toLowerCase();
  if (head.startsWith("<svg") || ((head.startsWith("<?xml") || head.startsWith("<!--") || head.startsWith("<!doctype svg")) && head.includes("<svg"))) {
    return "svg";
  }
  return null;
}

function imageResponse(body: Uint8Array, kind: Kind): NextResponse {
  return new NextResponse(new Uint8Array(body), {
    headers: {
      "Content-Type": MIME[kind],
      "Cache-Control": "private, max-age=86400, stale-while-revalidate=604800",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    },
  });
}

async function readCached(id: string): Promise<{ body: Uint8Array; kind: Kind; fresh: boolean } | null> {
  for (const kind of KINDS) {
    const file = path.join(cacheDir(), `${id}.${kind}`);
    try {
      const [stat, body] = await Promise.all([fs.stat(file), fs.readFile(file)]);
      return { body, kind, fresh: Date.now() - stat.mtimeMs < TTL_MS };
    } catch {
      /* try the next extension */
    }
  }
  return null;
}

async function writeCached(id: string, body: Uint8Array, kind: Kind): Promise<void> {
  try {
    await fs.mkdir(cacheDir(), { recursive: true });
    await Promise.all(KINDS.filter((k) => k !== kind).map((k) => fs.rm(path.join(cacheDir(), `${id}.${k}`), { force: true })));
    await fs.writeFile(path.join(cacheDir(), `${id}.${kind}`), body);
  } catch (err) {
    console.warn("template logo cache write failed", err instanceof Error ? err.message : err);
  }
}

function allowed(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && ALLOWED_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

async function download(url: string): Promise<{ body: Uint8Array; kind: Kind } | null> {
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { "user-agent": "Home (self-hosted)", accept: "image/*" },
      redirect: "follow",
    });
    if (!res.ok || !allowed(res.url || url)) return null;
    const len = Number(res.headers.get("content-length") ?? "0");
    if (len > MAX_BYTES) return null;
    const body = new Uint8Array(await res.arrayBuffer());
    if (body.byteLength === 0 || body.byteLength > MAX_BYTES) return null;
    const kind = sniff(body);
    return kind ? { body, kind } : null;
  } catch {
    return null;
  }
}

export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await guard(req);
  if (isAuthError(auth)) return auth;
  const { id } = await ctx.params;
  if (!ID_RE.test(id)) return errorJson(400, "Invalid template id.", { code: "invalid_template_id" });

  let catalog: Awaited<ReturnType<typeof listTemplates>>;
  try {
    catalog = await listTemplates();
  } catch {
    return errorJson(502, "Could not load the template catalog.", { code: "catalog_unavailable" });
  }
  const template = catalog.templates.find((t) => t.id === id);
  if (!template) return errorJson(404, "Template not found.", { code: "not_found" });

  const vendored = vendoredTemplateIcon(template);
  if (vendored) {
    // Relative Location: req.url may carry the internal host behind a reverse proxy.
    return new NextResponse(null, {
      status: 307,
      headers: { Location: appIconUrl(vendored), "Cache-Control": "private, max-age=86400" },
    });
  }

  const cached = await readCached(id);
  if (cached?.fresh) return imageResponse(cached.body, cached.kind);

  if (catalog.source === "snapshot") {
    if (cached) return imageResponse(cached.body, cached.kind);
    return errorJson(404, "No logo available offline.", { code: "offline" });
  }

  const lastFailure = failures.get(id);
  if (!lastFailure || Date.now() - lastFailure > FAILURE_TTL_MS) {
    for (const url of [template.iconUrl, template.logoUrl]) {
      if (!url || !allowed(url)) continue;
      const got = await download(url);
      if (got) {
        failures.delete(id);
        await writeCached(id, got.body, got.kind);
        return imageResponse(got.body, got.kind);
      }
    }
    failures.set(id, Date.now());
  }

  if (cached) return imageResponse(cached.body, cached.kind);
  return errorJson(404, "This template has no logo.", { code: "no_logo" });
}
