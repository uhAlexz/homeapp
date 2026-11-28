import { z } from "zod";
import type {
  DiscoveredApp,
  ImportApplyOptions,
  ImportPlan,
  ImportResult,
  ImporterAdapter,
  ImporterConfig,
} from "@/lib/adapters";
import { writeAudit } from "@/lib/db/audit";
import { dataDir } from "@/lib/db/client";
import { isDemoMode } from "@/lib/docker";
import { ServiceError } from "@/lib/errors";
import { DokployImporter, type DokployDeps } from "./dokploy";
import { UmbrelImporter, type UmbrelDeps } from "./umbrel";

/**
 * Import orchestrator: validates the connect config (zod → field errors),
 * builds the right adapter and runs detect/scan/apply. Demo mode returns
 * fixture plans — a Dokploy project with a compose app and a swarm app, and
 * two Umbrel apps — with no network or filesystem access; apply still creates
 * real projects and stacks against the demo db.
 */

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

const dokployConfig = z.object({
  source: z.literal("dokploy"),
  baseUrl: z.string().trim().min(1, "Enter the Dokploy URL.").max(2000),
  apiToken: z.string().trim().min(1, "Paste the API key.").max(2000),
});

const umbrelConfig = z.object({
  source: z.literal("umbrel"),
  dataPath: z.string().trim().min(1, "Enter the app-data path.").max(4096),
});

/** Connect config for detect + scan. */
export const importConfigSchema = z.discriminatedUnion("source", [dokployConfig, umbrelConfig]);

const applyOptions = {
  selectedIds: z.array(z.string().min(1).max(200)).max(200),
  dryRun: z.boolean().optional(),
  /** Stack file root override (internal / tests). Default HOME_DATA_DIR. */
  targetDir: z.string().trim().min(1).max(4096).optional(),
};

export const detectInputSchema = importConfigSchema;
export const scanInputSchema = importConfigSchema;
export const applyInputSchema = z.discriminatedUnion("source", [
  dokployConfig.extend(applyOptions),
  umbrelConfig.extend(applyOptions),
]);

export type ImportConfigInput = z.infer<typeof importConfigSchema>;
export type DetectInput = z.infer<typeof detectInputSchema>;
export type ScanInput = z.infer<typeof scanInputSchema>;
export type ApplyInput = z.infer<typeof applyInputSchema>;

/** zod error → ServiceError with the issue path as `field` (route renders `{ error, code, field }`). */
function validated<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (r.success) return r.data;
  const issue = r.error.issues[0];
  throw new ServiceError(400, issue?.message ?? "Invalid request", {
    code: "invalid_request",
    ...(issue?.path?.length ? { field: issue.path.join(".") } : {}),
  });
}

export interface ImportDeps extends DokployDeps, UmbrelDeps {
  /** Force demo fixtures regardless of HOME_DEMO_MODE. */
  demo?: boolean;
}

// ---------------------------------------------------------------------------
// Demo fixtures
// ---------------------------------------------------------------------------

const DEMO_DOKPLOY_YAML_A = `services:
  uptime-kuma:
    image: louislam/uptime-kuma:1.23.16
    container_name: uptime-kuma
    restart: unless-stopped
    environment:
      TZ: \${TZ}
    volumes:
      - uptime_data:/app/data
volumes:
  uptime_data:
`;

const DEMO_UMBREL_YAML_A = `services:
  jellyfin:
    image: jellyfin/jellyfin:10.9.11
    restart: unless-stopped
    environment:
      TZ: \${TZ}
    volumes:
      - jellyfin_config:/config
      - jellyfin_media:/media
volumes:
  jellyfin_config:
  jellyfin_media:
`;

const DEMO_UMBREL_YAML_B = `services:
  pi-hole:
    image: pihole/pihole:2024.07.0
    restart: unless-stopped
    environment:
      TZ: \${TZ}
      WEBPASSWORD: \${PI_HOLE_PASSWORD}
    volumes:
      - pihole_dnsmasq:/etc/dnsmasq.d
      - pihole_data:/etc/pihole
volumes:
  pihole_dnsmasq:
  pihole_data:
`;

