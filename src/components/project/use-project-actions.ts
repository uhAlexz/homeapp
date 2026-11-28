"use client";

import { useCallback, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { runContainerAction, isStoppedState, type ContainerAction } from "@/components/projects/shared";
import { apiFetch } from "@/lib/api-client";
import type { DeploymentView } from "@/lib/deploy/engine";
import type { ContainerSummary } from "@/lib/docker/types";
import { useProject } from "./project-context";
import {
  deploymentHref,
  hasComposeFile,
  projectHref,
  stackContainers,
  toastApiError,
  type ProjectStack,
} from "./shared";

/** Compose actions on one stack (POST /api/stacks/:id/actions → a deployment). */
export type StackAction = "up" | "down" | "pull" | "restart" | "redeploy";
/** Header actions on the whole project. */
export type ProjectAction = "start" | "stop" | "restart" | "redeploy";

export const STACK_ACTION_COPY: Record<StackAction, { label: string; ing: string; verb: string }> = {
  up: { label: "Start", ing: "Starting", verb: "start" },
  down: { label: "Stop and remove", ing: "Stopping and removing", verb: "stop" },
  pull: { label: "Pull images", ing: "Pulling images for", verb: "pull images for" },
  restart: { label: "Restart", ing: "Restarting", verb: "restart" },
  redeploy: { label: "Redeploy", ing: "Redeploying", verb: "redeploy" },
};

export const PROJECT_ACTION_LABEL: Record<ProjectAction, string> = {
  start: "Start",
  stop: "Stop",
  restart: "Restart",
  redeploy: "Redeploy",
};

/**
 * Start / Stop / Restart / Redeploy for the project, its stacks and single containers.
 *
 * - Stacks with a compose file run compose through the deployment engine (so there's a log).
 * - Stop is non-destructive everywhere: it stops containers (docker stop) instead of `compose down`.
 * - Stacks without a compose file and manually assigned containers use the container API.
 */
export function useProjectActions() {
  const { detail, refresh } = useProject();
  const router = useRouter();
  /** key → action in flight. Keys: "project", `stack:<id>`, `container:<id>`. */
  const [pending, setPending] = useState<Record<string, string>>({});
  const slug = detail.project.slug;
  const projectName = detail.project.name;

  const mark = useCallback((key: string, action: string | null) => {
    setPending((prev) => {
      const next = { ...prev };
      if (action) next[key] = action;
      else delete next[key];
      return next;
    });
  }, []);

  const enqueue = useCallback(
    async (stack: Pick<ProjectStack, "id" | "name">, action: StackAction): Promise<DeploymentView | null> => {
      const out = await apiFetch<{ deployment: DeploymentView }>(
        `/api/stacks/${encodeURIComponent(stack.id)}/actions`,
        { json: { action } },
      );
      if (!out.ok) {
        toastApiError(out, `Couldn't ${STACK_ACTION_COPY[action].verb} ${stack.name}.`);
        return null;
      }
      return out.data.deployment;
    },
    [],
  );

  const announce = useCallback(
    (started: { stack: Pick<ProjectStack, "name">; deployment: DeploymentView }[], action: StackAction) => {
      if (started.length === 0) return;
      const copy = STACK_ACTION_COPY[action];
      if (started.length === 1) {
        const { stack, deployment } = started[0];
        toast.success(`${copy.ing} ${stack.name}`, {
          action: { label: "View log", onClick: () => router.push(deploymentHref(slug, deployment.id)) },
        });
      } else {
        toast.success(`${copy.ing} ${started.length} stacks in ${projectName}`, {
          action: { label: "View deployments", onClick: () => router.push(projectHref(slug, "deployments")) },
        });
      }
    },
    [router, slug, projectName],
  );

  const containers = useMemo(() => detail.group?.containers ?? [], [detail.group]);
  const composeStacks = detail.stacks.filter(hasComposeFile);
  const composeProjects = new Set(composeStacks.map((s) => s.composeProject));
  /** Containers compose can't manage here: stacks without a file + manual assignments. */
  const looseContainers = containers.filter((c) => !c.composeProject || !composeProjects.has(c.composeProject));

  const reasons: Record<ProjectAction, string | null> = {
    start:
      composeStacks.length === 0 && containers.length === 0
        ? "Add a stack first"
        : containers.length > 0 &&
            containers.every((c) => c.state === "running") &&
            composeStacks.every((s) => (s.summary?.containerCount ?? 0) > 0)
          ? "Everything is already running"
          : null,
    stop: containers.some((c) => !isStoppedState(c.state)) ? null : "Nothing is running",
    restart: containers.length === 0 ? "Nothing to restart" : null,
    redeploy:
      detail.stacks.length === 0
        ? "Add a stack first"
        : composeStacks.length === 0
          ? "Redeploy needs a stack with a compose file"
          : null,
  };

  const runProject = useCallback(
    async (action: ProjectAction) => {
      if (pending.project) return;
      mark("project", action);
      try {
        if (action === "stop") {
          const running = containers.filter((c) => !isStoppedState(c.state));
          await runContainerAction("stop", running, projectName);
          return;
        }
        const stackAction: StackAction = action === "start" ? "up" : action;
        const targets =
          action === "restart" ? composeStacks.filter((s) => (s.summary?.containerCount ?? 0) > 0) : composeStacks;
        const started: { stack: ProjectStack; deployment: DeploymentView }[] = [];
        for (const stack of targets) {
          const deployment = await enqueue(stack, stackAction);
          if (deployment) started.push({ stack, deployment });
        }
        announce(started, stackAction);
        if (action !== "redeploy") {
          const loose =
            action === "start" ? looseContainers.filter((c) => c.state !== "running") : looseContainers;
          if (loose.length > 0) await runContainerAction(action, loose, projectName);
        }
      } finally {
        mark("project", null);
        await refresh();
      }
    },
    [pending.project, mark, containers, projectName, composeStacks, looseContainers, enqueue, announce, refresh],
  );

  const runStack = useCallback(
    async (stack: ProjectStack, action: StackAction | "stop") => {
      const key = `stack:${stack.id}`;
      if (pending[key]) return;
      mark(key, action);
      try {
        const own = stackContainers(detail, stack);
        if (action === "stop" || !hasComposeFile(stack)) {
          // No compose file (or a plain stop): act on the containers directly.
          const containerAction: ContainerAction =
            action === "stop" ? "stop" : action === "restart" ? "restart" : "start";
          const targets = containerAction === "stop" ? own.filter((c) => !isStoppedState(c.state)) : own;
          if (targets.length === 0) {
            toast.info(
              action === "stop" ? `Nothing is running in ${stack.name}` : `${stack.name} has no containers to act on`,
              hasComposeFile(stack) ? undefined : { description: "Point this stack at its compose file to deploy it from Home." },
            );
            return;
          }
          await runContainerAction(containerAction, targets, stack.name);
          return;
        }
        const deployment = await enqueue(stack, action);
        if (deployment) announce([{ stack, deployment }], action);
      } finally {
        mark(key, null);
        await refresh();
      }
    },
    [pending, mark, detail, enqueue, announce, refresh],
  );

  const runContainer = useCallback(
    async (container: ContainerSummary, action: ContainerAction) => {
      const key = `container:${container.id}`;
      if (pending[key]) return;
      mark(key, action);
      try {
        await runContainerAction(action, [container], container.name);
      } finally {
        mark(key, null);
        await refresh();
      }
    },
    [pending, mark, refresh],
  );

  return { pending, reasons, runProject, runStack, runContainer };
}
