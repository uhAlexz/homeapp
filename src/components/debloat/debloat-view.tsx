"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { CircleAlert, Loader2, RefreshCw, X } from "lucide-react";
import type { CleanupResponse, CleanupHistoryEntry, HistoryResponse } from "@/app/api/debloat/service";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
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
import { CATEGORY_META, countLabel, exactBytes, plural, scannedLabel } from "./copy";

type Selection = Record<DebloatCategory, ReadonlySet<string>>;
type Outcome<T> = { ok: true; data: T } | { ok: false; status: number; error: string };

async function request<T>(url: string, init?: RequestInit): Promise<Outcome<T>> {
  try {
    const res = await fetch(url, { cache: "no-store", ...init });
    const data: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const error =
        data && typeof data === "object" && "error" in data && typeof data.error === "string"
          ? data.error
          : `Request failed (${res.status}).`;
      return { ok: false, status: res.status, error };
    }
    return { ok: true, data: data as T };
  } catch {
    return { ok: false, status: 0, error: "Couldn't reach Home. Check your connection and try again." };
  }
}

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

const STEPS = ["Scan", "Review", "Clean up"] as const;

function Steps({ current }: { current: 1 | 2 | 3 }) {
  return (
    <ol aria-label="Steps" className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
      {STEPS.map((label, i) => {
        const n = i + 1;
        const active = n === current;
        return (
          <li
            key={label}
            aria-current={active ? "step" : undefined}
            className={cn("flex items-center gap-2", active ? "text-foreground" : "text-muted-foreground")}
          >
            <span
              className={cn(
                "flex size-6 items-center justify-center rounded-full border text-xs tabular-nums",
                active ? "border-primary text-primary" : n < current ? "border-border" : "border-border/60",
              )}
            >
              {n}
            </span>
            {label}
          </li>
        );
      })}
    </ol>
  );
}

