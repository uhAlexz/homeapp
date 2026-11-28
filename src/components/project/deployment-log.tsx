"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Close, Copy, Download, Layers, Warning } from "@/components/icons";
import { Spinner } from "@/components/projects/parts";
import { copyText } from "@/components/projects/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { apiFetch } from "@/lib/api-client";
import type { DeployLogLine, DeploymentLogChunk, DeploymentView } from "@/lib/deploy/engine";
import { cn } from "@/lib/utils";
import {
  DeploymentDuration,
  DeploymentStatusDot,
  deploymentStatusLabel,
  ErrorCallout,
  isActiveDeployment,
  RelativeTime,
  triggerLabel,
} from "./shared";

const POLL_MS = 1_000;
const NEAR_BOTTOM_PX = 48;
const MAX_LINES = 10_000;

export interface DeploymentLogTarget extends DeploymentView {
  stackName?: string;
}

function isStepLine(line: DeployLogLine): boolean {
  return line.stream === "system" && line.text.startsWith("==>");
}

/**
 * docker compose writes all of its progress ("Pulling", "Container x  Started") to stderr, so the
 * stream alone doesn't mean trouble: only stderr lines that read like an error are tinted red.
 */
const ERROR_TEXT = /(error|errors|failed|fatal|denied|unhealthy|cannot|can't|unable)/i;
function isErrorLine(line: DeployLogLine): boolean {
  return line.stream === "stderr" && ERROR_TEXT.test(line.text);
}

function lineText(line: DeployLogLine): string {
  return line.ts ? `${line.ts} ${line.text}` : line.text;
}

/**
 * Live deployment log: tails /api/deployments/:id/log?offset= every second until the server
 * says it's done, auto-scrolls while the reader is at the bottom, and shows the error (message +
 * hint) when the deployment failed. Remount with `key={deployment.id}` to switch deployments.
 */
export function DeploymentLog({
  deployment,
  canRedeploy,
  redeployReason,
  onCancel,
  onRedeploy,
  onFinished,
  className,
}: {
  deployment: DeploymentLogTarget;
  canRedeploy: boolean;
  redeployReason?: string | null;
  onCancel: () => Promise<void>;
  onRedeploy: () => Promise<void>;
  /** Called once when the log reports the deployment is done (lets the list refresh). */
  onFinished?: () => void;
  className?: string;
}) {
  const [lines, setLines] = useState<DeployLogLine[] | null>(null);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<{ message: string; hint?: string } | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [redeploying, setRedeploying] = useState(false);
  const offsetRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const finishedRef = useRef(false);
  const onFinishedRef = useRef(onFinished);
  useEffect(() => {
    onFinishedRef.current = onFinished;
  });

  const id = deployment.id;
  const active = isActiveDeployment(deployment);

  const poll = useCallback(async (): Promise<boolean> => {
    const out = await apiFetch<DeploymentLogChunk>(
      `/api/deployments/${encodeURIComponent(id)}/log?offset=${offsetRef.current}`,
    );
    if (!out.ok) {
      if (out.status !== 401) setError({ message: out.error, hint: out.hint });
      return out.status === 404; // gone: stop polling
    }
    setError(null);
    offsetRef.current = out.data.nextOffset;
    const fresh = out.data.lines ?? [];
    setLines((prev) => {
      const next = [...(prev ?? []), ...fresh];
      return next.length > MAX_LINES ? next.slice(next.length - MAX_LINES) : next;
    });
    if (out.data.done) {
      setDone(true);
      if (!finishedRef.current) {
        finishedRef.current = true;
        onFinishedRef.current?.();
      }
    }
    return out.data.done;
  }, [id]);

  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    const tick = async () => {
      const finished = await poll();
      if (stopped || finished) return;
      timer = window.setTimeout(() => void tick(), POLL_MS);
    };
    void tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [poll]);

  // Keep the newest line in view while the reader hasn't scrolled up.
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [lines]);

  function onScroll() {
    const el = scrollRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
  }

  async function cancel() {
    setCancelling(true);
    await onCancel();
    setCancelling(false);
  }

  async function redeploy() {
    setRedeploying(true);
    await onRedeploy();
    setRedeploying(false);
  }

  async function copyAll() {
    const text = (lines ?? []).map(lineText).join("\n");
    if (await copyText(text)) toast.success("Copied the deployment log");
    else toast.error("Couldn't copy the log. Select the lines and copy them manually.");
  }

  function download() {
    const blob = new Blob([`${(lines ?? []).map(lineText).join("\n")}\n`], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `deployment-${id.slice(0, 8)}.log`;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }

  const failure = deployment.error;
  const cancelled = deployment.status === "cancelled";

  return (
    <section
      aria-label="Deployment log"
      className={cn("flex min-h-0 min-w-0 flex-col gap-3", className)}
      data-testid="deployment-log"
      data-deployment-id={id}
    >
      <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <DeploymentStatusDot status={deployment.status} />
            <h2 className="truncate text-sm font-medium">
              {deployment.summary ?? deploymentStatusLabel(deployment.status)}
            </h2>
            <Badge variant="outline" className="font-normal text-muted-foreground">
              {triggerLabel(deployment.trigger)}
            </Badge>
          </div>
          <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            {deployment.stackName ? <span>{deployment.stackName}</span> : null}
            <span>{deploymentStatusLabel(deployment.status)}</span>
            <span>
              Started <RelativeTime value={deployment.startedAt as Date | string} />
            </span>
            <span>
              Took <DeploymentDuration deployment={deployment} />
            </span>
            {deployment.commitSha ? (
              <code className="font-mono" title={deployment.commitSha}>
                {deployment.commitSha.slice(0, 7)}
              </code>
            ) : null}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {active ? (
            <Button
              variant="outline"
              className="h-8 gap-1.5 max-md:h-11"
              disabled={cancelling}
              onClick={() => void cancel()}
              data-testid="deployment-cancel"
            >
              {cancelling ? <Spinner /> : <Close size={14} aria-hidden />}
              Cancel
            </Button>
          ) : null}
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex">
                <Button
                  className="h-8 gap-1.5 max-md:h-11"
                  disabled={!canRedeploy || redeploying}
                  onClick={() => void redeploy()}
                  data-testid="deployment-redeploy"
                >
                  {redeploying ? <Spinner /> : <Layers size={14} aria-hidden />}
                  Redeploy
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent>{canRedeploy ? "Run this stack's deployment again" : (redeployReason ?? "Can't redeploy this stack")}</TooltipContent>
          </Tooltip>
        </div>
      </header>

      {failure && !cancelled ? (
        <ErrorCallout
          title="Deployment failed"
          message={failure.message}
          hint={failure.hint ?? "Check the log below for the step that failed, fix it, then redeploy."}
          data-testid="deployment-error"
        />
      ) : null}
      {cancelled ? (
        <ErrorCallout
          tone="warning"
          title="Cancelled"
          message={failure?.message ?? "This deployment was cancelled before it finished."}
          hint="Containers may be partly updated. Redeploy to finish the rollout."
        />
      ) : null}

      <div className="flex min-h-80 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-black">
        <div
          ref={scrollRef}
          onScroll={onScroll}
          role="log"
          aria-live={active ? "polite" : "off"}
          aria-label="Deployment output"
          tabIndex={0}
          className="min-h-0 flex-1 overflow-auto font-mono text-xs leading-5 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset lg:max-h-[min(36rem,calc(100dvh-22rem))] max-lg:max-h-[60dvh]"
        >
          {lines === null ? (
            error ? (
              <div role="alert" className="flex h-full min-h-60 flex-col items-center justify-center gap-2 p-6 text-center">
                <p className="max-w-sm font-mono text-xs text-red-400">{error.message}</p>
                {error.hint ? <p className="max-w-sm text-xs text-neutral-500">{error.hint}</p> : null}
              </div>
            ) : (
              <div className="flex h-full min-h-60 items-center justify-center text-neutral-500">
                <Spinner size={20} />
                <span className="sr-only">Loading the log</span>
              </div>
            )
          ) : lines.length === 0 ? (
            <div className="flex h-full min-h-60 items-center justify-center p-6">
              <p className="text-neutral-500">{done ? "This deployment wrote no output." : "Waiting for output…"}</p>
            </div>
          ) : (
            <div className="py-2">
              {lines.map((line, i) => {
                const step = isStepLine(line);
                return (
                  <div
                    key={i}
                    className={cn(
                      "grid grid-cols-[4.25rem_minmax(0,1fr)] gap-x-2 px-3 hover:bg-white/[0.04]",
                      step && i > 0 && "mt-2",
                    )}
                  >
                    <span className="whitespace-pre text-neutral-600 select-none" title={line.ts || undefined}>
                      {line.ts ? line.ts.slice(11, 19) : ""}
                    </span>
                    <span
                      className={cn(
                        "break-words whitespace-pre-wrap [overflow-wrap:anywhere]",
                        isErrorLine(line)
                          ? "text-red-400"
                          : step
                            ? "font-semibold text-white"
                            : line.stream === "system"
                              ? "text-neutral-400"
                              : "text-neutral-200",
                      )}
                    >
                      {line.text || " "}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-white/10 px-3 py-1.5 font-mono text-[11px] text-neutral-500 tabular-nums">
          <span className="min-w-0 truncate">
            {lines ? `${lines.length} ${lines.length === 1 ? "line" : "lines"}` : ""}
          </span>
          <span className="flex shrink-0 items-center gap-2">
            {error && lines !== null ? (
              <span role="status" className="inline-flex items-center gap-1 text-red-400" title={error.hint ?? error.message}>
                <Warning size={12} aria-hidden />
                Couldn&apos;t refresh, retrying
              </span>
            ) : (
              <span>{done ? "Finished" : "Live"}</span>
            )}
            {lines && lines.length > 0 ? (
              <span className="flex items-center">
                <FooterButton label="Copy log" onClick={() => void copyAll()}>
                  <Copy size={12} aria-hidden />
                </FooterButton>
                <FooterButton label="Download log" onClick={download}>
                  <Download size={12} aria-hidden />
                </FooterButton>
              </span>
            ) : null}
          </span>
        </div>
      </div>
    </section>
  );
}

function FooterButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          className="text-neutral-500 hover:bg-white/10 hover:text-neutral-200 max-md:size-9"
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
