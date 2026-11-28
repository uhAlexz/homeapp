"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bell, Check, Clock, Download, Info, Layers, Network, Volume, type IconComponent } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { apiFetch } from "@/lib/api-client";
import type { NotificationEventView, NotificationKind } from "@/lib/notifications/service";
import { cn } from "@/lib/utils";
import { RelativeTime } from "@/components/project/shared";

/**
 * Topbar bell: polls /api/notifications/unread every 15s for the badge; the
 * popover shows the last 10 events and marks everything read on open.
 */

const POLL_MS = 15_000;
const FEED_LIMIT = 10;

const KIND_ICON: Record<NotificationKind, IconComponent> = {
  "deployment.success": Layers,
  "deployment.failed": Layers,
  "backup.success": Volume,
  "backup.failed": Volume,
  "schedule.failed": Clock,
  "domain.error": Network,
  "update.available": Download,
  info: Info,
};

const FAILURE_KINDS = new Set<NotificationKind>([
  "deployment.failed",
  "backup.failed",
  "schedule.failed",
  "domain.error",
]);

export function NotificationsBell() {
  const router = useRouter();
  const [unread, setUnread] = useState(0);
  const [events, setEvents] = useState<NotificationEventView[] | null>(null);
  const [open, setOpen] = useState(false);
  const inFlight = useRef(false);

  const refreshCount = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const out = await apiFetch<{ count: number }>("/api/notifications/unread", { redirectOn401: false });
      if (out.ok) setUnread(out.data.count);
    } finally {
      inFlight.current = false;
    }
  }, []);

  const refreshEvents = useCallback(async () => {
    const out = await apiFetch<{ events: NotificationEventView[] }>(`/api/notifications/events?limit=${FEED_LIMIT}`);
    if (out.ok) setEvents(out.data.events);
  }, []);

  useEffect(() => {
    void refreshCount();
    const t = setInterval(() => void refreshCount(), POLL_MS);
    return () => clearInterval(t);
  }, [refreshCount]);

  useEffect(() => {
    if (open) void Promise.resolve().then(refreshEvents);
  }, [open, refreshEvents]);

  async function markAllRead() {
    const out = await apiFetch<{ ok: true; count: number }>("/api/notifications/read", { json: { all: true } });
    if (!out.ok) return;
    setUnread(0);
    setEvents((prev) => prev?.map((e) => ({ ...e, read: true })) ?? prev);
  }

  async function openEvent(event: NotificationEventView) {
    setOpen(false);
    if (!event.read) {
      setUnread((n) => Math.max(0, n - 1));
      setEvents((prev) => prev?.map((e) => (e.id === event.id ? { ...e, read: true } : e)) ?? prev);
      void apiFetch("/api/notifications/read", { json: { ids: [event.id] } });
    }
    if (event.href) router.push(event.href);
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="icon"
          className="relative size-8 max-md:size-11"
          aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}
          aria-haspopup="dialog"
          data-testid="notifications-bell"
        >
          <Bell size={16} aria-hidden />
          {unread > 0 ? (
            <span
              aria-hidden
              className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-foreground px-1 text-[10px] font-semibold tabular-nums text-background"
            >
              {unread > 9 ? "9+" : unread}
            </span>
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0">
        <div className="flex items-center justify-between border-b border-border px-3 py-2">
          <p className="text-sm font-medium">Notifications</p>
          {unread > 0 ? (
            <button
              type="button"
              onClick={() => void markAllRead()}
              className="inline-flex items-center gap-1 rounded text-xs text-muted-foreground hover:text-foreground"
            >
              <Check size={12} aria-hidden />
              Mark all read
            </button>
          ) : null}
        </div>
        <div className="max-h-80 overflow-y-auto">
          {events === null ? (
            <p className="px-3 py-6 text-center text-xs text-muted-foreground">Loading…</p>
          ) : events.length === 0 ? (
            <p className="px-3 py-6 text-center text-xs text-muted-foreground">
              Nothing yet. Deploys, backups and update checks will land here.
            </p>
          ) : (
            <ul>
              {events.map((event) => {
                const Icon = KIND_ICON[event.kind] ?? Info;
                const failed = FAILURE_KINDS.has(event.kind);
                return (
                  <li key={event.id}>
                    <button
                      type="button"
                      onClick={() => void openEvent(event)}
                      className={cn(
                        "flex w-full items-start gap-2.5 border-b border-border/50 px-3 py-2.5 text-left last:border-0 hover:bg-accent/50",
                        event.href ? "cursor-pointer" : "cursor-default",
                      )}
                    >
                      <Icon
                        size={14}
                        aria-hidden
                        className={cn("mt-0.5 shrink-0", failed ? "text-[#ef4444]" : "text-muted-foreground")}
                      />
                      <span className="min-w-0 flex-1 space-y-0.5">
                        <span className="flex items-baseline justify-between gap-2">
                          <span className={cn("truncate text-xs", event.read ? "text-muted-foreground" : "font-medium text-foreground")}>
                            {event.title}
                          </span>
                          <RelativeTime value={event.createdAt} className="shrink-0 text-[10px] text-muted-foreground" />
                        </span>
                        {event.body ? <span className="block truncate text-[11px] text-muted-foreground">{event.body}</span> : null}
                      </span>
                      {!event.read ? <span aria-hidden className="mt-1.5 size-1.5 shrink-0 rounded-full bg-foreground" /> : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div className="border-t border-border px-3 py-2">
          <Link
            href="/settings/notifications"
            onClick={() => setOpen(false)}
            className="text-xs text-muted-foreground hover:text-foreground"
          >
            All notifications and channels
          </Link>
        </div>
      </PopoverContent>
    </Popover>
  );
}
