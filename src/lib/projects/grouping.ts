import type {
  ContainerStats,
  ContainerSummary,
  GroupStatus,
  ProjectAssignment,
  ProjectGroup,
  ProjectRecord,
} from "../docker/types";

export interface GroupingInput {
  containers: ContainerSummary[];
  stats: Record<string, ContainerStats | null | undefined>;
  projects: ProjectRecord[];
  assignments: ProjectAssignment[];
}

export function aggregateStatus(containers: ContainerSummary[]): GroupStatus {
  if (containers.length === 0) return "empty";
  if (containers.some((c) => c.state === "restarting" || c.state === "dead" || c.health === "unhealthy")) {
    return "degraded";
  }
  const running = containers.filter((c) => c.state === "running").length;
  if (running === containers.length) return "running";
  if (running === 0) return "stopped";
  return "partial";
}

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.name.localeCompare(b.name);

export function groupContainers(input: GroupingInput): ProjectGroup[] {
  const { containers, stats, projects, assignments } = input;
  const folderIds = new Set(projects.filter((p) => p.kind === "folder").map((p) => p.id));
  const manual = new Map<string, string>();
  for (const a of assignments) {
    if (folderIds.has(a.projectId) && !manual.has(a.containerName)) manual.set(a.containerName, a.projectId);
  }
  const composeOwner = new Map<string, string>();
  for (const p of projects) {
    if (p.kind === "compose" && p.composeProject && !composeOwner.has(p.composeProject)) {
      composeOwner.set(p.composeProject, p.id);
    }
  }

  const registered = new Map<string, ContainerSummary[]>(projects.map((p) => [p.id, []]));
  const auto = new Map<string, ContainerSummary[]>();
  const ungrouped: ContainerSummary[] = [];

  for (const c of containers) {
    const manualId = manual.get(c.name);
    const composeId = c.composeProject ? composeOwner.get(c.composeProject) : undefined;
    if (manualId) registered.get(manualId)!.push(c);
    else if (composeId) registered.get(composeId)!.push(c);
    else if (c.composeProject) {
      const list = auto.get(c.composeProject) ?? [];
      list.push(c);
      auto.set(c.composeProject, list);
    } else ungrouped.push(c);
  }

  const build = (
    base: Pick<ProjectGroup, "key" | "projectId" | "name" | "kind" | "composeProject" | "composePath" | "icon" | "description">,
    list: ContainerSummary[],
  ): ProjectGroup => {
    const sorted = [...list].sort(byName);
    let cpu = 0;
    let mem = 0;
    for (const c of sorted) {
      const s = stats[c.id];
      if (s) {
        cpu += s.cpuPercent;
        mem += s.memBytes;
      }
    }
    return {
      ...base,
      containers: sorted,
      status: aggregateStatus(sorted),
      runningCount: sorted.filter((c) => c.state === "running").length,
      total: sorted.length,
      cpuPercent: Math.round(cpu * 10) / 10,
      memBytes: mem,
    };
  };

  const registeredGroups = [...projects].sort(byName).map((p) =>
    build(
      {
        key: p.id,
        projectId: p.id,
        name: p.name,
        kind: p.kind,
        composeProject: p.composeProject,
        composePath: p.composePath,
        icon: p.icon,
        description: p.description ?? null,
      },
      registered.get(p.id) ?? [],
    ),
  );

  const autoGroups = [...auto.entries()]
    .map(([label, list]) => {
      const composePath = list.find((c) => c.composeConfigFiles)?.composeConfigFiles?.split(",")[0] ?? null;
      return build(
        { key: `auto:${label}`, projectId: null, name: label, kind: "auto", composeProject: label, composePath, icon: null, description: null },
        list,
      );
    })
    .sort(byName);

  const result = [...registeredGroups, ...autoGroups];
  if (ungrouped.length > 0) {
    result.push(
      build(
        { key: "ungrouped", projectId: null, name: "Ungrouped", kind: "ungrouped", composeProject: null, composePath: null, icon: null, description: null },
        ungrouped,
      ),
    );
  }
  return result;
}
