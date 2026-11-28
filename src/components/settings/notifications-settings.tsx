"use client";

import { useMemo, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Bell, Check, Clock, Download, Info, Layers, Network, Plus, Trash, Volume, type IconComponent } from "@/components/icons";
import { RelativeTime, toastApiError } from "@/components/project/shared";
import { Spinner } from "@/components/projects/parts";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { apiFetch } from "@/lib/api-client";
import type {
  NotificationChannelView,
  NotificationEventView,
  NotificationKind,
} from "@/lib/notifications/service";
import { cn } from "@/lib/utils";
import { Field, SettingsSection } from "./settings-section";

/** /settings/notifications body: channels table + add dialog + the event feed. */

type ChannelKind = NotificationChannelView["kind"];

const KIND_LABEL: Record<ChannelKind, string> = {
  discord: "Discord",
  webhook: "Webhook",
  ntfy: "ntfy",
};

const KIND_HINT: Record<ChannelKind, string> = {
  discord: "A Discord channel webhook URL.",
  webhook: "Any HTTPS endpoint gets a JSON POST for each event.",
  ntfy: "Publish to an ntfy topic (ntfy.sh or self-hosted).",
};

const EVENT_ICON: Record<NotificationKind, IconComponent> = {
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

export function NotificationsSettings({
  initialChannels,
  initialEvents,
}: {
  initialChannels: NotificationChannelView[];
  initialEvents: NotificationEventView[];
}) {
  const [channels, setChannels] = useState(initialChannels);
  const [events, setEvents] = useState(initialEvents);
  const [addOpen, setAddOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null); // `toggle:<id>` | `test:<id>` | `delete:<id>` | "add"
  const [confirmDelete, setConfirmDelete] = useState<NotificationChannelView | null>(null);

  const unread = useMemo(() => events.filter((e) => !e.read).length, [events]);

  async function toggleChannel(channel: NotificationChannelView, enabled: boolean) {
    setBusy(`toggle:${channel.id}`);
    try {
      const out = await apiFetch<{ channel: NotificationChannelView }>(
        `/api/notifications/channels/${channel.id}`,
        { method: "PATCH", json: { enabled } },
      );
      if (!out.ok) return toastApiError(out, `Couldn't update ${channel.name}.`);
      setChannels((prev) => prev.map((c) => (c.id === channel.id ? out.data.channel : c)));
    } finally {
      setBusy(null);
    }
  }

  async function testChannel(channel: NotificationChannelView) {
    setBusy(`test:${channel.id}`);
    try {
      const out = await apiFetch<{ channel: NotificationChannelView }>(
        `/api/notifications/channels/${channel.id}/test`,
        { method: "POST" },
      );
      if (!out.ok) {
        toastApiError(out, `The test notification couldn't be delivered.`);
        // The failed send still lands on the channel's lastStatus.
        setChannels((prev) =>
          prev.map((c) => (c.id === channel.id ? { ...c, lastStatus: "error" as const, lastError: out.error } : c)),
        );
        return;
      }
      setChannels((prev) => prev.map((c) => (c.id === channel.id ? out.data.channel : c)));
      toast.success(`Sent a test notification to ${channel.name}`);
    } finally {
      setBusy(null);
    }
  }

  async function deleteChannel(channel: NotificationChannelView) {
    setBusy(`delete:${channel.id}`);
    try {
      const out = await apiFetch<{ ok: true }>(`/api/notifications/channels/${channel.id}`, { method: "DELETE" });
      if (!out.ok) return toastApiError(out, `Couldn't delete ${channel.name}.`);
      setChannels((prev) => prev.filter((c) => c.id !== channel.id));
      toast.success(`Removed ${channel.name}`);
    } finally {
      setBusy(null);
      setConfirmDelete(null);
    }
  }

  async function markAllRead() {
    const out = await apiFetch<{ ok: true; count: number }>("/api/notifications/read", { json: { all: true } });
    if (!out.ok) return toastApiError(out, "Couldn't mark notifications read.");
    setEvents((prev) => prev.map((e) => ({ ...e, read: true })));
  }

  async function markOne(event: NotificationEventView) {
    if (event.read) return;
    setEvents((prev) => prev.map((e) => (e.id === event.id ? { ...e, read: true } : e)));
    await apiFetch("/api/notifications/read", { json: { ids: [event.id] } });
  }

  return (
    <>
      <SettingsSection
        title="Channels"
        description="Where Home sends notifications — a Discord embed, a webhook JSON POST or an ntfy publish."
        hint={
          channels.length === 0
            ? "No channels yet. Events still land in the activity feed below."
            : `${channels.filter((c) => c.enabled).length} of ${channels.length} enabled`
        }
        action={
          <Button className="h-9 gap-1.5 max-md:h-11" onClick={() => setAddOpen(true)} data-testid="add-channel">
            <Plus size={16} aria-hidden />
            Add channel
          </Button>
        }
      >
        {channels.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Add a channel to get deploy, backup and update notifications where you actually look.
          </p>
        ) : (
          <ul className="divide-y divide-border" data-testid="channel-list">
            {channels.map((channel) => (
              <li key={channel.id} className="flex items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate text-sm font-medium">{channel.name}</p>
                    <Badge variant="outline" className="shrink-0 font-normal text-muted-foreground">
                      {KIND_LABEL[channel.kind]}
                    </Badge>
                    {!channel.enabled ? (
                      <Badge variant="outline" className="shrink-0 font-normal text-muted-foreground">
                        Off
                      </Badge>
                    ) : channel.lastStatus === "error" ? (
                      <span className="inline-flex items-center gap-1 text-xs text-[#ef4444]" title={channel.lastError ?? undefined}>
                        <span aria-hidden className="size-1.5 rounded-full bg-[#ef4444]" />
                        Failing
                      </span>
                    ) : channel.lastStatus === "ok" ? (
                      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                        <span aria-hidden className="size-1.5 rounded-full bg-[#22c55e]" />
                        Working
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground" title={channel.target}>
                    {channel.target || "No destination"}
                  </p>
                  {channel.lastStatus === "error" && channel.lastError ? (
                    <p className="mt-0.5 truncate text-xs text-[#ef4444]">{channel.lastError}</p>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Switch
                    checked={channel.enabled}
                    disabled={busy === `toggle:${channel.id}`}
                    onCheckedChange={(v) => void toggleChannel(channel, v)}
                    aria-label={`${channel.enabled ? "Disable" : "Enable"} ${channel.name}`}
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 px-3 max-md:h-11"
                    disabled={busy !== null}
                    onClick={() => void testChannel(channel)}
                  >
                    {busy === `test:${channel.id}` ? <Spinner /> : null}
                    Test
                  </Button>
                  <Button
                    variant="outline"
                    size="icon"
                    className="size-8 max-md:size-11"
                    aria-label={`Delete ${channel.name}`}
                    disabled={busy !== null}
                    onClick={() => setConfirmDelete(channel)}
                  >
                    <Trash size={14} aria-hidden />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </SettingsSection>

      <SettingsSection
        title="Activity"
        description="Deployments, backups, schedule runs, domain checks and update findings."
        hint={unread > 0 ? `${unread} unread` : "You're all caught up"}
        action={
          unread > 0 ? (
            <Button variant="outline" className="h-9 gap-1.5 max-md:h-11" onClick={() => void markAllRead()}>
              <Check size={14} aria-hidden />
              Mark all read
            </Button>
          ) : null
        }
      >
        {events.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nothing yet. Events show up when a deploy finishes, a backup runs or an update check finds a newer image.
          </p>
        ) : (
          <ul className="divide-y divide-border" data-testid="event-list">
            {events.map((event) => {
              const Icon = EVENT_ICON[event.kind] ?? Info;
              const failed = FAILURE_KINDS.has(event.kind);
              return (
                <li key={event.id}>
                  <button
                    type="button"
                    onClick={() => void markOne(event)}
                    className="flex w-full items-start gap-3 py-3 text-left"
                  >
                    <Icon
                      size={15}
                      aria-hidden
                      className={cn("mt-0.5 shrink-0", failed ? "text-[#ef4444]" : "text-muted-foreground")}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline justify-between gap-3">
                        <span className={cn("truncate text-sm", event.read ? "text-muted-foreground" : "font-medium")}>
                          {event.title}
                        </span>
                        <RelativeTime value={event.createdAt} className="shrink-0 text-xs text-muted-foreground" />
                      </span>
                      {event.body ? <span className="mt-0.5 block truncate text-xs text-muted-foreground">{event.body}</span> : null}
                      {event.target ? <span className="mt-0.5 block truncate font-mono text-[11px] text-muted-foreground/70">{event.target}</span> : null}
                    </span>
                    {!event.read ? <span aria-hidden className="mt-2 size-1.5 shrink-0 rounded-full bg-foreground" /> : null}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </SettingsSection>

      <AddChannelDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        busy={busy === "add"}
        onCreated={(channel) => setChannels((prev) => [...prev, channel])}
        setBusy={(v) => setBusy(v ? "add" : null)}
      />

      <AlertDialog open={confirmDelete !== null} onOpenChange={(o) => !o && setConfirmDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {confirmDelete?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Home stops sending notifications to this channel. The activity feed keeps its history.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy !== null}
              onClick={() => confirmDelete && void deleteChannel(confirmDelete)}
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function AddChannelDialog({
  open,
  onOpenChange,
  busy,
  onCreated,
  setBusy,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  busy: boolean;
  onCreated: (channel: NotificationChannelView) => void;
  setBusy: (busy: boolean) => void;
}) {
  const [kind, setKind] = useState<ChannelKind>("discord");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [topic, setTopic] = useState("");
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);

  function reset() {
    setKind("discord");
    setName("");
    setUrl("");
    setBaseUrl("");
    setTopic("");
    setToken("");
    setError(null);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const body =
        kind === "ntfy"
          ? { kind, name: name.trim(), baseUrl: baseUrl.trim(), topic: topic.trim(), ...(token.trim() ? { token: token.trim() } : {}) }
          : { kind, name: name.trim(), url: url.trim() };
      const out = await apiFetch<{ channel: NotificationChannelView }>("/api/notifications/channels", { json: body });
      if (!out.ok) {
        setError(out.hint ? `${out.error} ${out.hint}` : out.error);
        return;
      }
      onCreated(out.data.channel);
      toast.success(`Added ${out.data.channel.name}`);
      onOpenChange(false);
      reset();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o);
        if (!o) reset();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add a channel</DialogTitle>
          <DialogDescription>{KIND_HINT[kind]}</DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={(e) => void submit(e)} className="space-y-4">
          <Field label="Type" htmlFor="channel-kind">
            <Select value={kind} onValueChange={(v) => setKind(v as ChannelKind)}>
              <SelectTrigger id="channel-kind" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="discord">Discord</SelectItem>
                <SelectItem value="webhook">Webhook</SelectItem>
                <SelectItem value="ntfy">ntfy</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field label="Name" htmlFor="channel-name" hint="e.g. #alerts, Home alerts">
            <Input
              id="channel-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={60}
              required
              autoComplete="off"
            />
          </Field>
          {kind === "ntfy" ? (
            <>
              <Field label="Server URL" htmlFor="channel-base-url" hint="https://ntfy.sh or your own server.">
                <Input
                  id="channel-base-url"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="https://ntfy.sh"
                  inputMode="url"
                  autoComplete="off"
                  required
                />
              </Field>
              <Field label="Topic" htmlFor="channel-topic" hint="Publish notifications under this topic name.">
                <Input
                  id="channel-topic"
                  value={topic}
                  onChange={(e) => setTopic(e.target.value)}
                  placeholder="home-alerts"
                  autoComplete="off"
                  required
                />
              </Field>
              <Field label="Access token" htmlFor="channel-token" hint="Optional — for protected topics. Stored encrypted.">
                <Input
                  id="channel-token"
                  type="password"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  autoComplete="off"
                />
              </Field>
            </>
          ) : (
            <Field
              label="Webhook URL"
              htmlFor="channel-url"
              hint={kind === "discord" ? "Discord channel → Edit channel → Integrations → Webhooks." : "Home POSTs {kind, title, body, target, at} as JSON."}
            >
              <Input
                id="channel-url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://…"
                inputMode="url"
                autoComplete="off"
                required
              />
            </Field>
          )}
          {error ? (
            <p role="alert" className="text-sm text-[#ef4444]">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="submit" disabled={busy} className="gap-1.5">
              {busy ? <Spinner /> : <Bell size={14} aria-hidden />}
              Add channel
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
