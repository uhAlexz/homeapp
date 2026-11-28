"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Gamepad, Plus } from "@/components/icons";
import { Spinner } from "@/components/projects/parts";
import { testIdFor } from "@/components/projects/testid";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { apiFetch } from "@/lib/api-client";
import type { MinecraftCandidate } from "@/lib/adapters/minecraft";

const POLL_MS = 15_000;

function workloadKind(c: MinecraftCandidate): string {
  if (c.standalone) return "container";
  if (c.composeProject) return "compose project";
  return "swarm service";
}

/**
 * Docker workloads that look like Minecraft servers but aren't managed by
 * Home yet (Dokploy apps, compose projects, bare containers). One row each
 * with an Adopt button that binds the workload to a server record — nothing
 * is redeployed. Hidden entirely when there's nothing to adopt.
 */
export function DetectedServers({ onAdopted }: { onAdopted: () => void }) {
  const [candidates, setCandidates] = useState<MinecraftCandidate[] | null>(null);
  const [adopting, setAdopting] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const out = await apiFetch<{ candidates: MinecraftCandidate[] }>("/api/minecraft/candidates");
    if (out.ok) setCandidates(out.data.candidates);
  }, []);

  useEffect(() => {
    void Promise.resolve().then(refresh);
    const t = window.setInterval(() => {
      if (!document.hidden) void Promise.resolve().then(refresh);
    }, POLL_MS);
    const onVisible = () => {
      if (!document.hidden) void Promise.resolve().then(refresh);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  async function adopt(c: MinecraftCandidate) {
    if (adopting) return;
    setAdopting(c.key);
    const out = await apiFetch(`/api/minecraft/adopt`, { json: { key: c.key } });
    setAdopting(null);
    if (!out.ok) {
      toast.error(out.error, out.hint ? { description: out.hint } : undefined);
      return;
    }
    toast.success(`Adopted ${c.name} — it's now a Minecraft server in Home.`);
    await refresh();
    onAdopted();
  }

  if (!candidates || candidates.length === 0) return null;

  return (
    <section data-testid="mc-detected" aria-labelledby="mc-detected-title" className="space-y-3">
      <div>
        <h2 id="mc-detected-title" className="text-sm font-medium text-foreground">
          Detected servers
        </h2>
        <p className="mt-0.5 text-xs text-muted-foreground">
          These containers look like Minecraft servers but aren&apos;t managed by Home yet. Adopt one to control it here.
        </p>
      </div>
      <div className="grid gap-3 @xl:grid-cols-2">
        {candidates.map((c) => (
          <article
            key={c.key}
            data-testid={`mc-candidate-${testIdFor(c.key)}`}
            title={`Detected via ${c.reason}`}
            className="flex min-w-0 items-center gap-3 rounded-xl border border-border bg-card p-4"
          >
            <span
              aria-hidden
              className="flex size-9 shrink-0 items-center justify-center rounded-[22%] border border-border bg-muted"
            >
              <Gamepad size={18} aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2">
                <h3 className="truncate text-sm font-medium text-foreground" title={c.name}>
                  {c.name}
                </h3>
                <Badge variant="outline" className="shrink-0 font-normal text-muted-foreground">
                  {c.edition === "bedrock" ? "Bedrock" : "Java"}
                </Badge>
                {c.state === "running" ? null : (
                  <Badge variant="outline" className="shrink-0 font-normal text-muted-foreground">
                    {c.state}
                  </Badge>
                )}
              </div>
              <p className="mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                <span className="truncate font-mono" title={c.image}>
                  {c.image}
                </span>
                {c.port !== null ? (
                  <span className="tabular-nums" title="Published game port">
                    :{c.port}
                  </span>
                ) : null}
                <span>
                  {workloadKind(c)}
                  {c.containerIds.length > 1 ? `, ${c.containerIds.length} containers` : ""}
                </span>
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              data-testid={`mc-adopt-${testIdFor(c.key)}`}
              className="h-8 shrink-0 gap-1.5 px-3 text-[13px] active:scale-[0.97] max-md:h-11"
              disabled={adopting !== null}
              onClick={() => void adopt(c)}
            >
              {adopting === c.key ? <Spinner /> : <Plus size={14} aria-hidden />}
              Adopt
            </Button>
          </article>
        ))}
      </div>
    </section>
  );
}
