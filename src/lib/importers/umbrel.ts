import { promises as fs } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { parseDocument } from "yaml";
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
import { projects } from "@/lib/db/schema";
import { ServiceError } from "@/lib/errors";
import {
  createProject,
  createProjectWithStack,
  createStack,
  envToText,
  validateComposeText,
  type StackDeps,
} from "@/lib/stacks/service";
import { DRY_RUN_PROJECT_ID } from "./dokploy";
import { envTextToRecord, errorMessage, isInsidePath, namedVolumesOf, traefikDomains } from "./shared";

/**
 * Umbrel importer: scans an umbrel `app-data` directory where each app lives in
 * `<dataPath>/<app>/docker-compose.yml` with an optional `exports.sh`
 * (`export KEY=value` lines → env) and `umbrel-app.yml` (display name).
 * Apply registers each app as a `local` stack pointing at the existing file —
 * nothing is copied or moved.
 */

/** Minimal fs surface so tests can inject fixtures without real dirs. */
export interface UmbrelFs {
  readdir(dir: string): Promise<{ name: string; isDirectory(): boolean }[]>;
  readFile(file: string): Promise<string>;
  stat(p: string): Promise<{ isDirectory(): boolean; isFile(): boolean }>;
}

const nodeFs: UmbrelFs = {
  readdir: (dir) => fs.readdir(dir, { withFileTypes: true }),
  readFile: (file) => fs.readFile(file, "utf8"),
  stat: (p) => fs.stat(p),
};

export interface UmbrelDeps extends StackDeps {
  /** Injectable fs (tests). Default node:fs. */
  fs?: UmbrelFs;
  /** Demo mode: apps become inline stacks (fixture compose content) instead of local paths. */
  demo?: boolean;
}

const COMPOSE_FILE = "docker-compose.yml";
const EXPORTS_FILE = "exports.sh";
const MANIFEST_FILE = "umbrel-app.yml";

