"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api-client";
import type { DeploymentView } from "@/lib/deploy/engine";
import { useProject } from "./project-context";
import { isActiveDeployment, toDate } from "./shared";

export interface ProjectDeployment extends DeploymentView {
  stackName: string;
  stackSlug: string;
}

export interface DeploymentsError {
  message: string;
  hint?: string;
}

const ACTIVE_POLL_MS = 2_000;
const IDLE_POLL_MS = 10_000;

/**
 * Deployments of every stack in the project, newest first. Polls fast while one is active and
 * reloads as soon as a stack's latest deployment changes in the project detail (e.g. right
 * after a header action).
 */
export function useProjectDeployments(opts: { limit?: number } = {}) {
  const { limit = 30 } = opts;
  const { detail } = useProject();
  const stacksRef = useRef(detail.stacks);
  useEffect(() => {
    stacksRef.current = detail.stacks;
  });

  const stackKey = detail.stacks.map((s) => s.id).join(",");
  const latestKey = detail.stacks
    .map((s) => `${s.summary?.latestDeployment?.id ?? ""}:${s.summary?.latestDeployment?.status ?? ""}`)
    .join(",");

  const [deployments, setDeployments] = useState<ProjectDeployment[] | null>(null);
  const [error, setError] = useState<DeploymentsError | null>(null);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    const stacks = stacksRef.current;
    const results = await Promise.all(
      stacks.map(async (s) => ({
        stack: s,
        out: await apiFetch<{ deployments: DeploymentView[] }>(
          `/api/stacks/${encodeURIComponent(s.id)}/deployments?limit=${limit}`,
        ),
      })),
    );
    if (mine !== seq.current) return;
    const merged: ProjectDeployment[] = [];
    let firstError: DeploymentsError | null = null;
    for (const { stack, out } of results) {
      if (out.ok) {
        for (const d of out.data.deployments ?? []) merged.push({ ...d, stackName: stack.name, stackSlug: stack.slug });
      } else if (out.status !== 401 && !firstError) {
        firstError = { message: `Couldn't load deployments for ${stack.name}. ${out.error}`, hint: out.hint };
      }
    }
    merged.sort(
      (a, b) =>
        (toDate(b.startedAt as Date | string)?.getTime() ?? 0) - (toDate(a.startedAt as Date | string)?.getTime() ?? 0),
    );
    setDeployments(merged.slice(0, limit));
    setError(firstError);
  }, [limit]);

  // Initial load, and again whenever the set of stacks or their latest deployment changes.
  useEffect(() => {
    void Promise.resolve().then(load);
  }, [load, stackKey, latestKey]);

  const anyActive = (deployments ?? []).some(isActiveDeployment);
  useEffect(() => {
    const t = window.setInterval(
      () => {
        if (!document.hidden) void load();
      },
      anyActive ? ACTIVE_POLL_MS : IDLE_POLL_MS,
    );
    return () => window.clearInterval(t);
  }, [load, anyActive]);

  return { deployments, error, reload: load, anyActive };
}
