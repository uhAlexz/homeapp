"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import type { CleanupHistoryEntry, HistoryResponse } from "@/app/api/debloat/service";
import { Check, Close, Loader, Restart, Warning } from "@/components/icons";
import { GlassSlideToConfirm } from "@/components/liquid-glass";
import { PageBody, PageHeader } from "@/components/page-header";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { DEBLOAT_CATEGORIES, sumBytes } from "@/lib/debloat/plan";
import type {
  CleanupResult,
  DebloatCategory,
  DebloatItem,
  DebloatPlan,
  DebloatSelection,
} from "@/lib/docker/types";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";
import { CategorySection } from "./category-section";
import { CleanupHistory } from "./cleanup-history";
import { apiFetch, useBeforeUnload, type ApiResult } from "@/lib/api-client";
import {
  CATEGORY_META,
  FAILED_ITEMS_HINT,
  countLabel,
  exactBytes,
  formatWhen,
  plural,
  scannedAgoLabel,
  scannedLabel,
} from "./copy";

type Selection = Record<DebloatCategory, ReadonlySet<string>>;

/** GET /api/debloat/cleanup/<jobId> response shape. */
interface CleanupJobView {
  id: string;
  status: "running" | "done" | "error";
  pass: number;
  doneItems: number;
  totalItems: number;
  reclaimedBytes: number;
  error: string | null;
  result: CleanupResult | null;
  plan: DebloatPlan | null;
  auditId: string | null;
}
type Outcome<T> = ApiResult<T>;
type ConfirmLine = { category: DebloatCategory; label: string; bytes: number };

/** Error toasts that carry a failure reason stay long enough to read. */
const ERROR_TOAST_MS = 10_000;

function defaultSelection(plan: DebloatPlan): Selection {
  const out = {} as Record<DebloatCategory, ReadonlySet<string>>;
  for (const cat of DEBLOAT_CATEGORIES) {
    out[cat] = new Set(CATEGORY_META[cat].defaultSelected ? plan.categories[cat].items.map((i) => i.id) : []);
  }
  return out;
}

function defaultOpen(): Record<DebloatCategory, boolean> {
  const out = {} as Record<DebloatCategory, boolean>;
  for (const cat of DEBLOAT_CATEGORIES) out[cat] = true;
  return out;
}

/** Mobile targets are ≥44px; desktop stays Dokploy-compact. */
const TOUCH = "h-11 md:h-8";

function StatCard({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <Card size="sm" className="gap-1 px-4 py-4">
      <p className="text-sm text-muted-foreground">{label}</p>
      <div className="min-h-8 min-w-0 text-2xl leading-8 font-semibold tracking-tight text-foreground tabular-nums">
        {children}
      </div>
      <div className="min-h-4 truncate text-xs text-muted-foreground">{hint}</div>
    </Card>
  );
}

function LoadingState() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Scanning">
      <div className="grid gap-3 sm:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <Card key={i} size="sm" className="gap-2 px-4 py-4">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-7 w-28" />
            <Skeleton className="h-3 w-20" />
          </Card>
        ))}
      </div>
      {DEBLOAT_CATEGORIES.map((cat) => (
        <Skeleton key={cat} className="h-16 rounded-xl" />
      ))}
    </div>
  );
}

