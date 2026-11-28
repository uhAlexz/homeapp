import { describe, expect, it } from "vitest";
import { aggregateStatus, groupContainers } from "@/lib/projects/grouping";
import type { ContainerSummary, ProjectRecord, StackRecord } from "@/lib/docker/types";

const c = (name: string, extra: Partial<ContainerSummary> = {}): ContainerSummary => ({
  id: `id-${name}`,
  name,
  image: "img:latest",
  imageId: "sha256:abc",
  state: "running",
  status: "Up 1 hour",
  labels: {},
  createdAt: 0,
  ...extra,
});

const proj = (id: string, name: string, kind: ProjectRecord["kind"], composeProject: string | null = null): ProjectRecord => ({
  id,
  name,
  slug: id,
  kind,
  composeProject,
  composePath: composeProject ? `/srv/${composeProject}/compose.yaml` : null,
  icon: null,
});

describe("aggregateStatus", () => {
  it("covers every status", () => {
    expect(aggregateStatus([])).toBe("empty");
    expect(aggregateStatus([c("a"), c("b")])).toBe("running");
    expect(aggregateStatus([c("a", { state: "exited" }), c("b", { state: "created" })])).toBe("stopped");
    expect(aggregateStatus([c("a"), c("b", { state: "exited" })])).toBe("partial");
    expect(aggregateStatus([c("a"), c("b", { state: "restarting" })])).toBe("degraded");
    expect(aggregateStatus([c("a", { state: "dead" })])).toBe("degraded");
    expect(aggregateStatus([c("a", { health: "unhealthy" }), c("b")])).toBe("degraded");
    expect(aggregateStatus([c("a", { health: "starting" })])).toBe("running");
  });
});

describe("groupContainers", () => {
  const containers = [
    c("jellyfin", { composeProject: "media" }),
    c("sonarr", { composeProject: "media", state: "exited" }),
    c("grafana", { composeProject: "monitoring" }),
    c("prometheus", { composeProject: "monitoring", health: "unhealthy" }),
    c("Zeta", { composeProject: "zeta" }),
    c("alpha", { composeProject: "Alpha-stack" }),
    c("portainer"),
    c("uptime-kuma", { state: "exited" }),
  ];
  const projects = [
    proj("p-media", "Media", "compose", "media"),
    proj("p-tools", "tools", "folder"),
    proj("p-empty", "Backups", "compose", "backups"),
    proj("p-mon", "Monitoring", "compose", "monitoring"),
  ];

  it("applies precedence, statuses and sort order", () => {
    const groups = groupContainers({
      containers,
      stats: {
        "id-jellyfin": { cpuPercent: 1.24, memBytes: 100, memLimitBytes: 1000 },
        "id-grafana": { cpuPercent: 0.33, memBytes: 50, memLimitBytes: 1000 },
        "id-prometheus": null,
      },
      projects,
      assignments: [
        { projectId: "p-tools", containerName: "portainer" },
        { projectId: "p-tools", containerName: "grafana" },
        // v3: manual assignments count for any registered project, not just folders.
        { projectId: "p-media", containerName: "uptime-kuma" },
        { projectId: "p-unknown", containerName: "alpha" },
      ],
    });

    expect(groups.map((g) => g.key)).toEqual(["p-empty", "p-media", "p-mon", "p-tools", "auto:Alpha-stack", "auto:zeta"]);

    const byKey = Object.fromEntries(groups.map((g) => [g.key, g]));
    expect(byKey["p-tools"].containers.map((x) => x.name)).toEqual(["grafana", "portainer"]);
    expect(byKey["p-tools"].status).toBe("running");
    expect(byKey["p-tools"].cpuPercent).toBe(0.3);
    expect(byKey["p-tools"].memBytes).toBe(50);

    expect(byKey["p-mon"].containers.map((x) => x.name)).toEqual(["prometheus"]);
    expect(byKey["p-mon"].status).toBe("degraded");
    expect(byKey["p-mon"].cpuPercent).toBe(0);

    expect(byKey["p-media"].containers.map((x) => x.name)).toEqual(["jellyfin", "sonarr", "uptime-kuma"]);
    expect(byKey["p-media"].status).toBe("partial");
    expect(byKey["p-media"].runningCount).toBe(1);
    expect(byKey["p-media"].total).toBe(3);
    expect(byKey["p-media"].cpuPercent).toBe(1.2);
    expect(byKey["p-media"].memBytes).toBe(100);

    expect(byKey["p-empty"].status).toBe("empty");
    expect(byKey["p-empty"].total).toBe(0);

    expect(byKey["auto:zeta"]).toMatchObject({ name: "zeta", kind: "auto", projectId: null, status: "running" });
    expect(byKey["ungrouped"]).toBeUndefined();

    const all = groups.flatMap((g) => g.containers.map((x) => x.id));
    expect(all.sort()).toEqual(containers.map((x) => x.id).sort());
  });

  it("carries the stored description, null when absent", () => {
    const groups = groupContainers({
      containers: [c("a", { composeProject: "x" }), c("b")],
      stats: {},
      projects: [{ ...proj("p", "Solo", "folder"), description: "My stuff" }, proj("q", "Bare", "folder")],
      assignments: [],
    });
    const byKey = Object.fromEntries(groups.map((g) => [g.key, g]));
    expect(byKey["p"].description).toBe("My stuff");
    expect(byKey["q"].description).toBeNull();
    expect(byKey["auto:x"].description).toBeNull();
    expect(byKey["ungrouped"].description).toBeNull();
  });

  it("omits ungrouped when empty and keeps empty registered projects", () => {
    const groups = groupContainers({ containers: [], stats: {}, projects: [proj("p", "Solo", "folder")], assignments: [] });
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ key: "p", status: "empty", runningCount: 0, cpuPercent: 0, memBytes: 0 });
  });

  it("sums stats and rounds cpu", () => {
    const groups = groupContainers({
      containers: [c("a", { composeProject: "x" }), c("b", { composeProject: "x" }), c("c", { composeProject: "x" })],
      stats: { "id-a": { cpuPercent: 0.06, memBytes: 10, memLimitBytes: 1 }, "id-b": { cpuPercent: 0.06, memBytes: 5, memLimitBytes: 1 } },
      projects: [],
      assignments: [],
    });
    expect(groups[0]).toMatchObject({ key: "auto:x", cpuPercent: 0.1, memBytes: 15, runningCount: 3 });
  });
});

