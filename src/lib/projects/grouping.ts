import type {
  ContainerStats,
  ContainerSummary,
  DeploymentBrief,
  GroupDomain,
  GroupStatus,
  ProjectAssignment,
  ProjectGroup,
  ProjectRecord,
  StackRecord,
  StackSummary,
} from "../docker/types";

export interface GroupingInput {
  containers: ContainerSummary[];
  stats: Record<string, ContainerStats | null | undefined>;
  projects: ProjectRecord[];
  assignments: ProjectAssignment[];
  /**
   * v3 stacks. When omitted (legacy callers/tests), one stack is synthesized
   * per compose project row with a compose_project, mirroring migration 0002.
   */
  stacks?: StackRecord[];
  /** Latest deployment per stack id. */
  latestDeployments?: Record<string, DeploymentBrief | null | undefined>;
  /** Domains per registered project id (built from the domains table). */
  domainsByProject?: ReadonlyMap<string, GroupDomain[]>;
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

const ts = (v: StackRecord["createdAt"]): number =>
  v === undefined ? 0 : v instanceof Date ? v.getTime() : typeof v === "number" ? v : Date.parse(v) || 0;

export function legacyStacks(projects: ProjectRecord[]): StackRecord[] {
  return projects
    .filter((p) => p.kind === "compose" && p.composeProject)
    .map((p) => ({
      id: `legacy:${p.id}`,
      projectId: p.id,
      name: p.name,
      slug: p.composeProject!,
      source: "local" as const,
      managed: false,
      composeProject: p.composeProject!,
      composePath: p.composePath,
    }));
}

/**
 * Precedence: manual assignment (any registered project) > stack whose
 * compose project matches the container label > auto group per unregistered
 * label > "Ungrouped".
 */
export function groupContainers(input: GroupingInput): ProjectGroup[] {
  const { containers, stats, projects, assignments } = input;
  const projectIds = new Set(projects.map((p) => p.id));
  const stackList = (input.stacks ?? legacyStacks(projects)).filter((s) => projectIds.has(s.projectId));
  const latest = input.latestDeployments ?? {};

  const manual = new Map<string, string>();
  for (const a of assignments) {
    if (projectIds.has(a.projectId) && !manual.has(a.containerName)) manual.set(a.containerName, a.projectId);
  }

  const stackOwner = new Map<string, StackRecord>();
  for (const s of stackList) {
    if (!stackOwner.has(s.composeProject)) stackOwner.set(s.composeProject, s);
  }
  const stacksByProject = new Map<string, StackRecord[]>();
  for (const s of stackList) {
    const list = stacksByProject.get(s.projectId) ?? [];
    list.push(s);
    stacksByProject.set(s.projectId, list);
  }
  for (const list of stacksByProject.values()) list.sort((a, b) => ts(a.createdAt) - ts(b.createdAt));

  const registered = new Map<string, ContainerSummary[]>(projects.map((p) => [p.id, []]));
  const perStack = new Map<string, ContainerSummary[]>(stackList.map((s) => [s.id, []]));
  const auto = new Map<string, ContainerSummary[]>();
  const ungrouped: ContainerSummary[] = [];

  for (const c of containers) {
    const manualId = manual.get(c.name);
    // Workload key: compose project label, else swarm service name (swarm task
    // containers carry no compose labels; the service name groups all replicas
    // and survives redeploys since task ids change).
    const key = c.composeProject ?? c.swarmService;
    const stack = key ? stackOwner.get(key) : undefined;
    if (manualId) registered.get(manualId)!.push(c);
    else if (stack) {
      registered.get(stack.projectId)!.push(c);
      perStack.get(stack.id)!.push(c);
    } else if (key) {
      const list = auto.get(key) ?? [];
      list.push(c);
      auto.set(key, list);
    } else ungrouped.push(c);
  }

  const build = (
    base: Pick<
      ProjectGroup,
      "key" | "projectId" | "slug" | "name" | "kind" | "composeProject" | "composePath" | "icon" | "description" | "stacks" | "domains"
    >,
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

  const summarizeStack = (s: StackRecord): StackSummary => {
    const list = perStack.get(s.id) ?? [];
    return {
      id: s.id,
      name: s.name,
      slug: s.slug,
      source: s.source,
      managed: s.managed,
      composeProject: s.composeProject,
      composePath: s.composePath,
      templateId: s.templateId ?? null,
      status: aggregateStatus(list),
      containerCount: list.length,
      runningCount: list.filter((c) => c.state === "running").length,
      latestDeployment: latest[s.id] ?? null,
    };
  };

  const registeredGroups = [...projects].sort(byName).map((p) => {
    const own = stacksByProject.get(p.id) ?? [];
    const first = own[0];
    return build(
      {
        key: p.id,
        projectId: p.id,
        slug: p.slug,
        name: p.name,
        kind: own.length > 0 ? "compose" : "folder",
        composeProject: first?.composeProject ?? null,
        composePath: first?.composePath ?? null,
        icon: p.icon,
        description: p.description ?? null,
        stacks: own.map(summarizeStack),
        domains: input.domainsByProject?.get(p.id) ?? [],
      },
      registered.get(p.id) ?? [],
    );
  });

  const autoGroups = [...auto.entries()]
    .map(([label, list]) => {
      const composePath = list.find((c) => c.composeConfigFiles)?.composeConfigFiles?.split(",")[0] ?? null;
      return build(
        {
          key: `auto:${label}`,
          projectId: null,
          slug: null,
          name: label,
          kind: "auto",
          composeProject: label,
          composePath,
          icon: null,
          description: null,
          stacks: [],
          domains: [],
        },
        list,
      );
    })
    .sort(byName);

  const result = [...registeredGroups, ...autoGroups];
  if (ungrouped.length > 0) {
    result.push(
      build(
        {
          key: "ungrouped",
          projectId: null,
          slug: null,
          name: "Ungrouped",
          kind: "ungrouped",
          composeProject: null,
          composePath: null,
          icon: null,
          description: null,
          stacks: [],
          domains: [],
        },
        ungrouped,
      ),
    );
  }
  return result;
}
