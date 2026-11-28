import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setComposeRunnerForTests } from "@/lib/compose";
import { MockComposeRunner } from "@/lib/compose/mock";
import { createTestDb, type Db } from "@/lib/db/client";
import { projects, stacks } from "@/lib/db/schema";
import { resetDeployEngineForTests } from "@/lib/deploy/engine";
import { createMockDocker, type MockDockerClient } from "@/lib/docker/mock";
import { DokployImporter, DRY_RUN_PROJECT_ID } from "@/lib/importers/dokploy";
import { UmbrelImporter, type UmbrelFs } from "@/lib/importers/umbrel";
import { applyImport, demoPlanFor, detectSource, scanSource } from "@/lib/importers/service";
import { ServiceError } from "@/lib/errors";

let db: Db;
let dir: string;
let docker: MockDockerClient;

const saved = { key: process.env.HOME_SECRET_KEY, dir: process.env.HOME_DATA_DIR };
beforeAll(() => {
  process.env.HOME_SECRET_KEY = randomBytes(32).toString("base64");
  process.env.HOME_DATA_DIR = mkdtempSync(path.join(tmpdir(), "home-importers-env-"));
});
afterAll(() => {
  if (saved.key === undefined) delete process.env.HOME_SECRET_KEY;
  else process.env.HOME_SECRET_KEY = saved.key;
  process.env.HOME_DATA_DIR = saved.dir;
  setComposeRunnerForTests(undefined);
});

beforeEach(() => {
  resetDeployEngineForTests();
  db = createTestDb();
  dir = mkdtempSync(path.join(tmpdir(), "home-importers-"));
  docker = createMockDocker({ dataDir: dir });
  setComposeRunnerForTests(new MockComposeRunner({ docker, stepDelayMs: 0 }));
});

const deps = () => ({ db, dataDir: dir, docker });

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const JELLYFIN_COMPOSE = `services:
  jellyfin:
    image: jellyfin/jellyfin:10.9.11
    restart: unless-stopped
    environment:
      TZ: \${TZ}
    volumes:
      - jellyfin_config:/config
      - jellyfin_media:/media
    labels:
      - 'traefik.http.routers.jellyfin.rule=Host(\`media.example.com\`)'
volumes:
  jellyfin_config:
  jellyfin_media:
`;

const PIHOLE_COMPOSE = `services:
  pihole:
    image: pihole/pihole:2024.07.0
    environment:
      WEBPASSWORD: \${PI_HOLE_PASSWORD}
    volumes:
      - pihole_data:/etc/pihole
volumes:
  pihole_data:
`;

function umbrelFixture(): string {
  const root = mkdtempSync(path.join(tmpdir(), "home-umbrel-data-"));
  const appData = path.join(root, "app-data");
  const jellyfin = path.join(appData, "jellyfin");
  const pihole = path.join(appData, "pi-hole");
  const broken = path.join(appData, "broken");
  mkdirSync(jellyfin, { recursive: true });
  mkdirSync(pihole, { recursive: true });
  mkdirSync(broken, { recursive: true });
  writeFileSync(path.join(jellyfin, "docker-compose.yml"), JELLYFIN_COMPOSE);
  writeFileSync(path.join(jellyfin, "exports.sh"), "export TZ=Europe/Berlin\nexport EXTRA_FLAG='on'\n# a comment\n");
  writeFileSync(path.join(jellyfin, "umbrel-app.yml"), "manifestVersion: 1\nid: jellyfin\nname: Jellyfin\n");
  writeFileSync(path.join(pihole, "docker-compose.yml"), PIHOLE_COMPOSE);
  writeFileSync(path.join(pihole, "exports.sh"), "export PI_HOLE_PASSWORD=s3cret\n");
  writeFileSync(path.join(appData, "README.txt"), "not an app");
  // `broken` has no docker-compose.yml on purpose.
  return appData;
}

/** Fake UmbrelFs over a real temp dir that also reports an escaping ".." entry. */
function hostileFs(): UmbrelFs {
  return {
    readdir: async (_d) => [
      { name: "..", isDirectory: () => true },
      { name: ".", isDirectory: () => true },
      { name: "jellyfin", isDirectory: () => true },
      { name: "not-a-dir.txt", isDirectory: () => false },
    ],
    readFile: async (f) => {
      throw new Error(`no file ${f}`);
    },
    stat: async () => ({ isDirectory: () => true, isFile: () => false }),
  };
}