function LoadingState() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Scanning">
      <div className="rounded-xl border border-border bg-card p-5 sm:p-6">
        <Skeleton className="h-14 w-48" />
        <Skeleton className="mt-3 h-4 w-32" />
      </div>
      {DEBLOAT_CATEGORIES.map((cat) => (
        <Skeleton key={cat} className="h-14 rounded-xl" />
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
  const [confirm, setConfirm] = useState<{ label: string; counts: string[] }>({ label: "", counts: [] });
  const [cleaning, setCleaning] = useState(false);
  const [lastResult, setLastResult] = useState<CleanupResult | null>(null);
  const [history, setHistory] = useState<CleanupHistoryEntry[] | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  // Set whenever a plan arrives (before any "Scanned …" label renders) and every 30s.
  const [now, setNow] = useState(0);

  const applyPlan = useCallback((next: DebloatPlan) => {
    setPlan(next);
    setSelection(defaultSelection(next));
    setNow(Date.now());
  }, []);

  const finishScan = useCallback(
    (outcome: Outcome<DebloatPlan>) => {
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
    if (outcome.ok) {
      setHistory(outcome.data.entries);
      setHistoryError(null);
    } else {
      setHistoryError(outcome.error);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void request<DebloatPlan>("/api/debloat/scan").then((o) => active && finishScan(o));
    void request<HistoryResponse>("/api/debloat/history").then((o) => active && finishHistory(o));
    return () => {
      active = false;
    };
  }, [finishScan, finishHistory]);

  // Keeps "Scanned just now" honest without re-scanning.
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, []);

  const rescan = useCallback(() => {
    setScanning(true);
    setScanError(null);
    void request<DebloatPlan>("/api/debloat/scan").then(finishScan);
  }, [finishScan]);

  const selectedItems = useMemo<DebloatItem[]>(() => {
    if (!plan || !selection) return [];
    return DEBLOAT_CATEGORIES.flatMap((cat) =>
      plan.categories[cat].items.filter((i) => selection[cat].has(i.id)),
    );
  }, [plan, selection]);
  const selectedBytes = sumBytes(selectedItems);

  function openConfirm() {
    const counts = new Map<DebloatCategory, number>();
    for (const item of selectedItems) counts.set(item.category, (counts.get(item.category) ?? 0) + 1);
    // Snapshot so the dialog doesn't change while it closes over a refreshed plan.
    setConfirm({
      label: `Clean up ${formatBytes(selectedBytes)}`,
      counts: DEBLOAT_CATEGORIES.flatMap((cat) => {
        const n = counts.get(cat);
        return n ? [countLabel(cat, n)] : [];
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

  async function cleanUp() {
    if (selectedItems.length === 0) return;
    const body: DebloatSelection = {};
    for (const item of selectedItems) (body[item.category] ??= []).push(item.id);

    setCleaning(true);
    const outcome = await request<CleanupResponse>("/api/debloat/cleanup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: true, selection: body }),
    });
    setCleaning(false);
    setConfirmOpen(false);

    if (!outcome.ok) {
      toast.error(outcome.error);
      if (outcome.status === 409) rescan();
      return;
    }

    const { result, plan: fresh } = outcome.data;
    setLastResult(result);
    applyPlan(fresh);
    const removed = result.results.length - result.failed;
    if (result.failed === 0) {
      toast.success(`Cleaned up ${formatBytes(result.reclaimedBytes)}`);
    } else if (removed === 0) {
      toast.error(`Nothing was cleaned up. ${plural(result.failed, "item", "items")} failed.`);
    } else {
      toast.warning(
        `Cleaned up ${formatBytes(result.reclaimedBytes)}, ${plural(result.failed, "item", "items")} failed`,
      );
    }
    void request<HistoryResponse>("/api/debloat/history").then(finishHistory);
  }

  const busy = scanning || cleaning;
  const step: 1 | 2 | 3 = cleaning || lastResult ? 3 : plan ? 2 : 1;
  const cleanupLabel = `Clean up ${formatBytes(selectedBytes)}`;

  return (
    <div className="space-y-6">
      <Steps current={step} />

      {demoMode ? (
        <p className="text-sm text-muted-foreground">Demo mode: these are sample containers and images.</p>
      ) : null}

      {scanError ? (
        <section
          role="alert"
          className="flex flex-col items-start gap-3 rounded-xl border border-status-error/40 bg-card p-5"
        >
          <div className="flex items-start gap-3">
            <CircleAlert className="mt-0.5 size-5 shrink-0 text-status-error" aria-hidden />
            <div>
              <p className="text-sm font-medium text-foreground">The scan didn&apos;t finish</p>
              <p className="mt-1 text-sm text-muted-foreground">{scanError}</p>
            </div>
          </div>
          <Button variant="outline" className="h-11 md:h-9" onClick={rescan} disabled={scanning}>
            {scanning ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />}
            Try again
          </Button>
        </section>
      ) : !plan || !selection ? (
        <LoadingState />
      ) : (
        <>
          <section className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5 sm:flex-row sm:items-end sm:justify-between sm:p-6">
            <div>
              <p
                data-testid="debloat-total"
                title={exactBytes(plan.totalBytes)}
                className="font-display text-5xl leading-none font-semibold tracking-tight text-foreground tabular-nums sm:text-6xl"
              >
                {formatBytes(plan.totalBytes)}
              </p>
              <p className="mt-2 text-sm text-muted-foreground">can be reclaimed</p>
              {plan.totalBytes === 0 ? (
                <p className="mt-1 text-sm text-muted-foreground">
                  Nothing to clean up right now. Check back after your next update.
                </p>
              ) : null}
            </div>
            <div className="flex items-center gap-3">
              <span className="text-sm text-muted-foreground" aria-live="polite">
                {scanning ? "Scanning…" : scannedLabel(plan.scannedAt, now)}
              </span>
              <Button variant="outline" className="h-11 md:h-9" onClick={rescan} disabled={busy}>
                {scanning ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />}
                Scan again
              </Button>
            </div>
          </section>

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

            {/* Sticky above the mobile bottom nav (min-h-14 + safe area); inline on desktop. */}
            <div className="sticky bottom-[calc(3.5rem+env(safe-area-inset-bottom)+0.5rem)] z-30 md:static">
              <div className="glass flex items-center justify-between gap-3 rounded-xl p-3 md:border-border md:bg-card md:backdrop-blur-none">
                <p className="min-w-0 text-sm text-muted-foreground">
                  {selectedItems.length === 0
                    ? "Nothing selected"
                    : `${plural(selectedItems.length, "item", "items")} selected`}
                </p>
                <Button
                  data-testid="debloat-cleanup-button"
                  className="h-11 px-4 tabular-nums active:scale-[0.97] md:h-9"
                  disabled={selectedItems.length === 0 || busy}
                  onClick={openConfirm}
                >
                  {cleaning ? <Loader2 className="animate-spin" aria-hidden /> : null}
                  {cleanupLabel}
                </Button>
              </div>
            </div>
          </div>
        </>
      )}

      <CleanupHistory entries={history} error={historyError} />

      <AlertDialog open={confirmOpen} onOpenChange={(value) => !cleaning && setConfirmOpen(value)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="tabular-nums">{confirm.label}?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3">
                <ul className="space-y-1 text-foreground">
                  {confirm.counts.map((line) => (
                    <li key={line} className="tabular-nums">
                      {line}
                    </li>
                  ))}
                </ul>
                <p>
                  This permanently removes the selected items. Running containers and anything in use are
                  never touched.
                </p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="h-11 md:h-8" disabled={cleaning}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              data-testid="debloat-confirm-button"
              className="h-11 md:h-8"
              disabled={cleaning}
              onClick={(e) => {
                // Keep the dialog open until the request finishes.
                e.preventDefault();
                void cleanUp();
              }}
            >
              {cleaning ? <Loader2 className="animate-spin" aria-hidden /> : null}
              Clean up
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function ResultPanel({ result, onDismiss }: { result: CleanupResult; onDismiss: () => void }) {
  const failures = result.results.filter((r) => !r.ok);
  const removed = result.results.length - failures.length;
  return (
    <section
      data-testid="debloat-result"
      aria-live="polite"
      className={cn(
        "rounded-xl border bg-card p-4 sm:p-5",
        failures.length > 0 ? "border-status-error/40" : "border-status-running/40",
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-foreground">
            Cleaned up <span className="tabular-nums">{formatBytes(result.reclaimedBytes)}</span>
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            {plural(removed, "item removed", "items removed")}
            {failures.length > 0 ? `, ${plural(failures.length, "item", "items")} failed` : ""}.
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="size-11 md:size-8"
          onClick={onDismiss}
          aria-label="Dismiss result"
        >
          <X aria-hidden />
        </Button>
      </div>
      {failures.length > 0 ? (
        <ul className="mt-3 divide-y divide-border rounded-lg border border-border">
          {failures.map(({ item, error }) => (
            <li key={`${item.category}:${item.id}`} className="px-3 py-2">
              <p className="truncate text-sm text-foreground" title={item.label}>
                {item.label}
              </p>
              <p className="text-xs break-words text-status-error">{error ?? "Unknown error"}</p>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
