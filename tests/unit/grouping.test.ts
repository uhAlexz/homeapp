import { describe, expect, it } from "vitest";
import { aggregateStatus, groupContainers } from "@/lib/projects/grouping";
import type { ContainerSummary, ProjectRecord } from "@/lib/docker/types";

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
        { projectId: "p-media", containerName: "uptime-kuma" },
        { projectId: "p-unknown", containerName: "alpha" },
      ],
    });

    expect(groups.map((g) => g.key)).toEqual(["p-empty", "p-media", "p-mon", "p-tools", "auto:Alpha-stack", "auto:zeta", "ungrouped"]);

    const byKey = Object.fromEntries(groups.map((g) => [g.key, g]));
    expect(byKey["p-tools"].containers.map((x) => x.name)).toEqual(["grafana", "portainer"]);
    expect(byKey["p-tools"].status).toBe("running");
    expect(byKey["p-tools"].cpuPercent).toBe(0.3);
    expect(byKey["p-tools"].memBytes).toBe(50);

    expect(byKey["p-mon"].containers.map((x) => x.name)).toEqual(["prometheus"]);
    expect(byKey["p-mon"].status).toBe("degraded");
    expect(byKey["p-mon"].cpuPercent).toBe(0);

    expect(byKey["p-media"].containers.map((x) => x.name)).toEqual(["jellyfin", "sonarr"]);
    expect(byKey["p-media"].status).toBe("partial");
    expect(byKey["p-media"].runningCount).toBe(1);
    expect(byKey["p-media"].total).toBe(2);
    expect(byKey["p-media"].cpuPercent).toBe(1.2);
    expect(byKey["p-media"].memBytes).toBe(100);

    expect(byKey["p-empty"].status).toBe("empty");
    expect(byKey["p-empty"].total).toBe(0);

    expect(byKey["auto:zeta"]).toMatchObject({ name: "zeta", kind: "auto", projectId: null, status: "running" });
    expect(byKey["ungrouped"]).toMatchObject({ name: "Ungrouped", kind: "ungrouped", status: "stopped" });
    expect(byKey["ungrouped"].containers.map((x) => x.name)).toEqual(["uptime-kuma"]);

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
