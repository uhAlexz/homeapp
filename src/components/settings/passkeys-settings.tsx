"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import {
  browserSupportsWebAuthn,
  startRegistration,
} from "@simplewebauthn/browser";
import type { PublicKeyCredentialCreationOptionsJSON } from "@simplewebauthn/browser";
import type { PasskeySummary } from "@/lib/auth/webauthn";
import { Edit, Loader, Passkey, Plus, Trash } from "@/components/icons";
import { FormError, Spinner } from "@/components/projects/parts";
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
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { SettingsSection } from "./settings-section";
import { TOUCH } from "./use-settings";

function formatWhen(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  try {
    return new Intl.DateTimeFormat(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    }).format(t);
  } catch {
    return iso;
  }
}

function describeBrowserError(err: unknown): string {
  const name = err instanceof Error ? err.name : "";
  if (name === "NotAllowedError") return "Passkey setup was cancelled.";
  if (name === "InvalidStateError") return "That passkey is already registered.";
  return "Couldn't add that passkey. Try again.";
}

const subscribeNoop = () => () => {};

/** "Passkeys" card on Settings → Account: list, rename, delete, register. */
export function PasskeysSettings() {
  // null until the client capability check runs (server snapshot).
  const supported = useSyncExternalStore<boolean | null>(
    subscribeNoop,
    browserSupportsWebAuthn,
    () => null,
  );
  const [passkeys, setPasskeys] = useState<PasskeySummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  // A passkey being named — the row just registered, or one being renamed.
  const [naming, setNaming] = useState<PasskeySummary | null>(null);
  const [nameValue, setNameValue] = useState("");
  const [savingName, setSavingName] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<PasskeySummary | null>(null);
  const [removing, setRemoving] = useState(false);

  useEffect(() => {
    void (async () => {
      const res = await apiFetch<{ passkeys: PasskeySummary[] }>("/api/auth/passkeys");
      if (res.ok) setPasskeys(res.data.passkeys);
      else if (res.status !== 401) setError(res.error || "Couldn't load passkeys. Refresh to try again.");
    })();
  }, []);

  async function addPasskey() {
    if (adding) return;
    setAdding(true);
    setError(null);
    const opts = await apiFetch<{ options: PublicKeyCredentialCreationOptionsJSON }>(
      "/api/auth/passkey/register/options",
      { method: "POST" },
    );
    if (!opts.ok) {
      setAdding(false);
      if (opts.status !== 401) setError(opts.error || "Couldn't start passkey setup. Try again.");
      return;
    }
    try {
      const response = await startRegistration({ optionsJSON: opts.data.options });
      const res = await apiFetch<{ ok: true; passkey: PasskeySummary }>(
        "/api/auth/passkey/register/verify",
        { method: "POST", json: { response } },
      );
      if (!res.ok) {
        if (res.status !== 401) setError(res.error || "Couldn't add that passkey. Try again.");
      } else {
        const created = res.data.passkey;
        setPasskeys((list) => [...(list ?? []), created]);
        // The server gave it a default name — offer to rename right away.
        setNaming(created);
        setNameValue(created.name);
        toast.success("Passkey added");
      }
    } catch (err) {
      setError(describeBrowserError(err));
    }
    setAdding(false);
  }

  async function saveName() {
    if (!naming || savingName) return;
    const name = nameValue.trim();
    if (!name) return;
    setSavingName(true);
    const res = await apiFetch<{ passkey: PasskeySummary }>("/api/auth/passkeys", {
      method: "PATCH",
      json: { id: naming.id, name },
    });
    setSavingName(false);
    if (!res.ok) {
      if (res.status !== 401) setError(res.error || "Couldn't save that name. Try again.");
      return;
    }
    setPasskeys((list) => (list ?? []).map((p) => (p.id === naming.id ? res.data.passkey : p)));
    setNaming(null);
    setNameValue("");
  }

  async function removePasskey() {
    const target = confirmRemove;
    if (!target || removing) return;
    setRemoving(true);
    const res = await apiFetch<{ ok: true }>("/api/auth/passkeys", {
      method: "DELETE",
      json: { id: target.id },
    });
    setRemoving(false);
    if (!res.ok) {
      if (res.status !== 401) setError(res.error || "Couldn't remove that passkey. Try again.");
      return;
    }
    setPasskeys((list) => (list ?? []).filter((p) => p.id !== target.id));
    if (naming?.id === target.id) setNaming(null);
    setConfirmRemove(null);
    toast.success("Passkey removed");
  }

  const hint =
    supported === false
      ? "This browser can't use passkeys. Try a recent Chrome, Edge, Safari or Firefox."
      : passkeys && passkeys.length > 0
        ? "Passkeys are phishing-resistant — you can't be tricked into typing them on a fake site."
        : "Use your device's screen unlock — fingerprint, face, PIN or a security key.";

  return (
    <SettingsSection
      title="Passkeys"
      description="Sign in with your fingerprint, face, PIN or security key instead of a password."
      hint={hint}
      action={
        <Button
          type="button"
          className={cn(TOUCH, "px-4 md:px-3")}
          disabled={supported !== true || adding}
          onClick={() => void addPasskey()}
          data-testid="passkey-add"
        >
          {adding ? (
            <Loader aria-hidden className="size-4 animate-spin" />
          ) : (
            <Plus aria-hidden className="size-4" />
          )}
          {adding ? "Follow the prompt…" : "Add passkey"}
        </Button>
      }
    >
      {error ? <FormError>{error}</FormError> : null}

      {naming ? (
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void saveName();
          }}
        >
          <div className="min-w-0 flex-1 space-y-2">
            <label htmlFor="passkey-name" className="text-sm font-medium">
              Name this passkey
            </label>
            <Input
              id="passkey-name"
              value={nameValue}
              onChange={(e) => setNameValue(e.target.value)}
              maxLength={60}
              autoFocus
              placeholder="e.g. MacBook Touch ID"
              className="h-10 md:h-9"
              data-testid="passkey-name-input"
            />
          </div>
          <Button
            type="submit"
            variant="outline"
            className={cn(TOUCH, "px-4 md:px-3")}
            disabled={savingName || !nameValue.trim()}
            data-testid="passkey-name-save"
          >
            {savingName ? <Spinner /> : null}
            Save name
          </Button>
          <Button
            type="button"
            variant="ghost"
            className={cn(TOUCH, "px-3")}
            disabled={savingName}
            onClick={() => setNaming(null)}
          >
            Skip
          </Button>
        </form>
      ) : null}

      {passkeys === null ? (
        <div className="space-y-2">
          <Skeleton className="h-14 w-full rounded-xl" />
        </div>
      ) : passkeys.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No passkeys yet. Add one to sign in faster on this and your other devices.
        </p>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border">
          {passkeys.map((p) => (
            <li
              key={p.id}
              className="flex items-center gap-3 px-3.5 py-3"
              data-testid={`passkey-row-${p.id}`}
            >
              <span className="flex size-9 shrink-0 items-center justify-center rounded-[22%] border border-border bg-muted">
                <Passkey aria-hidden size={18} className="text-foreground/80" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-foreground">{p.name}</span>
                <span className="block text-xs text-muted-foreground">
                  Added {formatWhen(p.createdAt)}
                  {p.lastUsedAt ? `, last used ${formatWhen(p.lastUsedAt)}` : ", never used"}
                </span>
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`Rename ${p.name}`}
                className="text-muted-foreground hover:text-foreground"
                onClick={() => {
                  setNaming(p);
                  setNameValue(p.name);
                  setError(null);
                }}
                data-testid={`passkey-rename-${p.id}`}
              >
                <Edit aria-hidden className="size-3.5" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`Remove ${p.name}`}
                className="text-muted-foreground hover:text-destructive"
                onClick={() => setConfirmRemove(p)}
                data-testid={`passkey-delete-${p.id}`}
              >
                <Trash aria-hidden className="size-3.5" />
              </Button>
            </li>
          ))}
        </ul>
      )}

      <AlertDialog
        open={confirmRemove !== null}
        onOpenChange={(open) => !open && !removing && setConfirmRemove(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {confirmRemove?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              You won&apos;t be able to sign in with this passkey anymore. You can always add it again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removing}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={removing}
              onClick={(e) => {
                e.preventDefault();
                void removePasskey();
              }}
              data-testid="passkey-delete-confirm"
            >
              {removing ? <Spinner /> : null}
              Remove passkey
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsSection>
  );
}
