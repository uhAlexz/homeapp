"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Gamepad, Plus, Warning } from "@/components/icons";
import { PageBody, PageHeader } from "@/components/page-header";
import { EmptyState, Spinner } from "@/components/projects/parts";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch } from "@/lib/api-client";
import type { MinecraftServer } from "@/lib/adapters/minecraft";
import { cn } from "@/lib/utils";
import { DetectedServers } from "./detected-servers";
import { NewServerDialog } from "./new-server-dialog";
import { MinecraftServerCard } from "./server-card";

const CONTROL_H = "h-9 max-md:h-11";

/**
 * Minecraft module view: polls /api/minecraft/servers and renders one card per
 * server with console + players inside an expandable area.
 */
export function MinecraftView() {
  const [servers, setServers] = useState<MinecraftServer[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const seqRef = useRef(0);
  const appliedRef = useRef(0);

  const refresh = useCallback(async (): Promise<boolean> => {
    const seq = ++seqRef.current;
    const out = await apiFetch<{ servers: MinecraftServer[] }>("/api/minecraft/servers");
    if (seq < appliedRef.current) return out.ok;
    appliedRef.current = seq;
    if (out.ok) {
      setServers(out.data.servers);
      setLoadError(null);
    } else {
      setLoadError(out.error);
    }
    return out.ok;
  }, []);

  useEffect(() => {
    void Promise.resolve().then(refresh);
    const t = window.setInterval(() => {
      if (!document.hidden) void Promise.resolve().then(refresh);
    }, 5_000);
    const onVisible = () => {
      if (!document.hidden) void Promise.resolve().then(refresh);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  async function retry() {
    setRetrying(true);
    await refresh();
    setRetrying(false);
  }

  let content: ReactNode;
  if (!servers) {
    content = loadError ? (
      <EmptyState
        icon={Warning}
        tone="error"
        title="Couldn't load servers"
        description={loadError}
        action={
          <Button variant="outline" className={cn(CONTROL_H, "gap-1.5")} disabled={retrying} onClick={() => void retry()}>
            {retrying ? <Spinner /> : null}
            Try again
          </Button>
        }
      />
    ) : (
      <div className="grid gap-4 @xl:grid-cols-2 @4xl:grid-cols-3" aria-busy="true">
        <span className="sr-only">Loading servers</span>
        {Array.from({ length: 3 }, (_, i) => (
          <Skeleton key={i} className="h-40 rounded-xl" />
        ))}
      </div>
    );
  } else if (servers.length === 0) {
    content = (
      <EmptyState
        icon={Gamepad}
        title="No servers yet"
        description="Create a Java or Bedrock server — Home deploys it as a stack in the Minecraft project."
        action={
          <Button className={cn(CONTROL_H, "gap-1.5")} onClick={() => setCreateOpen(true)}>
            <Plus size={16} aria-hidden />
            New server
          </Button>
        }
      />
    );
  } else {
    content = (
      <div className="grid gap-4 @xl:grid-cols-2">
        {servers.map((s) => (
          <MinecraftServerCard key={s.id} server={s} onChanged={() => void refresh()} />
        ))}
      </div>
    );
  }

  return (
    <>
      <PageHeader
        title="Minecraft"
        description="Java and Bedrock game servers, running as Home stacks."
        actions={
          <Button
            data-testid="mc-new-server"
            className={cn(CONTROL_H, "gap-1.5")}
            onClick={() => setCreateOpen(true)}
          >
            <Plus size={16} aria-hidden />
            New server
          </Button>
        }
      />
      <PageBody className="@container space-y-5">
        {content}
        <DetectedServers onAdopted={() => void refresh()} />
      </PageBody>
      <NewServerDialog open={createOpen} onOpenChange={setCreateOpen} onCreated={() => void refresh()} />
    </>
  );
}