export function DebloatView({ demoMode }: { demoMode: boolean }) {
  const [plan, setPlan] = useState<DebloatPlan | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [open, setOpen] = useState(defaultOpen);
  const [scanning, setScanning] = useState(true);
  const [scanError, setScanError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirm, setConfirm] = useState<{ bytes: string; lines: ConfirmLine[] }>({ bytes: "", lines: [] });
  const [cleaning, setCleaning] = useState(false);
  const [cleaningVia, setCleaningVia] = useState<"slider" | "button" | null>(null);
  const [cleanProgress, setCleanProgress] = useState<{ done: number; total: number } | null>(null);
  const cleaningRef = useRef(false);
  const [lastResult, setLastResult] = useState<CleanupResult | null>(null);
  const [history, setHistory] = useState<CleanupHistoryEntry[] | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  // Set whenever a plan arrives (before any "Scanned …" label renders) and every 30s.
  const [now, setNow] = useState(0);

  const applyPlan = useCallback((next: DebloatPlan) => {
    setPlan(next);
    setSelection(defaultSelection(next));
    setNow(Date.now());
  }, []);

  const finishScan = useCallback(
    (outcome: Outcome<DebloatPlan>) => {
      // 401: apiFetch is already redirecting to /login; keep the loading state until it does.
      if (!outcome.ok && outcome.status === 401) return;
      setScanning(false);
      if (outcome.ok) {
        setScanError(null);
        applyPlan(outcome.data);
      } else {
        setScanError(outcome.error);
      }
    },
    [applyPlan],
  );

  const finishHistory = useCallback((outcome: Outcome<HistoryResponse>) => {
    setHistoryLoading(false);
    if (outcome.ok) {
      setHistory(outcome.data.entries);
      setHistoryError(null);
    } else if (outcome.status !== 401) {
      setHistoryError(outcome.error);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void apiFetch<DebloatPlan>("/api/debloat/scan").then((o) => active && finishScan(o));
    void apiFetch<HistoryResponse>("/api/debloat/history").then((o) => active && finishHistory(o));
    return () => {
      active = false;
    };
  }, [finishScan, finishHistory]);

  const reloadHistory = useCallback(() => {
    setHistoryLoading(true);
    void apiFetch<HistoryResponse>("/api/debloat/history").then(finishHistory);
  }, [finishHistory]);

  // Closing or reloading the tab mid-cleanup would hide the result; ask first.
  useBeforeUnload(cleaning);

  // Keeps "Scanned just now" honest without re-scanning.
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, []);

  const rescan = useCallback(() => {
    setScanning(true);
    setScanError(null);
    void apiFetch<DebloatPlan>("/api/debloat/scan").then(finishScan);
  }, [finishScan]);

  const selectedItems = useMemo<DebloatItem[]>(() => {
    if (!plan || !selection) return [];
    return DEBLOAT_CATEGORIES.flatMap((cat) =>
      plan.categories[cat].items.filter((i) => selection[cat].has(i.id)),
    );
  }, [plan, selection]);
  const selectedBytes = sumBytes(selectedItems);

  function openConfirm() {
    const byCat = new Map<DebloatCategory, DebloatItem[]>();
    for (const item of selectedItems) byCat.set(item.category, [...(byCat.get(item.category) ?? []), item]);
    // Snapshot so the dialog doesn't change while it closes over a refreshed plan.
    setConfirm({
      bytes: formatBytes(selectedBytes),
      lines: DEBLOAT_CATEGORIES.flatMap((cat) => {
        const items = byCat.get(cat);
        return items?.length ? [{ category: cat, label: countLabel(cat, items.length), bytes: sumBytes(items) }] : [];
      }),
    });
    setConfirmOpen(true);
  }

  function toggleItem(cat: DebloatCategory, id: string, checked: boolean) {
    setSelection((prev) => {
      if (!prev) return prev;
      const next = new Set(prev[cat]);
      if (checked) next.add(id);
      else next.delete(id);
      return { ...prev, [cat]: next };
    });
  }

  function toggleCategory(cat: DebloatCategory, checked: boolean) {
    if (!plan) return;
    const ids = checked ? plan.categories[cat].items.map((i) => i.id) : [];
    setSelection((prev) => (prev ? { ...prev, [cat]: new Set(ids) } : prev));
  }

  async function cleanUp(via: "slider" | "button") {
    if (cleaningRef.current || selectedItems.length === 0) return;
    const body: DebloatSelection = {};
    for (const item of selectedItems) (body[item.category] ??= []).push(item.id);

    cleaningRef.current = true;
    setCleaning(true);
    setCleaningVia(via);
    setCleanProgress(null);
    const start = await apiFetch<{ jobId: string }>("/api/debloat/cleanup", {
      method: "POST",
      json: { confirm: true, selection: body },
    });
    // 401: apiFetch is redirecting to /login with its own toast.
    if (!start.ok && start.status === 401) return;
    if (!start.ok || !start.data) {
      cleaningRef.current = false;
      setCleaning(false);
      setCleaningVia(null);
      setCleanProgress(null);
      setConfirmOpen(false);
      toast.error("Couldn't clean up", {
        description: start.ok ? "The cleanup job didn't start." : start.error,
        duration: ERROR_TOAST_MS,
      });
      return;
    }

    // The cleanup runs server-side in the background (multiple passes — a
    // removal can orphan new items, which is what "keeps finding more" was).
    // The dialog stays open showing live progress.
    let job: CleanupJobView | null = null;
    let pollFailures = 0;
    for (;;) {
      await new Promise((r) => setTimeout(r, 900));
      const poll = await apiFetch<CleanupJobView>(`/api/debloat/cleanup/${start.data.jobId}`);
      if (!poll.ok && poll.status === 401) return;
      if (poll.ok && poll.data) {
        pollFailures = 0;
        job = poll.data;
        setCleanProgress({ done: job.doneItems, total: Math.max(job.totalItems, job.doneItems) });
        if (job.status !== "running") break;
      } else if (++pollFailures >= 10) break; // server restarted → job is gone
    }

    cleaningRef.current = false;
    setCleaning(false);
    setCleaningVia(null);
    setCleanProgress(null);
    setConfirmOpen(false);

    if (!job || job.status === "error" || !job.result) {
      toast.error("Couldn't clean up", {
        description: job?.error ?? "The cleanup stopped before it finished — rescan to see what's left.",
        duration: ERROR_TOAST_MS,
      });
      if (job?.plan) applyPlan(job.plan);
      return;
    }
    if (job.result.results.length === 0) {
      toast.info("Nothing to clean up. The selected items are already gone.");
      if (job.plan) applyPlan(job.plan);
      reloadHistory();
      return;
    }

    const { result, plan: fresh } = { result: job.result, plan: job.plan };
    setLastResult(result);
    if (fresh) applyPlan(fresh);
    const removed = result.results.length - result.failed;
    if (result.failed === 0) {
      toast.success(`Cleaned up ${formatBytes(result.reclaimedBytes)}`);
    } else if (removed === 0) {
      toast.error(`Nothing was cleaned up. ${plural(result.failed, "item", "items")} failed.`, {
        description: "See the result below for what went wrong.",
        duration: ERROR_TOAST_MS,
      });
    } else {
      toast.warning(
        `Cleaned up ${formatBytes(result.reclaimedBytes)}, ${plural(result.failed, "item", "items")} failed`,
        { description: "See the result below for what went wrong.", duration: ERROR_TOAST_MS },
      );
    }
    reloadHistory();
  }

  const busy = scanning || cleaning;
  const cleanupLabel = `Clean up ${formatBytes(selectedBytes)}`;
  const lastCleanup = history?.[0] ?? null;

  return (
    <>
      <PageHeader
        title="Debloat"
        description="Find what's taking up space and clear it safely."
        actions={
          <>
            {plan && now > 0 && !scanError ? (
              <span className="text-xs text-muted-foreground" data-testid="debloat-scanned-ago">
                {scanning ? "Scanning…" : scannedAgoLabel(plan.scannedAt, now)}
              </span>
            ) : null}
            <Button variant="outline" className={TOUCH} onClick={rescan} disabled={busy}>
              {scanning ? (
                <Loader aria-hidden className="size-4 animate-spin" />
              ) : (
                <Restart aria-hidden className="size-4" />
              )}
              Scan again
            </Button>
          </>
        }
      />
      <PageBody className="max-w-6xl space-y-4">
        {demoMode ? (
          <p className="text-xs text-muted-foreground">Demo mode: these are sample containers and images.</p>
        ) : null}

        {scanError ? (
          <Card role="alert" className="px-4">
            <div className="flex items-start gap-3">
              <Warning aria-hidden className="mt-0.5 size-5 shrink-0 text-status-error" />
              <div className="min-w-0 space-y-1">
                <p className="text-sm font-medium text-foreground">The scan didn&apos;t finish</p>
                <p className="text-sm break-words text-muted-foreground">{scanError}</p>
              </div>
            </div>
            <div>
              <Button variant="outline" className={TOUCH} onClick={rescan} disabled={scanning}>
                {scanning ? (
                  <Loader aria-hidden className="size-4 animate-spin" />
                ) : (
                  <Restart aria-hidden className="size-4" />
                )}
                Try again
              </Button>
            </div>
          </Card>
        ) : !plan || !selection ? (
          <LoadingState />
        ) : plan.totalBytes === 0 ? (
          <>
            {lastResult ? <ResultPanel result={lastResult} onDismiss={() => setLastResult(null)} /> : null}
            <TidyState plan={plan} scanning={scanning} onRescan={rescan} disabled={busy} />
          </>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-3">
              <StatCard
                label="Reclaimable"
                hint={
                  <span aria-live="polite">
                    {scanning ? "Scanning…" : scannedLabel(plan.scannedAt, now)}
                  </span>
                }
              >
                <span data-testid="debloat-total" title={exactBytes(plan.totalBytes)}>
                  {formatBytes(plan.totalBytes)}
                </span>
              </StatCard>
              <StatCard
                label="Selected"
                hint={plural(selectedItems.length, "item", "items")}
              >
                <span title={exactBytes(selectedBytes)}>{formatBytes(selectedBytes)}</span>
              </StatCard>
              <StatCard
                label="Last cleanup"
                hint={
                  historyError
                    ? "History unavailable"
                    : history === null
                      ? null
                      : lastCleanup
                        ? `Reclaimed ${formatBytes(lastCleanup.bytesReclaimed)}`
                        : "Your first cleanup will show up here"
                }
              >
                {history === null && !historyError ? (
                  <Skeleton className="mt-1 h-6 w-32" />
                ) : lastCleanup ? (
                  <time dateTime={lastCleanup.at} className="block truncate text-base leading-8 font-medium">
                    {formatWhen(lastCleanup.at)}
                  </time>
                ) : (
                  <span className="text-muted-foreground">{historyError ? "Unknown" : "Never"}</span>
                )}
              </StatCard>
            </div>

            {lastResult ? <ResultPanel result={lastResult} onDismiss={() => setLastResult(null)} /> : null}

            <div className="space-y-3">
              {DEBLOAT_CATEGORIES.map((cat) => (
                <CategorySection
                  key={cat}
                  category={cat}
                  items={plan.categories[cat].items}
                  bytes={plan.categories[cat].bytes}
                  selected={selection[cat]}
                  open={open[cat]}
                  disabled={busy}
                  onOpenChange={(value) => setOpen((prev) => ({ ...prev, [cat]: value }))}
                  onToggleItem={(id, checked) => toggleItem(cat, id, checked)}
                  onToggleAll={(checked) => toggleCategory(cat, checked)}
                />
              ))}

              {/* Sticky action bar: just above the mobile dock (see --dock-* in globals.css), near the bottom on desktop. */}
              <div className="sticky bottom-[calc(var(--dock-height)+max(var(--dock-offset),env(safe-area-inset-bottom))+0.75rem)] z-20 pt-1 md:bottom-4">
                <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card/90 py-2.5 pr-2.5 pl-4 shadow-[0_12px_32px_-12px_rgb(0_0_0/0.8)] backdrop-blur-xl">
                  <p className="min-w-0 truncate text-sm text-muted-foreground" aria-live="polite">
                    {selectedItems.length === 0
                      ? "Nothing selected"
                      : `${plural(selectedItems.length, "item", "items")} selected`}
                  </p>
                  <Button
                    data-testid="debloat-cleanup-button"
                    className={cn(TOUCH, "px-4 tabular-nums active:scale-[0.97]")}
                    disabled={selectedItems.length === 0 || busy}
                    onClick={openConfirm}
                  >
                    {cleaning ? <Loader aria-hidden className="size-4 animate-spin" /> : null}
                    {cleanupLabel}
                  </Button>
                </div>
              </div>
            </div>
          </>
        )}

        <CleanupHistory
          entries={history}
          error={historyError}
          onRetry={reloadHistory}
          retrying={historyLoading}
        />
      </PageBody>

      {/* Modal while cleaning: Escape, Cancel and outside clicks are ignored, so in-app navigation is
          blocked until the request settles; useBeforeUnload covers closing/reloading the tab. */}
      <AlertDialog
        open={confirmOpen}
        onOpenChange={(value) => {
          if (!cleaningRef.current && !cleaning) setConfirmOpen(value);
        }}
      >
        <AlertDialogContent
          className="data-[size=default]:max-w-[calc(100%-2rem)] data-[size=default]:sm:max-w-md"
          onEscapeKeyDown={(event) => {
            if (cleaningRef.current) event.preventDefault();
          }}
          aria-busy={cleaning || undefined}
        >
          <AlertDialogHeader>
            <AlertDialogTitle className="tabular-nums">Clean up {confirm.bytes}?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently removes the selected items. Running containers and anything in use are never
              touched.
            </AlertDialogDescription>
          </AlertDialogHeader>

          <ul className="divide-y divide-border rounded-lg border border-border text-sm">
            {confirm.lines.map((line) => (
              <li key={line.category} className="flex items-center justify-between gap-3 px-3 py-2">
                <span className="min-w-0 truncate text-foreground tabular-nums">{line.label}</span>
                <span className="shrink-0 text-muted-foreground tabular-nums">{formatBytes(line.bytes)}</span>
              </li>
            ))}
          </ul>

          {cleaning ? (
            <p className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums" aria-live="polite">
              <Loader aria-hidden className="size-3.5 animate-spin" />
              {cleanProgress
                ? `Cleaning up ${cleanProgress.done}/${Math.max(cleanProgress.total, 1)} items…`
                : "Cleaning up…"}
            </p>
          ) : null}

          <GlassSlideToConfirm
            onConfirm={() => cleanUp("slider")}
            pendingLabel="Cleaning up"
            successLabel="Cleaned up"
            errorLabel="Slide to try again"
            fillClassName="bg-destructive text-white"
            threshold={0.9}
            size="md"
            disabled={cleaning && cleaningVia === "button"}
          >
            {`Slide to clean up ${confirm.bytes}`}
          </GlassSlideToConfirm>

          <AlertDialogFooter>
            <AlertDialogCancel className={TOUCH} disabled={cleaning}>
              Cancel
            </AlertDialogCancel>
            {/* Keyboard/assistive alternative to the slider (and the e2e hook). */}
            <Button
              variant="destructive"
              data-testid="debloat-confirm-button"
              className={TOUCH}
              disabled={cleaning}
              onClick={() => void cleanUp("button")}
            >
              {cleaning && cleaningVia === "button" ? (
                <Loader aria-hidden className="size-4 animate-spin" />
              ) : null}
              Clean up
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function ResultPanel({ result, onDismiss }: { result: CleanupResult; onDismiss: () => void }) {
  const failures = result.results.filter((r) => !r.ok);
  const removed = result.results.length - failures.length;
  return (
    <Card data-testid="debloat-result" aria-live="polite" size="sm" className="gap-0 py-0">
      <CardHeader className="flex items-start gap-3 py-3">
        {failures.length > 0 ? (
          <Warning aria-hidden className="mt-0.5 size-4 shrink-0 text-status-warning" />
        ) : (
          <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-status-running" />
        )}
        <div className="min-w-0 flex-1 space-y-0.5">
          <CardTitle className="text-sm">
            Cleaned up <span className="tabular-nums">{formatBytes(result.reclaimedBytes)}</span>
          </CardTitle>
          <CardDescription>
            {plural(removed, "item removed", "items removed")}
            {failures.length > 0 ? `, ${plural(failures.length, "item", "items")} failed` : ""}.
          </CardDescription>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="-my-1 size-11 shrink-0 md:size-8"
          onClick={onDismiss}
          aria-label="Dismiss result"
        >
          <Close aria-hidden className="size-4" />
        </Button>
      </CardHeader>
      {failures.length > 0 ? (
        <CardContent className="pb-3">
          <ul className="divide-y divide-border rounded-lg border border-border">
            {failures.map(({ item, error }) => (
              <li key={`${item.category}:${item.id}`} className="px-3 py-2">
                <p className="truncate font-mono text-[13px] text-foreground" title={item.label}>
                  {item.label}
                </p>
                <p className="text-xs break-words text-status-error">{error ?? "Unknown error"}</p>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-muted-foreground">{FAILED_ITEMS_HINT}</p>
        </CardContent>
      ) : null}
    </Card>
  );
}

/** Shown instead of the categories when the scan found nothing to reclaim. */
function TidyState({
  plan,
  scanning,
  disabled,
  onRescan,
}: {
  plan: DebloatPlan;
  scanning: boolean;
  disabled: boolean;
  onRescan: () => void;
}) {
  return (
    <Card data-testid="debloat-tidy" className="items-center px-6 py-10 text-center">
      <span className="flex size-10 items-center justify-center rounded-full border border-border text-status-running">
        <Check aria-hidden className="size-5" />
      </span>
      <div className="space-y-1">
        <p className="text-base font-medium text-foreground">Nothing to clean up</p>
        <p className="text-sm text-muted-foreground">
          Your Docker host is tidy. Nothing can be reclaimed right now.
        </p>
        <p className="text-xs text-muted-foreground tabular-nums">
          <span data-testid="debloat-total" title={exactBytes(plan.totalBytes)}>
            {formatBytes(plan.totalBytes)}
          </span>{" "}
          reclaimable
        </p>
      </div>
      <Button variant="outline" className={TOUCH} onClick={onRescan} disabled={disabled}>
        {scanning ? (
          <Loader aria-hidden className="size-4 animate-spin" />
        ) : (
          <Restart aria-hidden className="size-4" />
        )}
        Scan again
      </Button>
    </Card>
  );
}