function titleize(dirName: string): string {
  const words = dirName.replace(/[-_]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : dirName;
}

/** `name:` of an umbrel-app.yml manifest, when present and valid. */
function manifestName(yamlText: string): string | null {
  try {
    const js = parseDocument(yamlText).toJS();
    if (js && typeof js === "object" && !Array.isArray(js)) {
      const name = (js as Record<string, unknown>).name;
      if (typeof name === "string" && name.trim()) return name.trim();
    }
  } catch {
    /* not yaml — fall through */
  }
  return null;
}

export class UmbrelImporter implements ImporterAdapter {
  readonly id = "umbrel";
  readonly displayName = "Umbrel";
  readonly source = "umbrel" as const;

  private dataPath = "";
  private lastError: ServiceError | null = null;

  constructor(private readonly deps: UmbrelDeps = {}) {}

  private get fsys(): UmbrelFs {
    return this.deps.fs ?? nodeFs;
  }

  async configure(config: ImporterConfig): Promise<void> {
    const raw = config.dataPath?.trim() ?? "";
    if (!raw) {
      throw new ServiceError(400, "Enter the Umbrel app-data path, e.g. /home/umbrel/umbrel/app-data.", {
        code: "invalid_request",
        field: "dataPath",
      });
    }
    this.dataPath = path.resolve(/* turbopackIgnore: true */ raw);
  }

  async healthCheck(_ctx?: AdapterContext): Promise<AdapterHealth> {
    const ok = await this.detect();
    return {
      ok,
      message: ok ? "Found Umbrel apps." : (this.lastError?.message ?? "No Umbrel apps found."),
      checkedAt: new Date().toISOString(),
    };
  }

  detectionError(): { message: string; hint?: string } | null {
    return this.lastError ? { message: this.lastError.message, ...(this.lastError.hint ? { hint: this.lastError.hint } : {}) } : null;
  }

  private requireDataPath(): string {
    if (!this.dataPath) {
      throw new ServiceError(400, "Enter the Umbrel app-data path first.", { code: "not_configured", field: "dataPath" });
    }
    return this.dataPath;
  }

  /** Direct subdirectories of dataPath containing a docker-compose.yml. */
  private async appDirs(): Promise<{ name: string; composePath: string }[]> {
    const root = this.requireDataPath();
    const entries = await this.fsys.readdir(root).catch((err) => {
      throw new ServiceError(400, `Couldn't read ${root}: ${errorMessage(err)}`, {
        code: "unreadable_path",
        field: "dataPath",
        hint: "Check the path and that Home can read it, then try again.",
      });
    });
    const out: { name: string; composePath: string }[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      // Confinement: only ever touch paths inside dataPath (guards odd injected listings).
      if (!isInsidePath(path.join(root, entry.name), root)) continue;
      const composePath = path.join(root, entry.name, COMPOSE_FILE);
      const stat = await this.fsys.stat(composePath).catch(() => null);
      if (stat?.isFile()) out.push({ name: entry.name, composePath });
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }

  async detect(): Promise<boolean> {
    try {
      this.lastError = null;
      const root = this.requireDataPath();
      const stat = await this.fsys.stat(root).catch(() => null);
      if (!stat?.isDirectory()) {
        this.lastError = new ServiceError(400, `${root} doesn't exist or isn't a folder.`, {
          code: "path_missing",
          field: "dataPath",
          hint: "Point it at Umbrel's app-data folder — apps live in <app-data>/<app>/docker-compose.yml.",
        });
        return false;
      }
      const dirs = await this.appDirs();
      if (dirs.length === 0) {
        this.lastError = new ServiceError(400, `No apps found under ${root}.`, {
          code: "no_apps",
          field: "dataPath",
          hint: "Umbrel keeps one folder per app, each with a docker-compose.yml — is this the app-data directory?",
        });
        return false;
      }
      return true;
    } catch (err) {
      this.lastError = err instanceof ServiceError ? err : new ServiceError(400, errorMessage(err));
      return false;
    }
  }

  private async readSafe(file: string): Promise<string | null> {
    if (!isInsidePath(file, this.dataPath)) return null;
    return this.fsys.readFile(file).catch(() => null);
  }

  async scan(): Promise<ImportPlan> {
    const root = this.requireDataPath();
    const dirs = await this.appDirs();
    const apps: DiscoveredApp[] = [];
    const warnings: string[] = [];

    for (const dir of dirs) {
      const appDir = path.join(root, dir.name);
      const composeYaml = await this.readSafe(dir.composePath);
      if (composeYaml === null) {
        warnings.push(`Skipped ${dir.name}: couldn't read ${COMPOSE_FILE}.`);
        continue;
      }
      const exportsText = await this.readSafe(path.join(appDir, EXPORTS_FILE));
      const manifestText = await this.readSafe(path.join(appDir, MANIFEST_FILE));
      const name = (manifestText ? manifestName(manifestText) : null) ?? titleize(dir.name);
      const env = envTextToRecord(exportsText);
      apps.push({
        externalId: dir.name,
        name,
        kind: "umbrel-app",
        composeYaml,
        env,
        volumes: namedVolumesOf(composeYaml),
        domains: traefikDomains(composeYaml),
      });
    }
    if (dirs.length === 0) {
      throw new ServiceError(400, `No apps found under ${root}.`, {
        code: "no_apps",
        field: "dataPath",
        hint: "Umbrel keeps one folder per app, each with a docker-compose.yml — is this the app-data directory?",
      });
    }
    return { source: "umbrel", apps, warnings };
  }

  async apply(plan: ImportPlan, opts: ImportApplyOptions): Promise<ImportResult> {
    const wanted = new Set(opts.selectedIds);
    const deps: UmbrelDeps = { ...this.deps, ...(opts.targetDir ? { dataDir: opts.targetDir } : {}) };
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
    deps: UmbrelDeps,
    dryRun: boolean,
  ): Promise<{ ok: true; projectId: string } | { ok: false; reason: string }> {
    const composeYaml = app.composeYaml ?? "";
    if (!composeYaml.trim()) return { ok: false, reason: `No ${COMPOSE_FILE} content was scanned.` };
    let envText = "";
    try {
      envText = envToText(Object.entries(app.env).map(([key, value]) => ({ key, value })));
    } catch (err) {
      return { ok: false, reason: errorMessage(err) };
    }
    const v = validateComposeText(composeYaml, envText);
    if (!v.ok) return { ok: false, reason: `The compose file isn't valid: ${v.error!.message}` };
    if (dryRun) return { ok: true, projectId: DRY_RUN_PROJECT_ID };

    // Demo mode registers fixture apps as inline stacks — nothing exists on disk.
    if (deps.demo) {
      try {
        const { project } = await createProjectWithStack(
          {
            name: app.name.slice(0, 60) || "Imported app",
            description: "Imported from Umbrel.",
            stack: { source: "inline", name: "main", compose: composeYaml, env: envText },
          },
          deps,
        );
        return { ok: true, projectId: project.id };
      } catch (err) {
        return { ok: false, reason: errorMessage(err) };
      }
    }

    const composePath = path.join(this.requireDataPath(), app.externalId, COMPOSE_FILE);
    if (!isInsidePath(composePath, this.dataPath)) {
      return { ok: false, reason: "The app path would leave the data directory." };
    }
    try {
      const project = await createProject(
        { name: app.name.slice(0, 60) || "Imported app", description: "Imported from Umbrel." },
        deps,
      );
      try {
        await createStack(
          project.id,
          { source: "local", composePath, name: app.name.slice(0, 60) || "main" },
          deps,
        );
      } catch (err) {
        // Roll the empty project back so a failed import leaves nothing behind.
        await (deps.db ?? getDb()).delete(projects).where(eq(projects.id, project.id));
        throw err;
      }
      return { ok: true, projectId: project.id };
    } catch (err) {
      return { ok: false, reason: errorMessage(err) };
    }
  }
}
