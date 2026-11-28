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
import type { ContainerSummary } from "@/lib/docker/types";
import { DOKPLOY_MOUNT_HINT, DokployImporter, DRY_RUN_PROJECT_ID } from "@/lib/importers/dokploy";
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

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status });
}

function dokployFetch(handlers: {
  projects?: unknown;
  compose?: Record<string, unknown>;
  applications?: Record<string, unknown>;
  applicationList?: unknown;
  projectNames?: Record<string, unknown>;
  status?: number;
  fail?: boolean;
}): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    if (handlers.fail) throw new Error("connection refused");
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const status = handlers.status ?? 200;
    if (status !== 200) return json({ message: "nope" }, status);
    if (url.includes("/api/project.all")) return json(handlers.projects ?? []);
    const pm = /projectId=([^&]+)/.exec(url);
    if (url.includes("/api/project.one") && pm) {
      const one = handlers.projectNames?.[decodeURIComponent(pm[1])];
      return json(one ?? null, one ? 200 : 404);
    }
    const cm = /composeId=([^&]+)/.exec(url);
    if (url.includes("/api/compose.one") && cm) {
      const one = handlers.compose?.[decodeURIComponent(cm[1])];
      return json(one ?? null, one ? 200 : 404);
    }
    if (url.includes("/api/application.all")) return json(handlers.applicationList ?? []);
    const am = /applicationId=([^&]+)/.exec(url);
    if (url.includes("/api/application.one") && am) {
      const one = handlers.applications?.[decodeURIComponent(am[1])];
      return json(one ?? null, one ? 200 : 404);
    }
    return json(null, 404);
  }) as typeof fetch;
}

function container(partial: Partial<ContainerSummary>): ContainerSummary {
  return {
    id: `c-${partial.name ?? "x"}`,
    name: "x",
    image: "img:latest",
    imageId: "sha256:x",
    state: "running",
    status: "Up 2 hours",
    labels: {},
    createdAt: Date.now(),
    ...partial,
  };
}