export function demoPlanFor(source: "dokploy" | "umbrel"): ImportPlan {
  if (source === "dokploy") {
    const apps: DiscoveredApp[] = [
      {
        externalId: "demo-compose-uptime",
        name: "uptime-kuma",
        kind: "compose",
        composeYaml: DEMO_DOKPLOY_YAML_A,
        env: { TZ: "Europe/Berlin" },
        volumes: ["uptime_data"],
        domains: ["status.demo.example"],
        projectName: "Demo Apps",
        appName: "demo-apps-uptime-kuma-a1b2c3",
        composePath: "/etc/dokploy/compose/demo-apps-uptime-kuma-a1b2c3/code/docker-compose.yml",
        warning:
          "Home can't see /etc/dokploy/compose/demo-apps-uptime-kuma-a1b2c3/code/docker-compose.yml — the stack still groups its containers, but mount /etc/dokploy into Home to manage files.",
      },
      {
        externalId: "demo-app-minie",
        name: "minie",
        kind: "application",
        env: { TOKEN: "demo-token" },
        volumes: [],
        domains: [],
        projectName: "Demo Apps",
        appName: "demo-apps-minie-d4e5f6",
      },
    ];
    return { source: "dokploy", apps, warnings: [] };
  }
  const apps: DiscoveredApp[] = [
    {
      externalId: "jellyfin",
      name: "Jellyfin",
      kind: "umbrel-app",
      composeYaml: DEMO_UMBREL_YAML_A,
      env: { TZ: "Europe/Berlin" },
      volumes: ["jellyfin_config", "jellyfin_media"],
      domains: [],
    },
    {
      externalId: "pi-hole",
      name: "Pi-hole",
      kind: "umbrel-app",
      composeYaml: DEMO_UMBREL_YAML_B,
      env: { TZ: "Europe/Berlin", PI_HOLE_PASSWORD: "demo" },
      volumes: ["pihole_data", "pihole_dnsmasq"],
      domains: [],
    },
  ];
  return { source: "umbrel", apps, warnings: [] };
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

function importerFor(source: "dokploy" | "umbrel", deps: ImportDeps): ImporterAdapter {
  return source === "dokploy" ? new DokployImporter(deps) : new UmbrelImporter(deps);
}

async function configured(config: ImporterConfig, deps: ImportDeps): Promise<ImporterAdapter> {
  const importer = importerFor(config.source, deps);
  await importer.configure(config);
  return importer;
}

export interface DetectOutcome {
  detected: boolean;
  /** Why detection failed (bad token, unreachable, wrong path…). */
  error?: string;
  hint?: string;
}

/** Reachability/credentials check for one source. Demo mode always detects. */
export async function detectSource(input: unknown, deps: ImportDeps = {}): Promise<DetectOutcome> {
  const config = validated(detectInputSchema, input);
  const demo = deps.demo ?? isDemoMode();
  if (demo) return { detected: true };
  const importer = await configured(config, deps);
  const detected = await importer.detect();
  if (detected) return { detected: true };
  const detail =
    importer instanceof DokployImporter || importer instanceof UmbrelImporter ? importer.detectionError() : null;
  return {
    detected: false,
    error: detail?.message ?? "Couldn't reach the source.",
    ...(detail?.hint ? { hint: detail.hint } : {}),
  };
}

/** Scan one source into an ImportPlan. Demo mode returns the fixture plan. */
export async function scanSource(input: unknown, deps: ImportDeps = {}): Promise<ImportPlan> {
  const config = validated(scanInputSchema, input);
  const demo = deps.demo ?? isDemoMode();
  if (demo) return demoPlanFor(config.source);
  const importer = await configured(config, deps);
  return importer.scan();
}

/**
 * Re-scans the source (fresh, never the client's plan) and applies the
 * selection. One project + stack per app; per-app failures land in `skipped`.
 */
export async function applyImport(
  input: unknown,
  deps: ImportDeps = {},
): Promise<ImportResult> {
  const config = validated(applyInputSchema, input);
  const demo = deps.demo ?? isDemoMode();
  const importerDeps: ImportDeps = demo ? { ...deps, demo: true } : deps;
  const importer = await configured(config, importerDeps);
  const plan = demo ? demoPlanFor(config.source) : await importer.scan();
  const opts: ImportApplyOptions = {
    selectedIds: config.selectedIds,
    targetDir: config.targetDir ?? deps.dataDir ?? dataDir(),
    dryRun: config.dryRun === true,
  };
  const result = await importer.apply(plan, opts);
  await writeAudit(
    {
      userId: deps.userId ?? null,
      action: "import.apply",
      target: config.source,
      details: {
        selected: config.selectedIds.length,
        created: result.created.length,
        skipped: result.skipped.length,
        dryRun: opts.dryRun === true,
      },
    },
    deps.db,
  );
  return result;
}
