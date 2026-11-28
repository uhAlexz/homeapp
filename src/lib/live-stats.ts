"use client";

import { useEffect, useRef } from "react";
import { apiFetch } from "@/lib/api-client";

export interface LiveContainerStats {
  cpuPercent: number;
  memBytes: number;
}

export type LiveStatsMap = Record<string, LiveContainerStats | null>;

/**
 * Sum stats over a group's containers. Returns null when the snapshot knows
 * none of the container ids (cold cache) so callers can keep the last value
 * instead of flashing zeros.
 */
export function sumContainerStats(
  containers: readonly { id: string }[],
  stats: LiveStatsMap,
): { cpuPercent: number; memBytes: number } | null {
  let cpu = 0;
  let mem = 0;
  let seen = 0;
  for (const c of containers) {
    const s = stats[c.id];
    if (s) {
      cpu += s.cpuPercent;
      mem += s.memBytes;
      seen += 1;
    }
  }
  return seen === 0 ? null : { cpuPercent: Math.round(cpu * 10) / 10, memBytes: mem };
}

/** Merge a live stats snapshot into group cards (cpu/mem only; containers/state untouched). */
export function mergeGroupStats<T extends { containers: readonly { id: string }[]; cpuPercent: number; memBytes: number }>(
  groups: readonly T[],
  stats: LiveStatsMap,
): T[] {
  return groups.map((g) => {
    const sum = sumContainerStats(g.containers, stats);
    return sum ? { ...g, cpuPercent: sum.cpuPercent, memBytes: sum.memBytes } : g;
  });
}

/**
 * Poll `GET /api/stats` — an instant cache snapshot that also kicks the
 * server's single-flight refresh — so rendered cpu/mem values track the
 * daemon within a couple of seconds instead of waiting on the slower
 * overview poll. Pauses while the tab is hidden.
 */
export function useLiveStats(onStats: (stats: LiveStatsMap) => void, intervalMs = 3_000): void {
  const cbRef = useRef(onStats);
  useEffect(() => {
    cbRef.current = onStats;
  }, [onStats]);
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      if (document.hidden || !alive) return;
      const out = await apiFetch<{ at: number; stats: LiveStatsMap }>("/api/stats");
      if (alive && out.ok) cbRef.current(out.data.stats);
    };
    const t = window.setInterval(() => void tick(), intervalMs);
    const onVisible = () => void tick();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      window.clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [intervalMs]);
}