/** Dokploy "Discord Bots" project: two compose apps (one git-connected → no composeFile) + one swarm app. */
const DOKPLOY_PROJECTS = [
  {
    projectId: "p1",
    name: "Discord Bots",
    environments: [
      {
        environmentId: "e1",
        compose: [
          { composeId: "comp-uptime", name: "uptime-kuma" },
          { composeId: "comp-gitie", name: "gitie" },
        ],
        applications: [{ applicationId: "app-minie", name: "minie" }],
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
    appName: "discord-bots-uptime-kuma-a1b2c3",
    projectId: "p1",
    composeFile: DOKPLOY_COMPOSE,
    env: "TZ=UTC\n# kept\n",
    domains: [{ host: "status.example.com" }],
  },
  // Git-connected compose app: the record has no composeFile — the checkout
  // lives on the host at /etc/dokploy/compose/<appName>/code/.
  "comp-gitie": {
    name: "gitie",
    appName: "discord-bots-gitie-d4e5f6",
    projectId: "p1",
    env: "GIT_REPO=example/repo",
  },
  "comp-old": {
    name: "old-stack",
    appName: "legacy-old-stack-g7h8i9",
    projectId: "p2",
    composeFile: DOKPLOY_COMPOSE,
    env: "A=B",
  },
};

const DOKPLOY_APPLICATIONS = {
  // Gitea-connected swarm app: no compose file anywhere — containers carry
  // com.docker.swarm.service.name=<appName> instead of compose labels.
  "app-minie": {
    name: "minie",
    appName: "discord-bots-minie-ig145z",
    projectId: "p1",
    env: "DISCORD_TOKEN=x",
    buildType: "nixpacks",
  },
};

/** app-luna only shows up via application.all (not nested) on a project the API can't name. */
const DOKPLOY_APPLICATION_LIST = [{ applicationId: "app-luna", name: "luna", projectId: "p9" }];

const DOKPLOY_APPLICATIONS_FULL = {
  ...DOKPLOY_APPLICATIONS,
  "app-luna": { name: "luna", appName: "discord-bots-luna-m9n8o7", projectId: "p9", env: "" },
};

const DOKPLOY_CONTAINERS = [
  container({
    name: "uptime-kuma.1",
    composeProject: "discord-bots-uptime-kuma-a1b2c3",
    labels: { "com.docker.compose.project": "discord-bots-uptime-kuma-a1b2c3" },
  }),
  container({
    name: "discord-bots-minie-ig145z.1.abc123",
    swarmService: "discord-bots-minie-ig145z",
    labels: { "com.docker.swarm.service.name": "discord-bots-minie-ig145z" },
  }),
];

const DOKPLOY_COMPOSE_PATH = (appName: string) => `/etc/dokploy/compose/${appName}/code/docker-compose.yml`;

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

  it("scans compose services and applications, nesting apps under their Dokploy project", async () => {
    docker.listContainers = async () => DOKPLOY_CONTAINERS;
    const importer = new DokployImporter({
      ...deps(),
      existsSync: () => false,
      fetch: dokployFetch({
        projects: DOKPLOY_PROJECTS,
        compose: DOKPLOY_COMPOSES,
        applications: DOKPLOY_APPLICATIONS_FULL,
        applicationList: DOKPLOY_APPLICATION_LIST,
      }),
    });
    await importer.configure({ source: "dokploy", baseUrl: "https://dokploy.example.com", apiToken: "k" });
    const plan = await importer.scan();
    expect(plan.apps.map((a) => a.externalId).sort()).toEqual([
      "app-luna",
      "app-minie",
      "comp-gitie",
      "comp-old",
      "comp-uptime",
    ]);

    const uptime = plan.apps.find((a) => a.externalId === "comp-uptime")!;
    expect(uptime.name).toBe("uptime-kuma");
    expect(uptime.kind).toBe("compose");
    expect(uptime.projectName).toBe("Discord Bots");
    expect(uptime.appName).toBe("discord-bots-uptime-kuma-a1b2c3");
    expect(uptime.composePath).toBe(DOKPLOY_COMPOSE_PATH("discord-bots-uptime-kuma-a1b2c3"));
    expect(uptime.env).toEqual({ TZ: "UTC" });
    // Traefik Host() rule + the Dokploy domains list merge.
    expect(uptime.domains).toEqual(["status.example.com", "whoami.example.com"]);
    expect(uptime.volumes).toEqual(["who_data"]);
    // /etc/dokploy isn't mounted into this Home — a per-app warning says so.
    expect(uptime.warning).toContain("/etc/dokploy");

    // Git-connected compose app: no composeFile in the record — imported anyway.
    const gitie = plan.apps.find((a) => a.externalId === "comp-gitie")!;
    expect(gitie.kind).toBe("compose");
    expect(gitie.appName).toBe("discord-bots-gitie-d4e5f6");
    expect(gitie.composePath).toBe(DOKPLOY_COMPOSE_PATH("discord-bots-gitie-d4e5f6"));

    // Swarm app: detected via the swarm service label on its running tasks.
    const minie = plan.apps.find((a) => a.externalId === "app-minie")!;
    expect(minie.kind).toBe("application");
    expect(minie.appName).toBe("discord-bots-minie-ig145z");
    expect(minie.composePath).toBeUndefined();
    expect(minie.projectName).toBe("Discord Bots");

    // Only reachable via application.all on a project the API can't name —
    // the project name falls back to the appName prefix.
    const luna = plan.apps.find((a) => a.externalId === "app-luna")!;
    expect(luna.projectName).toBe("Discord Bots");
    expect(luna.kind).toBe("application");
  });

  it("falls back to an application record type when no containers carry the appName", async () => {
    docker.listContainers = async () => [];
    const importer = new DokployImporter({
      ...deps(),
      existsSync: () => true,
      fetch: dokployFetch({
        projects: DOKPLOY_PROJECTS,
        compose: DOKPLOY_COMPOSES,
        applications: DOKPLOY_APPLICATIONS,
      }),
    });
    await importer.configure({ source: "dokploy", baseUrl: "https://dokploy.example.com", apiToken: "k" });
    const plan = await importer.scan();
    const minie = plan.apps.find((a) => a.externalId === "app-minie")!;
    // Applications are swarm services even before their first deploy.
    expect(minie.kind).toBe("application");
    // A readable compose root means no per-app warning.
    const uptime = plan.apps.find((a) => a.externalId === "comp-uptime")!;
    expect(uptime.warning).toBeUndefined();
  });

  it("applies: one Home project per Dokploy project, one local stack per app", async () => {
    docker.listContainers = async () => DOKPLOY_CONTAINERS;
    const importer = new DokployImporter({
      ...deps(),
      existsSync: () => false,
      fetch: dokployFetch({
        projects: DOKPLOY_PROJECTS,
        compose: DOKPLOY_COMPOSES,
        applications: DOKPLOY_APPLICATIONS,
      }),
    });
    await importer.configure({ source: "dokploy", baseUrl: "https://dokploy.example.com", apiToken: "k" });
    const plan = await importer.scan();

    const dry = await importer.apply(plan, { selectedIds: ["comp-uptime"], targetDir: dir, dryRun: true });
    expect(dry.created).toEqual([{ externalId: "comp-uptime", projectId: DRY_RUN_PROJECT_ID }]);
    expect(await db.select().from(projects)).toHaveLength(0);

    const result = await importer.apply(plan, {
      selectedIds: plan.apps.map((a) => a.externalId),
      targetDir: dir,
    });
    expect(result.skipped).toEqual([]);
    expect(result.created).toHaveLength(4);
    // /etc/dokploy isn't readable here → the mount hint comes back once.
    expect(result.hints).toEqual([DOKPLOY_MOUNT_HINT]);

    const rows = await db.select().from(projects);
    expect(rows.map((r) => r.name).sort()).toEqual(["Discord Bots", "legacy"]);
    const bots = rows.find((r) => r.name === "Discord Bots")!;

    const stackRows = await db.select().from(stacks).where(eq(stacks.projectId, bots.id));
    expect(stackRows).toHaveLength(3);
    expect(stackRows.every((s) => s.source === "local" && !s.managed)).toBe(true);
    const byApp = new Map(stackRows.map((s) => [s.composeProject, s]));

    const uptime = byApp.get("discord-bots-uptime-kuma-a1b2c3")!;
    expect(uptime.name).toBe("uptime-kuma");
    expect(uptime.composePath).toBe(path.resolve(DOKPLOY_COMPOSE_PATH("discord-bots-uptime-kuma-a1b2c3")));

    const gitie = byApp.get("discord-bots-gitie-d4e5f6")!;
    expect(gitie.name).toBe("gitie");

    const minie = byApp.get("discord-bots-minie-ig145z")!;
    expect(minie.name).toBe("minie");
    expect(minie.composePath).toBeNull();

    const legacyStacks = await db.select().from(stacks).where(eq(stacks.projectId, rows.find((r) => r.name === "legacy")!.id));
    expect(legacyStacks.map((s) => s.composeProject)).toEqual(["legacy-old-stack-g7h8i9"]);

    // Re-importing lands in the same project and skips the existing stack.
    const again = await importer.apply(plan, { selectedIds: ["comp-uptime"], targetDir: dir });
    expect(again.created).toHaveLength(0);
    expect(again.skipped[0].reason).toContain("already belongs to a stack");
    expect(await db.select().from(projects)).toHaveLength(2);
  });

  it("still creates the stack when /etc/dokploy isn't mounted, then groups it once it is", async () => {
    const importer = new DokployImporter({
      ...deps(),
      existsSync: () => false,
      fetch: dokployFetch({ projects: DOKPLOY_PROJECTS, compose: DOKPLOY_COMPOSES }),
    });
    await importer.configure({ source: "dokploy", baseUrl: "https://dokploy.example.com", apiToken: "k" });
    const plan = await importer.scan();
    const result = await importer.apply(plan, { selectedIds: ["comp-uptime"], targetDir: dir });
    expect(result.created).toHaveLength(1);
    expect(result.hints).toEqual([DOKPLOY_MOUNT_HINT]);
    const stack = (await db.select().from(stacks))[0];
    // The path is stored anyway — grouping works off the label, and the file
    // appears as soon as the host path is mounted into Home.
    expect(stack.composePath).toBe(path.resolve(DOKPLOY_COMPOSE_PATH("discord-bots-uptime-kuma-a1b2c3")));
    expect(stack.managed).toBe(false);
  });

  it("skips records with no deployment name and services whose fetch fails, without aborting the scan", async () => {
    const importer = new DokployImporter({
      ...deps(),
      fetch: dokployFetch({
        projects: DOKPLOY_PROJECTS,
        compose: {
          "comp-uptime": DOKPLOY_COMPOSES["comp-uptime"],
          "comp-gitie": { name: "gitie", projectId: "p1" }, // no appName
          // comp-old missing → fetch 404
        },
      }),
    });
    await importer.configure({ source: "dokploy", baseUrl: "https://dokploy.example.com", apiToken: "k" });
    const plan = await importer.scan();
    expect(plan.apps.map((a) => a.externalId)).toEqual(["comp-uptime"]);
    expect(plan.warnings.length).toBeGreaterThanOrEqual(2);
    expect(plan.warnings.some((w) => w.includes("deployment name"))).toBe(true);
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
    // A compose app and a swarm app nested under one Dokploy project.
    expect(dok.apps.every((a) => a.projectName === "Demo Apps" && a.appName)).toBe(true);
    expect(dok.apps.map((a) => a.kind).sort()).toEqual(["application", "compose"]);

    const umb = await scanSource({ source: "umbrel", dataPath: "/any" }, { ...deps(), demo: true });
    expect(umb.apps.map((a) => a.externalId).sort()).toEqual(["jellyfin", "pi-hole"]);

    const det = await detectSource({ source: "dokploy", baseUrl: "https://x", apiToken: "k" }, { ...deps(), demo: true });
    expect(det).toEqual({ detected: true });
  });

  it("demo apply creates real projects (local stacks) with no network or fs outside dataDir", async () => {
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
    // Both apps nest under the one "Demo Apps" project.
    const rows = await db.select().from(projects);
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe("Demo Apps");
    const stackRows = await db.select().from(stacks);
    expect(stackRows).toHaveLength(2);
    expect(stackRows.every((s) => s.source === "local" && !s.managed)).toBe(true);
    // Compose stack keeps the Dokploy host path; the swarm app has none.
    const compose = stackRows.find((s) => s.composeProject === "demo-apps-uptime-kuma-a1b2c3")!;
    expect(compose.composePath).toBe(path.resolve("/etc/dokploy/compose/demo-apps-uptime-kuma-a1b2c3/code/docker-compose.yml"));
    const swarm = stackRows.find((s) => s.composeProject === "demo-apps-minie-d4e5f6")!;
    expect(swarm.composePath).toBeNull();
    // Nothing written under the target dir — local stacks point at host paths.
    expect(readdirSync(dir)).toHaveLength(0);
    expect(result.hints).toEqual([DOKPLOY_MOUNT_HINT]);
  });
});
