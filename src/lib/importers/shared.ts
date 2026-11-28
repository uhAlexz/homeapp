import path from "node:path";
import { parseDocument } from "yaml";
import { parseCompose } from "@/lib/compose/parse";
import { parseEnv } from "@/lib/projects/env-file";

/**
 * Helpers shared by the Dokploy and Umbrel importers: env text → record,
 * named-volume listing and Traefik `Host(...)` extraction from compose labels.
 */

/** "KEY=value" dotenv text → Record (parseEnv handles quotes, comments and `export` prefixes). */
export function envTextToRecord(text: string | null | undefined): Record<string, string> {
  if (!text) return {};
  return Object.fromEntries(parseEnv(text).map((e) => [e.key, e.value]));
}

/** Top-level named volumes plus named volume mounts used by services (sorted, unique). */
export function namedVolumesOf(composeYaml: string | null | undefined): string[] {
  if (!composeYaml) return [];
  const res = parseCompose(composeYaml);
  if (!res.ok) return [];
  const out = new Set<string>(res.model.volumes);
  for (const s of res.model.services) {
    for (const v of s.volumes) if (v.type === "volume" && v.source) out.add(v.source);
  }
  return [...out].sort();
}

const HOST_RULE_RE = /\bHost(?:Regexp)?\(\s*([^)]*)\)/g;
const HOST_ARG_RE = /[`'"]([^`'"]+)[`'"]|([^,`'"\s]+)/g;

/**
 * Hostnames from Traefik labels (`Host(...)`, `HostRegexp(...)`) found anywhere
 * under a service's `labels`/`deploy.labels`, in list or map form.
 */
export function traefikDomains(composeYaml: string | null | undefined): string[] {
  if (!composeYaml) return [];
  let root: Record<string, unknown> | null = null;
  try {
    const js = parseDocument(composeYaml).toJS({ maxAliasCount: 100 });
    if (js && typeof js === "object" && !Array.isArray(js)) root = js as Record<string, unknown>;
  } catch {
    return [];
  }
  const services = root?.services;
  if (!services || typeof services !== "object" || Array.isArray(services)) return [];

  const strings: string[] = [];
  const collect = (raw: unknown) => {
    if (Array.isArray(raw)) {
      for (const x of raw) if (typeof x === "string") strings.push(x);
    } else if (raw && typeof raw === "object") {
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        strings.push(k);
        if (typeof v === "string") strings.push(v);
      }
    }
  };
  for (const svc of Object.values(services)) {
    if (!svc || typeof svc !== "object") continue;
    const s = svc as Record<string, unknown>;
    collect(s.labels);
    if (s.deploy && typeof s.deploy === "object" && !Array.isArray(s.deploy)) {
      collect((s.deploy as Record<string, unknown>).labels);
    }
  }

  const hosts = new Set<string>();
  for (const str of strings) {
    for (const m of str.matchAll(HOST_RULE_RE)) {
      for (const q of m[1].matchAll(HOST_ARG_RE)) {
        const h = (q[1] ?? q[2] ?? "").trim();
        if (h) hosts.add(h.replace(/^\*\./, ""));
      }
    }
  }
  return [...hosts].sort();
}

/** "https://host:port" → normalized URL without a trailing slash; null when invalid. */
export function normalizeBaseUrl(raw: string | null | undefined): string | null {
  const s = raw?.trim() ?? "";
  if (!s) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin + (url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, ""));
  } catch {
    return null;
  }
}

/** `a/b/c` stays strictly inside `root` (same check as stacks/service isInside). */
export function isInsidePath(child: string, root: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(child));
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