const DOKPLOY_COMPOSE = `services:
  whoami:
    image: traefik/whoami:latest
    labels:
      - 'traefik.http.routers.whoami.rule=Host(\`whoami.example.com\`)'
    volumes:
      - who_data:/data
volumes:
  who_data:
`;

function dokployFetch(handlers: {
  projects?: unknown;
  compose?: Record<string, unknown>;
  status?: number;
  fail?: boolean;
}): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    if (handlers.fail) throw new Error("connection refused");
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const status = handlers.status ?? 200;
    if (status !== 200) {
      return new Response(JSON.stringify({ message: "nope" }), { status });
    }
    if (url.includes("/api/project.all")) {
      return new Response(JSON.stringify(handlers.projects ?? []), { status: 200 });
    }
    const m = /composeId=([^&]+)/.exec(url);
    if (url.includes("/api/compose.one") && m) {
      const one = handlers.compose?.[decodeURIComponent(m[1])];
      return new Response(JSON.stringify(one ?? null), { status: one ? 200 : 404 });
    }
    return new Response(JSON.stringify(null), { status: 404 });
  }) as typeof fetch;
}

const DOKPLOY_PROJECTS = [
  {
    projectId: "p1",
    name: "apps",
    environments: [
      {
        environmentId: "e1",
        compose: [
          { composeId: "comp-uptime", name: "uptime-kuma" },
          { composeId: "comp-whoami", name: "whoami" },
        ],
      },
    ],
  },
  {
    projectId: "p2",
    name: "legacy",
    compose: [{ composeId: "comp-old", name: "old-stack" }],
  },
];

const DOKPLOY_COMPOSES = {
  "comp-uptime": {
    name: "uptime-kuma",
    composeFile: DOKPLOY_COMPOSE,
    env: "TZ=UTC\n# kept\n",
    domains: [{ host: "status.example.com" }],
  },
  "comp-whoami": { name: "whoami", composeFile: DOKPLOY_COMPOSE, env: "" },
  "comp-old": { name: "old-stack", composeFile: DOKPLOY_COMPOSE, env: "A=B" },
};

// ---------------------------------------------------------------------------
// Umbrel importer
// ---------------------------------------------------------------------------

describe("UmbrelImporter", () => {
  it("detects a valid app-data directory and reports a bad path", async () => {
    const appData = umbrelFixture();
    const ok = new UmbrelImporter(deps());
    await ok.configure({ source: "umbrel", dataPath: appData });
    await expect(ok.detect()).resolves.toBe(true);

    const missing = new UmbrelImporter(deps());
    await missing.configure({ source: "umbrel", dataPath: path.join(appData, "nope") });
    await expect(missing.detect()).resolves.toBe(false);
    expect(missing.detectionError()?.message).toContain("doesn't exist");
  });

  it("scans apps: manifest name, exports.sh env, volumes and Traefik domains", async () => {
    const appData = umbrelFixture();
    const importer = new UmbrelImporter(deps());
    await importer.configure({ source: "umbrel", dataPath: appData });
    const plan = await importer.scan();
    expect(plan.source).toBe("umbrel");
    expect(plan.apps.map((a) => a.externalId).sort()).toEqual(["jellyfin", "pi-hole"]);

    const jellyfin = plan.apps.find((a) => a.externalId === "jellyfin")!;
    expect(jellyfin.name).toBe("Jellyfin");
    expect(jellyfin.kind).toBe("umbrel-app");
    expect(jellyfin.env).toMatchObject({ TZ: "Europe/Berlin", EXTRA_FLAG: "on" });
    expect(jellyfin.volumes).toEqual(["jellyfin_config", "jellyfin_media"]);
    expect(jellyfin.domains).toEqual(["media.example.com"]);

    const pihole = plan.apps.find((a) => a.externalId === "pi-hole")!;
    expect(pihole.name).toBe("Pi hole");
    expect(pihole.env).toEqual({ PI_HOLE_PASSWORD: "s3cret" });
  });

  it("never follows directory entries outside the data path", async () => {
    const appData = umbrelFixture();
    const importer = new UmbrelImporter({ ...deps(), fs: hostileFs() });
    await importer.configure({ source: "umbrel", dataPath: appData });
    // hostileFs reports ".." — confinement must filter it so the scan sees
    // no real app dirs and reports the failure instead of reading outside.
    await expect(importer.scan()).rejects.toMatchObject({ status: 400, code: "no_apps" });
  });

  it("dry-run applies nothing and real apply creates projects pointing at the existing compose file", async () => {
    const appData = umbrelFixture();
    const importer = new UmbrelImporter(deps());
    await importer.configure({ source: "umbrel", dataPath: appData });
    const plan = await importer.scan();

    const dry = await importer.apply(plan, { selectedIds: plan.apps.map((a) => a.externalId), targetDir: dir, dryRun: true });
    expect(dry.created).toHaveLength(2);
    expect(dry.created.every((c) => c.projectId === DRY_RUN_PROJECT_ID)).toBe(true);
    expect(await db.select().from(projects)).toHaveLength(0);

    const result = await importer.apply(plan, {
      selectedIds: ["jellyfin", "pi-hole", "not-real"],
      targetDir: dir,
    });
    expect(result.created).toHaveLength(2);
    expect(result.skipped).toEqual([{ externalId: "not-real", reason: "Not in the scan." }]);

    const rows = await db.select().from(projects);
    expect(rows.map((r) => r.slug).sort()).toEqual(["jellyfin", "pi-hole"]);
    const stackRows = await db.select().from(stacks).where(eq(stacks.projectId, rows[0].id));
    expect(stackRows).toHaveLength(1);
    const stack = stackRows[0];
    expect(stack.source).toBe("local");
    // The stack points at the app's own compose file — nothing is copied under dataDir.
    expect(stack.composePath).toBe(path.join(appData, rows[0].slug, "docker-compose.yml"));
    expect(stack.managed).toBe(false);

    // Importing the same compose project again is a skip, not a duplicate stack.
    const again = await importer.apply(plan, { selectedIds: ["jellyfin"], targetDir: dir });
    expect(again.created).toHaveLength(0);
    expect(again.skipped[0].externalId).toBe("jellyfin");
    expect(again.skipped[0].reason).toContain("already belongs to a stack");
  });
});

