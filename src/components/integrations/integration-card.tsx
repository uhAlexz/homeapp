"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";
import { useContextMenuItems } from "@/components/context-menu";
import { Edit, External, Loader, More, Plus, Restart, Environment as KeyIcon, Trash } from "@/components/icons";
import { StatusDot } from "@/components/status-dot";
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
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { deleteIntegration, updateIntegration } from "./api";
import { ProviderLogo } from "./provider-logo";
import { PROVIDERS, accountDetails, accountName, timeAgo, type IntegrationKind, type IntegrationView } from "./providers";

export interface IntegrationCardProps {
  kind: IntegrationKind;
  connections: IntegrationView[];
  onConnect: (kind: IntegrationKind) => void;
  onReplaceToken: (integration: IntegrationView) => void;
  onChanged: (integration: IntegrationView) => void;
  onRemoved: (id: string) => void;
}

/** Dokploy-style provider card: logo, name, what it enables, connections and actions. */
export function IntegrationCard({ kind, connections, onConnect, onReplaceToken, onChanged, onRemoved }: IntegrationCardProps) {
  const meta = PROVIDERS[kind];
  const ref = useRef<HTMLDivElement>(null);
  const connected = connections.length > 0;
  const hasError = connections.some((c) => c.status === "error");

  useContextMenuItems(
    ref,
    () => [!connected && { label: `Connect ${meta.label}`, icon: Plus, onSelect: () => onConnect(kind) }],
    { label: meta.title },
  );

  return (
    <div
      ref={ref}
      data-testid={`integration-card-${kind}`}
      data-connected={connected ? "true" : "false"}
      className="relative flex flex-col rounded-xl bg-card text-card-foreground ring-1 ring-foreground/10"
    >
      {connected ? (
        <StatusDot
          status={hasError ? "degraded" : "running"}
          label={hasError ? "Needs attention" : "Connected"}
          className="absolute -top-1 -right-1 ring-4 ring-background"
        />
      ) : null}
      <div className="flex items-start gap-3 p-4">
        <ProviderLogo kind={kind} size="md" />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-sm font-medium">{meta.title}</h3>
          <p className="truncate text-xs text-muted-foreground">{meta.enables}</p>
        </div>
        {!connected ? (
          <Button
            type="button"
            size="sm"
            data-testid={`integration-connect-${kind}`}
            onClick={() => onConnect(kind)}
            className="h-9 shrink-0 px-3 active:scale-[0.97] md:h-8"
          >
            Connect
          </Button>
        ) : null}
      </div>

      {connected ? (
        <ul className="divide-y divide-border border-t border-border">
          {connections.map((c) => (
            <ConnectionRow
              key={c.id}
              integration={c}
              onReplaceToken={onReplaceToken}
              onChanged={onChanged}
              onRemoved={onRemoved}
            />
          ))}
        </ul>
      ) : (
        <p className="border-t border-border px-4 py-3 text-sm text-pretty text-muted-foreground">
          <span className="sr-only">Not connected. </span>
          {meta.blurb}
        </p>
      )}

      {connected ? (
        <div className="mt-auto border-t border-border px-2 py-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid={`integration-connect-${kind}`}
            onClick={() => onConnect(kind)}
            className="h-9 gap-1.5 text-muted-foreground md:h-8"
          >
            <Plus aria-hidden className="size-3.5" />
            {kind === "tailscale" ? "Add another tailnet" : "Add another account"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function ConnectionRow({
  integration,
  onReplaceToken,
  onChanged,
  onRemoved,
}: {
  integration: IntegrationView;
  onReplaceToken: (integration: IntegrationView) => void;
  onChanged: (integration: IntegrationView) => void;
  onRemoved: (id: string) => void;
}) {
  const meta = PROVIDERS[integration.kind];
  const [checking, setChecking] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const rowRef = useRef<HTMLLIElement>(null);

  const who = accountName(integration.kind, integration.account);
  const details = accountDetails(integration.kind, integration.account);
  const checked = timeAgo(integration.lastCheckedAt);
  const socket = integration.kind === "tailscale" && !integration.hasSecret;
  const canReplace = !socket;

  async function recheck() {
    if (checking) return;
    setChecking(true);
    const res = await updateIntegration(integration.id, { recheck: true });
    setChecking(false);
    if (!res.ok) {
      if (res.status !== 401) toast.error(`Couldn't check ${integration.name}`, { description: res.hint ?? res.error });
      return;
    }
    onChanged(res.integration);
    if (res.integration.status === "ok") toast.success(`${meta.label} connection works`);
    else
      toast.error(`${meta.label} check failed`, {
        description: `${res.integration.lastError ?? "The provider rejected the saved token."} ${canReplace ? "Replace the token to fix it." : ""}`.trim(),
        duration: 10_000,
      });
  }

  async function remove() {
    setRemoving(true);
    const res = await deleteIntegration(integration.id);
    setRemoving(false);
    if (!res.ok) {
      if (res.status !== 401) toast.error(`Couldn't disconnect ${integration.name}`, { description: res.hint ?? res.error });
      return;
    }
    setConfirmOpen(false);
    toast.success(`Disconnected ${integration.name}`);
    onRemoved(integration.id);
  }

  useContextMenuItems(
    rowRef,
    () => [
      { label: "Re-check", icon: Restart, disabled: checking, onSelect: () => void recheck() },
      canReplace && { label: "Replace token", icon: KeyIcon, onSelect: () => onReplaceToken(integration) },
      { label: "Rename", icon: Edit, onSelect: () => setRenameOpen(true) },
      { type: "separator" },
      { label: "Disconnect…", icon: Trash, variant: "destructive", onSelect: () => setConfirmOpen(true) },
    ],
    { label: integration.name, exclusive: true },
  );

  return (
    <li ref={rowRef} className="flex items-start gap-3 px-4 py-3" data-testid={`integration-row-${integration.id}`}>
      <div className="min-w-0 flex-1 space-y-1">
        <p className="truncate text-sm">
          {who ? (
            <>
              <span className="text-muted-foreground">Connected as </span>
              <span className="font-medium">{who}</span>
            </>
          ) : (
            <span className="font-medium">{integration.name}</span>
          )}
        </p>
        {integration.status === "error" ? (
          <p className="text-xs text-destructive">
            {integration.lastError ?? "The last check failed."}{" "}
            <span className="text-muted-foreground">
              {canReplace ? "Re-check, or replace the token if it was revoked." : "Re-check once Tailscale is running again."}
            </span>
          </p>
        ) : null}
        <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
          {integration.name !== `${meta.label} (${who})` && who ? <span className="truncate">{integration.name}</span> : null}
          {integration.baseUrl ? <span className="truncate font-mono">{integration.baseUrl.replace(/^https?:\/\//, "")}</span> : null}
          {integration.hint ? (
            <span className="font-mono" aria-label={`Token ending in ${integration.hint.replace(/^…/, "")}`}>
              {integration.hint}
            </span>
          ) : socket ? (
            <span>This server&apos;s Tailscale</span>
          ) : null}
          {details.map((d) => (
            <span key={d} className="truncate">
              {d}
            </span>
          ))}
          {checked ? (
            <span>
              Checked{" "}
              <time dateTime={integration.lastCheckedAt ?? undefined} suppressHydrationWarning>
                {checked}
              </time>
            </span>
          ) : null}
        </p>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="size-9 md:size-8"
          aria-label={`Re-check ${integration.name}`}
          disabled={checking}
          onClick={() => void recheck()}
        >
          {checking ? (
            <Loader aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
          ) : (
            <Restart aria-hidden className="size-4" />
          )}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9 gap-1.5 px-2.5 md:h-8"
              data-testid={`integration-manage-${integration.kind}`}
            >
              Manage
              <More aria-hidden className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuItem disabled={checking} onSelect={() => void recheck()}>
              <Restart aria-hidden />
              Re-check
            </DropdownMenuItem>
            {canReplace ? (
              <DropdownMenuItem onSelect={() => onReplaceToken(integration)}>
                <KeyIcon aria-hidden />
                Replace token
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem onSelect={() => setRenameOpen(true)}>
              <Edit aria-hidden />
              Rename
            </DropdownMenuItem>
            {integration.tokenPage ? (
              <DropdownMenuItem asChild>
                <a href={integration.tokenPage} target="_blank" rel="noopener noreferrer">
                  <External aria-hidden />
                  Open token page
                </a>
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => setConfirmOpen(true)}>
              <Trash aria-hidden />
              Disconnect
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <RenameDialog
        open={renameOpen}
        onOpenChange={setRenameOpen}
        integration={integration}
        onRenamed={(next) => {
          setRenameOpen(false);
          onChanged(next);
        }}
      />

      <AlertDialog open={confirmOpen} onOpenChange={(o) => (!removing ? setConfirmOpen(o) : undefined)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Disconnect {integration.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Home deletes the saved {socket ? "connection" : "token"}. {meta.dependents}
              {canReplace ? ` The token itself stays valid at ${meta.label}; revoke it there if you no longer need it.` : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removing}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={removing}
              data-testid="integration-disconnect-confirm"
              onClick={(e) => {
                // Keep the dialog open until the request finishes.
                e.preventDefault();
                void remove();
              }}
            >
              {removing ? "Disconnecting…" : "Disconnect"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}

function RenameDialog({
  open,
  onOpenChange,
  integration,
  onRenamed,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  integration: IntegrationView;
  onRenamed: (integration: IntegrationView) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        {open ? <RenameForm integration={integration} onRenamed={onRenamed} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function RenameForm({ integration, onRenamed }: { integration: IntegrationView; onRenamed: (i: IntegrationView) => void }) {
  const [name, setName] = useState(integration.name);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const trimmed = name.trim();

  async function submit() {
    if (!trimmed) {
      setError("Enter a name, e.g. GitHub (work).");
      return;
    }
    if (trimmed.length > 60) {
      setError("Use 60 characters or fewer.");
      return;
    }
    if (trimmed === integration.name) {
      onRenamed(integration);
      return;
    }
    setSaving(true);
    const res = await updateIntegration(integration.id, { name: trimmed });
    setSaving(false);
    if (!res.ok) {
      setError(res.hint ? `${res.error} ${res.hint}` : res.error);
      return;
    }
    toast.success(`Renamed to ${res.integration.name}`);
    onRenamed(res.integration);
  }

  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <DialogHeader>
        <DialogTitle>Rename connection</DialogTitle>
        <DialogDescription>Shown wherever you pick this connection, e.g. when deploying from Git.</DialogDescription>
      </DialogHeader>
      <div className="space-y-2">
        <Label htmlFor={`rename-${integration.id}`}>Name</Label>
        <Input
          id={`rename-${integration.id}`}
          value={name}
          maxLength={60}
          autoComplete="off"
          className="h-11 md:h-9"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `rename-${integration.id}-error` : undefined}
          onChange={(e) => {
            setName(e.target.value);
            if (error) setError(null);
          }}
        />
        {error ? (
          <p id={`rename-${integration.id}-error`} className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </div>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline" className="h-11 md:h-9">
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" disabled={saving} className={cn("h-11 active:scale-[0.97] md:h-9")}>
          {saving ? "Saving…" : "Save"}
        </Button>
      </DialogFooter>
    </form>
  );
}
