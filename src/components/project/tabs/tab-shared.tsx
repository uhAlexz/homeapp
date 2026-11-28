"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Warning } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch, type ApiResult } from "@/lib/api-client";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * Small building blocks shared by the Environment, Storage, Schedules,
 * Advanced, Domains and Backups tabs of the project page.
 */

export interface ApiErrorInfo {
  message: string;
  hint?: string;
  code?: string;
  status: number;
}

export function errorInfo(out: Extract<ApiResult<unknown>, { ok: false }>): ApiErrorInfo {
  return { message: out.error, hint: out.hint, code: out.code, status: out.status };
}

/** Error toast with the server hint as the description. Skips 401 (apiFetch already redirects). */
export function toastApiError(out: Extract<ApiResult<unknown>, { ok: false }>, prefix?: string): void {
  if (out.status === 401) return;
  toast.error(prefix ? `${prefix} ${out.error}` : out.error, out.hint ? { description: out.hint } : undefined);
}

/**
 * GET a JSON endpoint. `url = null` skips the request. Keeps the last data on
 * refetch errors so a flaky poll doesn't blank the tab.
 */
export function useApiGet<T>(url: string | null): {
  data: T | null;
  error: ApiErrorInfo | null;
  loading: boolean;
  reload: () => Promise<void>;
} {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiErrorInfo | null>(null);
  const [loading, setLoading] = useState(url !== null);
  const seq = useRef(0);
  const lastUrl = useRef<string | null>(null);

  const reload = useCallback(async () => {
    if (url === null) return;
    const mine = ++seq.current;
    if (lastUrl.current !== url) {
      // A different resource: don't show the previous one's data while loading.
      lastUrl.current = url;
      setData(null);
      setError(null);
    }
    setLoading(true);
    const out = await apiFetch<T>(url);
    if (mine !== seq.current) return;
    setLoading(false);
    if (out.ok) {
      setData(out.data);
      setError(null);
    } else {
      setError(errorInfo(out));
    }
  }, [url]);

  useEffect(() => {
    void Promise.resolve().then(reload);
  }, [reload]);

  return { data, error, loading, reload };
}

/** Error panel: what happened, the hint (why / what next), and a retry. */
export function ErrorPanel({
  title,
  error,
  onRetry,
  className,
  testId,
}: {
  title?: string;
  error: ApiErrorInfo;
  onRetry?: () => void;
  className?: string;
  testId?: string;
}) {
  return (
    <div
      role="alert"
      data-testid={testId}
      className={cn("flex flex-col gap-3 rounded-xl border border-destructive/40 bg-destructive/10 p-4 sm:flex-row sm:items-start", className)}
    >
      <Warning size={18} aria-hidden className="mt-0.5 shrink-0 text-destructive" />
      <div className="min-w-0 flex-1 space-y-1">
        {title ? <p className="text-sm font-medium text-foreground">{title}</p> : null}
        <p className="text-sm break-words text-destructive">{error.message}</p>
        {error.hint ? <p className="text-sm text-muted-foreground">{error.hint}</p> : null}
      </div>
      {onRetry ? (
        <Button variant="outline" size="sm" className="shrink-0 max-md:h-11" onClick={onRetry}>
          Try again
        </Button>
      ) : null}
    </div>
  );
}

export function ComingSoonBadge({ className }: { className?: string }) {
  return (
    <Badge variant="outline" className={cn("font-normal text-muted-foreground", className)}>
      Coming soon
    </Badge>
  );
}

/** Loading placeholder shaped like a stack of cards. */
export function TabSkeleton({ cards = 2, label = "Loading" }: { cards?: number; label?: string }) {
  return (
    <div className="space-y-4" aria-busy="true">
      <span className="sr-only">{label}</span>
      {Array.from({ length: cards }, (_, i) => (
        <Card key={i} size="sm">
          <CardHeader>
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-3 w-64" />
          </CardHeader>
          <CardContent className="space-y-2">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-2/3" />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

export interface StackOption {
  id: string;
  name: string;
}

/** Stack picker; renders nothing when the project has a single stack. */
export function StackSelect({
  stacks,
  value,
  onChange,
  testId,
  label = "Stack",
  className,
}: {
  stacks: StackOption[];
  value: string | null;
  onChange: (id: string) => void;
  testId?: string;
  label?: string;
  className?: string;
}) {
  if (stacks.length <= 1) return null;
  return (
    <Select value={value ?? undefined} onValueChange={onChange}>
      <SelectTrigger aria-label={label} data-testid={testId} className={cn("min-w-44 max-md:h-11", className)}>
        <SelectValue placeholder="Choose a stack" />
      </SelectTrigger>
      <SelectContent position="popper">
        {stacks.map((s) => (
          <SelectItem key={s.id} value={s.id} className="pointer-coarse:min-h-11">
            {s.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Tab body: vertical rhythm for cards. */
export function TabBody({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("space-y-4", className)}>{children}</div>;
}

const RELATIVE = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
const STEPS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["second", 60],
  ["minute", 60],
  ["hour", 24],
  ["day", 7],
  ["week", 4.35],
  ["month", 12],
  ["year", Infinity],
];

/** "in 5 minutes", "2 hours ago". */
export function formatRelative(iso: string | Date, now: number = Date.now()): string {
  const t = typeof iso === "string" ? new Date(iso).getTime() : iso.getTime();
  let value = (t - now) / 1000;
  for (const [unit, size] of STEPS) {
    if (Math.abs(value) < size) return RELATIVE.format(Math.round(value), unit);
    value /= size;
  }
  return RELATIVE.format(Math.round(value), "year");
}

/** "Tue, Mar 10, 4:00 AM" in the given zone (default: browser). */
export function formatAbsolute(iso: string | Date, timeZone?: string | null): string {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  try {
    return new Intl.DateTimeFormat(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      ...(timeZone ? { timeZone, timeZoneName: "short" } : {}),
    }).format(d);
  } catch {
    return d.toLocaleString();
  }
}

/** Volume size with Docker's "-1 = unknown" convention. */
export function sizeLabel(bytes: number): string {
  return bytes >= 0 ? formatBytes(bytes) : "Unknown size";
}

/** "1.2 s", "3 min 4 s". */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(s < 10 ? 1 : 0)} s`;
  const m = Math.floor(s / 60);
  const rest = Math.round(s % 60);
  return rest ? `${m} min ${rest} s` : `${m} min`;
}

/** Re-render every `ms` so relative times stay current. */
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(t);
  }, [ms]);
  return now;
}
