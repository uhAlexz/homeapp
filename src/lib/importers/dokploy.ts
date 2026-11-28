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
import { ServiceError } from "@/lib/errors";
import {
  createProjectWithStack,
  envToText,
  validateComposeText,
  type StackDeps,
} from "@/lib/stacks/service";
import { envTextToRecord, errorMessage, namedVolumesOf, normalizeBaseUrl, traefikDomains } from "./shared";

/**
 * Dokploy importer: reads `GET <base>/api/project.all` (x-api-key auth), then
 * `GET /api/compose.one?composeId=<id>` per compose service for the compose
 * file and its .env. Apply creates one Home project (+ inline stack) per app.
 */

export const DRY_RUN_PROJECT_ID = "dry-run";

export interface DokployDeps extends StackDeps {
  /** Injectable fetch (tests / fake servers). Default global fetch. */
  fetch?: typeof fetch;
  /** Request timeout in ms (default 15s). */
  timeoutMs?: number;
}

interface DokployComposeService {
  composeId?: unknown;
  name?: unknown;
  appName?: unknown;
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

/** Compose services of a project, newest Dokploy shape (`environments[].compose`) and the older flat `compose`. */
function composeServicesOf(project: Record<string, unknown>): DokployComposeService[] {
  const out: DokployComposeService[] = [];
  if (Array.isArray(project.compose)) out.push(...(project.compose as DokployComposeService[]));
  if (Array.isArray(project.environments)) {
    for (const env of project.environments) {
      if (env && typeof env === "object" && Array.isArray((env as Record<string, unknown>).compose)) {
        out.push(...((env as Record<string, unknown>).compose as DokployComposeService[]));
      }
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

export class DokployImporter implements ImporterAdapter {
  readonly id = "dokploy";
  readonly displayName = "Dokploy";
  readonly source = "dokploy" as const;

  private baseUrl = "";
  private apiToken = "";
  /** Reason the last `detect()` failed (for the connect form). */
  private lastError: ServiceError | null = null;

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

  async scan(): Promise<ImportPlan> {
    const raw = await this.request("/api/project.all");
    const projects = Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [];
    const apps: DiscoveredApp[] = [];
    const warnings: string[] = [];
    const seen = new Set<string>();

    for (const project of projects) {
      const projectName = typeof project.name === "string" ? project.name : "";
      for (const svc of composeServicesOf(project)) {
        const composeId = typeof svc.composeId === "string" ? svc.composeId : "";
        if (!composeId || seen.has(composeId)) continue;
        seen.add(composeId);
        const svcName = typeof svc.name === "string" && svc.name ? svc.name : composeId;
        try {
          const one = (await this.request(`/api/compose.one?composeId=${encodeURIComponent(composeId)}`)) as Record<
            string,
            unknown
          >;
          apps.push(this.toApp(composeId, svcName, projectName, one ?? {}));
        } catch (err) {
          warnings.push(`Skipped ${svcName}: ${errorMessage(err)}`);
        }
      }
    }
    return { source: "dokploy", apps, warnings };
  }

  private toApp(composeId: string, svcName: string, projectName: string, one: Record<string, unknown>): DiscoveredApp {
    const composeYaml = typeof one.composeFile === "string" ? one.composeFile : "";
    const env = envTextToRecord(typeof one.env === "string" ? one.env : "");
    const name =
      (typeof one.name === "string" && one.name) || svcName || projectName || composeId;
    const domains = new Set<string>([...traefikDomains(composeYaml), ...domainHostsOf(one)]);
    return {
      externalId: composeId,
      name,
      kind: "compose",
      composeYaml,
      env,
      volumes: namedVolumesOf(composeYaml),
      domains: [...domains].sort(),
    };
  }

  async apply(plan: ImportPlan, opts: ImportApplyOptions): Promise<ImportResult> {
    const wanted = new Set(opts.selectedIds);
    const deps: DokployDeps = { ...this.deps, ...(opts.targetDir ? { dataDir: opts.targetDir } : {}) };
    const created: ImportResult["created"] = [];
    const skipped: ImportResult["skipped"] = [];

    for (const app of plan.apps) {
      if (!wanted.has(app.externalId)) continue;
      const outcome = await this.importOne(app, deps, opts.dryRun === true);
      if (outcome.ok) created.push({ externalId: app.externalId, projectId: outcome.projectId });
      else skipped.push({ externalId: app.externalId, reason: outcome.reason });
    }
    for (const id of wanted) {
      if (!plan.apps.some((a) => a.externalId === id)) skipped.push({ externalId: id, reason: "Not in the scan." });
    }
    return { created, skipped };
  }

  private async importOne(
    app: DiscoveredApp,
    deps: DokployDeps,
    dryRun: boolean,
  ): Promise<{ ok: true; projectId: string } | { ok: false; reason: string }> {
    const composeYaml = app.composeYaml ?? "";
    if (!composeYaml.trim()) return { ok: false, reason: "Dokploy returned no compose file." };
    let envText = "";
    try {
      envText = envToText(Object.entries(app.env).map(([key, value]) => ({ key, value })));
    } catch (err) {
      return { ok: false, reason: errorMessage(err) };
    }
    const v = validateComposeText(composeYaml, envText);
    if (!v.ok) return { ok: false, reason: `The compose file isn't valid: ${v.error!.message}` };
    if (dryRun) return { ok: true, projectId: DRY_RUN_PROJECT_ID };
    try {
      const { project } = await createProjectWithStack(
        {
          name: app.name.slice(0, 60) || "Imported app",
          description: `Imported from Dokploy.`,
          stack: { source: "inline", name: "main", compose: composeYaml, env: envText },
        },
        deps,
      );
      return { ok: true, projectId: project.id };
    } catch (err) {
      return { ok: false, reason: errorMessage(err) };
    }
  }
}
