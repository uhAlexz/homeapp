"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Download, Storage } from "@/components/icons";
import { EmptyState, Spinner } from "@/components/projects/parts";
import { BackupsTable } from "@/components/project/tabs/backups-table";
import { ErrorPanel, formatAbsolute, formatRelative, useNow } from "@/components/project/tabs/tab-shared";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch } from "@/lib/api-client";
import type { ProjectBackups } from "@/lib/backups/types";
import { formatBytes } from "@/lib/format";
import { useMinecraftServer } from "../server-context";

const BUSY_POLL_MS = 3_000;
const IDLE_POLL_MS = 30_000;

/**
 * Backups tab: world backups through the shared backups engine — the whole
 * managed dir (compose, .env and the data/ world folder) goes into the
 * archive. Lists via /api/projects/minecraft/backups filtered to this stack.
 */
export function MinecraftBackupsTab() {
  const { server } = useMinecraftServer();
  const [data, setData] = useState<ProjectBackups | null>(null);
  const [error, setError] = useState<{ message: string; hint?: string } | null>(null);
  const [backingUp, setBackingUp] = useState(false);
  const seqRef = useRef(0);
  const now = useNow(30_000);

  const reload = useCallback(async () => {
    const seq = ++seqRef.current;
    const out = await apiFetch<ProjectBackups>(`/api/projects/minecraft/backups`);
    if (seq !== seqRef.current) return;
    if (out.ok) {
      setData({ ...out.data, backups: out.data.backups.filter((b) => b.stackId === server.id) });
      setError(null);
    } else if (out.status !== 401) {
      setError({ message: out.error, hint: out.hint });
    }
  }, [server.id]);

  const backups = data?.backups ?? [];
  const anyBusy = backups.some((b) => b.status === "queued" || b.status === "running" || b.restore?.status === "running");

  useEffect(() => {
    void Promise.resolve().then(reload);
    const t = window.setInterval(() => {
      if (!document.hidden) void reload();
    }, anyBusy ? BUSY_POLL_MS : IDLE_POLL_MS);
    return () => window.clearInterval(t);
  }, [reload, anyBusy]);

  async function backupNow() {
    if (backingUp) return;
    setBackingUp(true);
    const out = await apiFetch(`/api/minecraft/servers/${server.id}/backup`, { method: "POST" });
    setBackingUp(false);
    if (!out.ok) {
      if (out.status !== 401) toast.error(out.error, out.hint ? { description: out.hint } : undefined);
      return;
    }
    toast.success(`Backing up ${server.name}`);
    void reload();
  }

  if (error && !data) {
    return <ErrorPanel title="Couldn't load backups" error={{ ...error, status: 500 }} onRetry={() => void reload()} testId="mc-backups-error" />;
  }
  if (!data) {
    return (
      <div className="space-y-4" aria-busy="true">
        <span className="sr-only">Loading backups</span>
        <Skeleton className="h-36 rounded-xl" />
        <Skeleton className="h-56 rounded-xl" />
      </div>
    );
  }

  const success = backups.filter((b) => b.status === "success");
  const totalBytes = success.reduce((acc, b) => acc + (b.bytes ?? 0), 0);

  return (
    <div className="space-y-4">
      <Card size="sm" data-testid="mc-backups">
        <CardHeader className="border-b">
          <CardTitle>World backups</CardTitle>
          <CardDescription>
            Compressed archives of {server.name}&apos;s files — world, config, mods and plugins — in{" "}
            <span className="font-medium text-foreground">{data.storage.target}</span>.
          </CardDescription>
          <CardAction>
            <Button size="sm" className="max-md:h-11" onClick={() => void backupNow()} disabled={backingUp} data-testid="mc-backup-now">
              {backingUp ? <Spinner /> : <Download size={14} aria-hidden />}
              Back up now
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
          <div>
            <p className="text-xs text-muted-foreground">Last backup</p>
            {success[0] ? (
              <p title={formatAbsolute(success[0].startedAt)}>
                <time dateTime={success[0].startedAt}>{formatRelative(success[0].startedAt, now)}</time>
              </p>
            ) : (
              <p className="text-muted-foreground">Never</p>
            )}
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Stored</p>
            <p className="tabular-nums">
              {formatBytes(totalBytes)}{" "}
              <span className="text-muted-foreground">
                in {success.length} {success.length === 1 ? "archive" : "archives"}
              </span>
            </p>
          </div>
        </CardContent>
      </Card>

      {backups.length === 0 ? (
        <EmptyState
          icon={Storage}
          title="No backups yet"
          description="Back up the world now — it covers everything the server has written so far."
          action={
            <Button size="sm" className="max-md:h-11" onClick={() => void backupNow()} disabled={backingUp}>
              {backingUp ? <Spinner /> : <Download size={14} aria-hidden />}
              Back up now
            </Button>
          }
        />
      ) : (
        <Card size="sm" data-testid="mc-backups-history">
          <CardHeader>
            <CardTitle>History</CardTitle>
            <CardDescription>{data.storage.dir}</CardDescription>
          </CardHeader>
          <CardContent>
            <BackupsTable backups={backups} onChanged={() => void reload()} />
          </CardContent>
        </Card>
      )}
    </div>
  );
}
