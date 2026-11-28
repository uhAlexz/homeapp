"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Trash, Warning } from "@/components/icons";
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
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiFetch } from "@/lib/api-client";
import { useMinecraftServer } from "../server-context";

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]*[A-Za-z0-9]$/;

/**
 * Settings tab: rename the server (its stack name) and the danger zone —
 * delete stops the containers and removes the stack + its files for good.
 */
export function MinecraftSettingsTab() {
  const { server, refresh } = useMinecraftServer();
  const router = useRouter();
  const [name, setName] = useState(server.name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ message: string; hint?: string } | null>(null);

  const [confirmName, setConfirmName] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<{ message: string; hint?: string } | null>(null);

  const nameValid = NAME_RE.test(name.trim()) && name.trim().length >= 3 && name.trim().length <= 32;
  const nameChanged = name.trim() !== server.name;

  async function save() {
    if (!nameValid || !nameChanged || saving) return;
    setSaving(true);
    setError(null);
    const out = await apiFetch(`/api/minecraft/servers/${server.id}`, {
      method: "PATCH",
      json: { name: name.trim() },
    });
    setSaving(false);
    if (!out.ok) {
      if (out.status === 401) return;
      setError({ message: out.error, hint: out.hint });
      return;
    }
    toast.success(`Renamed to ${name.trim()}`);
    void refresh();
  }

  async function remove() {
    if (confirmName.trim() !== server.name || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    const out = await apiFetch(`/api/minecraft/servers/${server.id}`, {
      method: "DELETE",
      json: { down: true, removeVolumes: true },
    });
    setDeleting(false);
    if (!out.ok) {
      if (out.status === 401) return;
      setDeleteError({ message: out.error, hint: out.hint });
      return;
    }
    toast.success(`Deleted ${server.name}`);
    router.push("/modules/minecraft");
    router.refresh();
  }

  return (
    <div className="space-y-4">
      <Card size="sm" data-testid="mc-settings">
        <CardHeader className="border-b">
          <CardTitle>Server name</CardTitle>
          <CardDescription>Shown on the card, in the header and on the projects page.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 pt-4">
          {error ? (
            <FormError>
              {error.message}
              {error.hint ? <span className="block text-destructive/80">{error.hint}</span> : null}
            </FormError>
          ) : null}
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-56 flex-1 space-y-1.5">
              <Label htmlFor="mc-rename">Name</Label>
              <Input
                id="mc-rename"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                className="h-9 max-md:h-11"
                data-testid="mc-rename"
                aria-invalid={!nameValid && nameChanged ? true : undefined}
              />
              {name.trim() && !nameValid ? (
                <p className="text-xs text-destructive">
                  3–32 letters, numbers, spaces, dashes or underscores — starting and ending with a letter or number.
                </p>
              ) : null}
            </div>
            <Button className="h-9 max-md:h-11" disabled={!nameValid || !nameChanged || saving} onClick={() => void save()} data-testid="mc-rename-save">
              {saving ? <Spinner /> : null}
              Save
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Renaming keeps the world, mods and settings — the compose project keeps its original name.
          </p>
        </CardContent>
      </Card>

      <Card size="sm" className="ring-destructive/30" data-testid="mc-danger-zone">
        <CardHeader className="border-b">
          <CardTitle>Danger zone</CardTitle>
          <CardDescription>These actions can&apos;t be undone.</CardDescription>
        </CardHeader>
        <CardContent className="pt-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 space-y-0.5">
              <p className="text-sm font-medium">Delete {server.name}</p>
              <p className="text-sm text-muted-foreground">
                Stops the containers, removes the stack and deletes its files — the world, config, mods and plugins — from
                Home&apos;s data folder.
              </p>
            </div>
            <Button variant="destructive" className="shrink-0 max-md:h-11" onClick={() => { setConfirmName(""); setDeleteError(null); setDeleteOpen(true); }} data-testid="mc-delete-server">
              <Trash size={14} aria-hidden />
              Delete server
            </Button>
          </div>
        </CardContent>
      </Card>

      <AlertDialog open={deleteOpen} onOpenChange={(open) => !open && !deleting && setDeleteOpen(false)}>
        <AlertDialogContent data-testid="mc-delete-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {server.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              The server is stopped and its stack files — including the world — are deleted for good. Backups in Home&apos;s
              backup folder are kept.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <p className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-muted-foreground">
            <Warning size={14} aria-hidden className="mt-0.5 shrink-0 text-destructive" />
            This can&apos;t be undone — make a backup first if you might need the world later.
          </p>
          <div className="grid gap-1.5">
            <Label htmlFor="mc-delete-confirm">
              Type <span className="font-semibold text-foreground">{server.name}</span> to confirm
            </Label>
            <Input
              id="mc-delete-confirm"
              value={confirmName}
              onChange={(e) => setConfirmName(e.target.value)}
              placeholder={server.name}
              autoComplete="off"
              spellCheck={false}
              className="max-md:h-11"
              data-testid="mc-delete-confirm-input"
            />
          </div>
          {deleteError ? (
            <p className="text-sm text-destructive" role="alert">
              {deleteError.message}
              {deleteError.hint ? <span className="mt-0.5 block text-muted-foreground">{deleteError.hint}</span> : null}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={confirmName.trim() !== server.name || deleting}
              onClick={(e) => {
                e.preventDefault();
                void remove();
              }}
              data-testid="mc-delete-confirm"
            >
              {deleting ? <Spinner /> : null}
              Delete server
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