describe("groupContainers with v3 stacks", () => {
  const stack = (id: string, projectId: string, composeProject: string, createdAt: number, extra: Partial<StackRecord> = {}): StackRecord => ({
    id,
    projectId,
    name: id,
    slug: id,
    source: "inline",
    managed: true,
    composeProject,
    composePath: `/data/projects/${projectId}/${id}/compose.yaml`,
    createdAt,
    ...extra,
  });

  it("treats a multi-stack project as one cluster with per-stack summaries", () => {
    const groups = groupContainers({
      containers: [
        c("web", { composeProject: "shop" }),
        c("worker", { composeProject: "shop", state: "exited" }),
        c("pg", { composeProject: "shop-db" }),
        c("stray", { composeProject: "other" }),
        c("manual"),
      ],
      stats: {},
      projects: [proj("p-shop", "Shop", "folder")],
      assignments: [{ projectId: "p-shop", containerName: "manual" }],
      stacks: [stack("db", "p-shop", "shop-db", 2), stack("main", "p-shop", "shop", 1), stack("orphan", "p-gone", "gone", 0)],
      latestDeployments: {
        main: { id: "d1", status: "success", trigger: "create", summary: "Containers are up", startedAt: "2026-01-01T00:00:00.000Z", finishedAt: null },
      },
    });
    const byKey = Object.fromEntries(groups.map((g) => [g.key, g]));
    const shop = byKey["p-shop"];
    expect(shop).toMatchObject({ kind: "compose", slug: "p-shop", composeProject: "shop", status: "partial", total: 4 });
    expect(shop.composePath).toBe("/data/projects/p-shop/main/compose.yaml"); // oldest stack for compat
    expect(shop.containers.map((x) => x.name)).toEqual(["manual", "pg", "web", "worker"]);
    expect(shop.stacks.map((s) => ({ id: s.id, status: s.status, n: s.containerCount, running: s.runningCount }))).toEqual([
      { id: "main", status: "partial", n: 2, running: 1 },
      { id: "db", status: "running", n: 1, running: 1 },
    ]);
    expect(shop.stacks[0].latestDeployment?.id).toBe("d1");
    expect(shop.stacks[1].latestDeployment).toBeNull();
    // Stacks of unknown projects are ignored; their labels become auto groups.
    expect(byKey["auto:other"]).toMatchObject({ kind: "auto", slug: null, stacks: [] });
    expect(byKey["auto:gone"]).toBeUndefined();
  });

  it("synthesizes stacks from legacy compose rows when none are passed", () => {
    const groups = groupContainers({
      containers: [c("jellyfin", { composeProject: "media" })],
      stats: {},
      projects: [proj("p-media", "Media", "compose", "media")],
      assignments: [],
    });
    expect(groups[0].stacks).toEqual([
      expect.objectContaining({ id: "legacy:p-media", composeProject: "media", source: "local", managed: false, containerCount: 1 }),
    ]);
  });

  it("an empty project with no stacks stays a folder", () => {
    const groups = groupContainers({ containers: [], stats: {}, projects: [proj("p", "Empty", "compose")], assignments: [], stacks: [] });
    expect(groups[0]).toMatchObject({ kind: "folder", composeProject: null, stacks: [], status: "empty" });
  });

  it("groups swarm task containers by service name and lets a stack own the service", () => {
    const groups = groupContainers({
      containers: [
        // Two replicas of one service + a single-replica service: task ids
        // differ but the service name is the stable workload key.
        c("svc-api.1.aaa", { swarmService: "svc-api" }),
        c("svc-api.2.bbb", { swarmService: "svc-api", state: "exited" }),
        c("dokploy-traefik.1.ccc", { swarmService: "dokploy-traefik" }),
        c("plain-compose", { composeProject: "myapp" }),
        c("orphan"),
      ],
      stats: {},
      projects: [proj("p-swarm", "My Swarm App", "folder"), proj("p-compose", "Compose App", "folder")],
      assignments: [],
      stacks: [
        stack("swarm-stack", "p-swarm", "svc-api", 1),
        stack("compose-stack", "p-compose", "myapp", 1),
      ],
    });
    const byKey = Object.fromEntries(groups.map((g) => [g.key, g]));

    const swarm = byKey["p-swarm"];
    expect(swarm.containers.map((x) => x.name)).toEqual(["svc-api.1.aaa", "svc-api.2.bbb"]);
    expect(swarm.status).toBe("partial");
    expect(swarm.stacks[0]).toMatchObject({ composeProject: "svc-api", containerCount: 2, runningCount: 1 });

    // Unowned services auto-group under the service name like compose projects.
    expect(byKey["auto:dokploy-traefik"]).toMatchObject({ kind: "auto", name: "dokploy-traefik", total: 1 });
    expect(byKey["p-compose"].containers.map((x) => x.name)).toEqual(["plain-compose"]);
    expect(byKey["ungrouped"].containers.map((x) => x.name)).toEqual(["orphan"]);
  });
});