// ---------------------------------------------------------------------------
// Dokploy importer
// ---------------------------------------------------------------------------

describe("DokployImporter", () => {
  it("detects reachable instances and reports auth failures", async () => {
    const ok = new DokployImporter({ ...deps(), fetch: dokployFetch({ projects: DOKPLOY_PROJECTS }) });
    await ok.configure({ source: "dokploy", baseUrl: "https://dokploy.example.com/", apiToken: "k" });
    await expect(ok.detect()).resolves.toBe(true);

    const denied = new DokployImporter({ ...deps(), fetch: dokployFetch({ status: 401 }) });
    await denied.configure({ source: "dokploy", baseUrl: "dokploy.example.com", apiToken: "bad" });
    await expect(denied.detect()).resolves.toBe(false);
    expect(denied.detectionError()?.message).toContain("API key");

    const down = new DokployImporter({ ...deps(), fetch: dokployFetch({ fail: true }) });
    await down.configure({ source: "dokploy", baseUrl: "dokploy.example.com", apiToken: "k" });
    await expect(down.detect()).resolves.toBe(false);
    expect(down.detectionError()?.message).toContain("Couldn't reach");
  });

  it("scans compose services from projects and environments, with domains and env", async () => {
    const importer = new DokployImporter({
      ...deps(),
      fetch: dokployFetch({ projects: DOKPLOY_PROJECTS, compose: DOKPLOY_COMPOSES }),
    });
    await importer.configure({ source: "dokploy", baseUrl: "https://dokploy.example.com", apiToken: "k" });
    const plan = await importer.scan();
    expect(plan.apps).toHaveLength(3);
    const ids = plan.apps.map((a) => a.externalId).sort();
    expect(ids).toEqual(["comp-old", "comp-uptime", "comp-whoami"]);

    const uptime = plan.apps.find((a) => a.externalId === "comp-uptime")!;
    expect(uptime.name).toBe("uptime-kuma");
    expect(uptime.kind).toBe("compose");
    expect(uptime.env).toEqual({ TZ: "UTC" });
    // Traefik Host() rule + the Dokploy domains list merge.
    expect(uptime.domains).toEqual(["status.example.com", "whoami.example.com"]);
    expect(uptime.volumes).toEqual(["who_data"]);
  });

  it("applies: dry-run without writes, then real projects with inline stacks", async () => {
    const importer = new DokployImporter({
      ...deps(),
      fetch: dokployFetch({ projects: DOKPLOY_PROJECTS, compose: DOKPLOY_COMPOSES }),
    });
    await importer.configure({ source: "dokploy", baseUrl: "https://dokploy.example.com", apiToken: "k" });
    const plan = await importer.scan();

    const dry = await importer.apply(plan, { selectedIds: ["comp-uptime"], targetDir: dir, dryRun: true });
    expect(dry.created).toEqual([{ externalId: "comp-uptime", projectId: DRY_RUN_PROJECT_ID }]);
    expect(await db.select().from(projects)).toHaveLength(0);

    const result = await importer.apply(plan, { selectedIds: ["comp-uptime", "comp-old"], targetDir: dir });
    expect(result.created).toHaveLength(2);
    const rows = await db.select().from(projects).orderBy(projects.slug);
    expect(rows.map((r) => r.slug).sort()).toEqual(["old-stack", "uptime-kuma"]);

    const stackRows = await db.select().from(stacks);
    expect(stackRows).toHaveLength(2);
    expect(stackRows.every((s) => s.source === "inline" && s.managed)).toBe(true);
    // Managed compose file landed under <targetDir>/projects/<slug>/main/compose.yaml.
    const first = stackRows[0];
    expect(first.composePath).toContain(path.join("projects", rows.find((r) => r.id === first.projectId)!.slug));
    const projectsRoot = path.join(dir, "projects");
    expect(readdirSync(projectsRoot).length).toBeGreaterThan(0);
  });

  it("skips compose services whose fetch fails instead of aborting the scan", async () => {
    const importer = new DokployImporter({
      ...deps(),
      fetch: dokployFetch({ projects: DOKPLOY_PROJECTS, compose: { "comp-uptime": DOKPLOY_COMPOSES["comp-uptime"] } }),
    });
    await importer.configure({ source: "dokploy", baseUrl: "https://dokploy.example.com", apiToken: "k" });
    const plan = await importer.scan();
    expect(plan.apps.map((a) => a.externalId)).toEqual(["comp-uptime"]);
    expect(plan.warnings.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Import service (validation + demo fixtures)
// ---------------------------------------------------------------------------

describe("importers service", () => {
  it("validates the connect config with field errors", async () => {
    await expect(detectSource({ source: "dokploy", apiToken: "x" }, deps())).rejects.toMatchObject({
      status: 400,
      field: "baseUrl",
    });
    await expect(detectSource({ source: "unknown" }, deps())).rejects.toBeInstanceOf(ServiceError);
    await expect(applyImport({ source: "umbrel", dataPath: "/x" }, deps())).rejects.toMatchObject({ status: 400 });
    // Empty selection is valid: the source scans, nothing is applied.
    const empty = await applyImport(
      { source: "umbrel", dataPath: "/any", selectedIds: [] },
      { ...deps(), demo: true },
    );
    expect(empty).toEqual({ created: [], skipped: [] });
  });

  it("returns fixture plans in demo mode for both sources", async () => {
    const dok = await scanSource({ source: "dokploy", baseUrl: "https://x", apiToken: "k" }, { ...deps(), demo: true });
    expect(dok.source).toBe("dokploy");
    expect(dok.apps).toHaveLength(2);
    expect(dok.apps.every((a) => a.kind === "compose" && a.composeYaml)).toBe(true);

    const umb = await scanSource({ source: "umbrel", dataPath: "/any" }, { ...deps(), demo: true });
    expect(umb.apps.map((a) => a.externalId).sort()).toEqual(["jellyfin", "pi-hole"]);

    const det = await detectSource({ source: "dokploy", baseUrl: "https://x", apiToken: "k" }, { ...deps(), demo: true });
    expect(det).toEqual({ detected: true });
  });

  it("demo apply creates real projects (inline stacks) with no network or fs outside dataDir", async () => {
    const plan = demoPlanFor("dokploy");
    const result = await applyImport(
      {
        source: "dokploy",
        baseUrl: "https://x",
        apiToken: "k",
        selectedIds: plan.apps.map((a) => a.externalId),
      },
      { ...deps(), demo: true },
    );
    expect(result.created).toHaveLength(2);
    expect(result.skipped).toHaveLength(0);
    const rows = await db.select().from(projects);
    expect(rows).toHaveLength(2);
    const stackRows = await db.select().from(stacks);
    expect(stackRows.every((s) => s.source === "inline")).toBe(true);
    // All managed files are inside the injected target dir, nowhere else.
    for (const s of stackRows) {
      expect(s.composePath!.startsWith(path.join(dir, "projects"))).toBe(true);
    }
  });
});
