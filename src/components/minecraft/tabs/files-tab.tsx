"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  ChevronRight,
  Close,
  Folder,
  Logs,
  Plus,
  Restart,
  Trash,
  Upload,
  Warning,
} from "@/components/icons";
import { EmptyState, FormError, Spinner } from "@/components/projects/parts";
import { testIdFor } from "@/components/projects/testid";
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
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch } from "@/lib/api-client";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useMinecraftServer } from "../server-context";

/**
 * Files tab: a small file manager over the Files API contract
 * (`GET /api/files/list|read`, `PUT /api/files/write`, `POST mkdir`,
 * `DELETE`, `POST upload`). The browser root is the server's data dir —
 * `data/` on managed stacks, the compose volume (mounted at `volumes/<seg>`)
 * on adopted ones — so the world, config, mods and plugins are reachable;
 * compose.yaml and .env stay out of reach. When the API can't resolve the
 * server dir, a helpful empty state is shown instead.
 */

interface FileEntry {
  name: string;
  type: "file" | "dir";
  bytes: number;
  mtime?: string;
}

const MAX_EDIT_BYTES = 256 * 1024;
const CONTROL = "h-8 gap-1.5 max-md:h-11";

/**
 * stack-relative API path for a server-dir-relative path — "data" on managed
 * stacks, "volumes/<seg>" on adopted ones (server.filesRoot comes from the
 * server's compose volume mounts).
 */
function apiPathOf(rel: string, root: string): string {
  return rel ? `${root}/${rel}` : root;
}

export function MinecraftFilesTab() {
  const { server } = useMinecraftServer();
  const root = server.filesRoot ?? "data";
  const [path, setPath] = useState(""); // relative inside data/
  const [entries, setEntries] = useState<FileEntry[] | null>(null);
  const [error, setError] = useState<{ message: string; hint?: string; status: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);

  // Editor state: open file + draft.
  const [openFile, setOpenFile] = useState<{ rel: string; content: string; truncated: boolean } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState<{ message: string; hint?: string } | null>(null);
  const [opening, setOpening] = useState<string | null>(null);

  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [mkdirName, setMkdirName] = useState("");
  const [mkdirBusy, setMkdirBusy] = useState(false);
  const [mkdirError, setMkdirError] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<FileEntry | null>(null);
  const [deleting, setDeleting] = useState(false);
  const uploadRef = useRef<HTMLInputElement>(null);
  const seqRef = useRef(0);

  const list = useCallback(
    async (rel: string) => {
      const seq = ++seqRef.current;
      setLoading(true);
      const out = await apiFetch<{ entries: FileEntry[] }>(
        `/api/files/list?stack=${encodeURIComponent(server.id)}&path=${encodeURIComponent(apiPathOf(rel, root))}`,
      );
      if (seq !== seqRef.current) return;
      setLoading(false);
      if (out.ok) {
        const sorted = [...out.data.entries].sort((a, b) =>
          a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1,
        );
        setEntries(sorted);
        setError(null);
        setUnavailable(false);
        return;
      }
      if (out.status === 404) {
        // The Files API itself answers 404 with code "not_found" when the folder
        // doesn't exist yet — that's an empty dir, not a missing API. A bare 404
        // (non-JSON body) means this build doesn't have the API at all.
        if (out.code === "not_found") {
          setEntries([]);
          setError(null);
          return;
        }
        setUnavailable(true);
        setEntries(null);
        return;
      }
      if (out.status === 401) return;
      setError({ message: out.error, hint: out.hint, status: out.status });
    },
    [server.id, root],
  );

  useEffect(() => {
    void Promise.resolve().then(() => list(path));
  }, [list, path]);

  function navigate(dir: string) {
    setOpenFile(null);
    setDirty(false);
    setPath(path ? `${path}/${dir}` : dir);
  }

  function goTo(rel: string) {
    setOpenFile(null);
    setDirty(false);
    setPath(rel);
  }

  async function openTextFile(entry: FileEntry) {
    const rel = path ? `${path}/${entry.name}` : entry.name;
    if (entry.bytes > MAX_EDIT_BYTES) {
      toast.error(`${entry.name} is ${formatBytes(entry.bytes)} — only files up to 256 KB can be edited here.`);
      return;
    }
    setOpening(entry.name);
    const out = await apiFetch<{ content: string; truncated?: boolean }>(
      `/api/files/read?stack=${encodeURIComponent(server.id)}&path=${encodeURIComponent(apiPathOf(rel, root))}`,
    );
    setOpening(null);
    if (!out.ok) {
      if (out.status === 401) return;
      toast.error(out.error, out.hint ? { description: out.hint } : undefined);
      return;
    }
    setEditError(null);
    setDirty(false);
    setOpenFile({ rel, content: out.data.content, truncated: out.data.truncated === true });
  }

  async function saveFile() {
    if (!openFile || saving) return;
    setSaving(true);
    setEditError(null);
    const out = await apiFetch(`/api/files/write`, {
      method: "PUT",
      json: { stack: server.id, path: apiPathOf(openFile.rel, root), content: openFile.content },
    });
    setSaving(false);
    if (!out.ok) {
      if (out.status === 401) return;
      setEditError({ message: out.error, hint: out.hint });
      return;
    }
    setDirty(false);
    toast.success(`Saved ${openFile.rel}`);
    void list(path);
  }

  async function mkdir() {
    const name = mkdirName.trim();
    if (!name || mkdirBusy) return;
    setMkdirBusy(true);
    setMkdirError(null);
    const out = await apiFetch(`/api/files/mkdir`, {
      json: { stack: server.id, path: apiPathOf(path, root), name },
    });
    setMkdirBusy(false);
    if (!out.ok) {
      if (out.status === 401) return;
      setMkdirError(out.hint ? `${out.error} ${out.hint}` : out.error);
      return;
    }
    setMkdirOpen(false);
    setMkdirName("");
    void list(path);
  }

  async function upload(file: File) {
    const form = new FormData();
    form.set("file", file);
    const out = await apiFetch(
      `/api/files/upload?stack=${encodeURIComponent(server.id)}&dir=${encodeURIComponent(apiPathOf(path, root))}`,
      { method: "POST", body: form },
    );
    if (!out.ok) {
      if (out.status !== 401) toast.error(out.error, out.hint ? { description: out.hint } : undefined);
      return;
    }
    toast.success(`Uploaded ${file.name}`);
    void list(path);
  }

  async function remove() {
    if (!deleteTarget) return;
    setDeleting(true);
    const rel = path ? `${path}/${deleteTarget.name}` : deleteTarget.name;
    const out = await apiFetch(`/api/files`, {
      method: "DELETE",
      json: { stack: server.id, path: apiPathOf(rel, root), recursive: deleteTarget.type === "dir" },
    });
    setDeleting(false);
    if (!out.ok) {
      if (out.status !== 401) toast.error(out.error, out.hint ? { description: out.hint } : undefined);
      return;
    }
    toast.success(`Deleted ${deleteTarget.name}`);
    setDeleteTarget(null);
    void list(path);
  }

  const crumbs = path ? path.split("/") : [];

  if (unavailable) {
    return (
      <EmptyState
        icon={Folder}
        title="File browsing isn't available yet"
        description="This Home build doesn't have the shared Files API — once it lands, the server's world, config, mods and plugins show up here."
      />
    );
  }
  if (error && !entries) {
    return (
      <EmptyState
        icon={Warning}
        tone="error"
        title="Couldn't load the files"
        description={error.hint ? `${error.message} ${error.hint}` : error.message}
        action={
          <Button variant="outline" className={CONTROL} onClick={() => void list(path)}>
            Try again
          </Button>
        }
      />
    );
  }

  if (openFile) {
    return (
      <Card size="sm" data-testid="mc-file-editor">
        <CardHeader className="border-b">
          <CardTitle className="truncate font-mono text-sm font-medium">{openFile.rel}</CardTitle>
          <CardDescription>Editing inside data/ — the server reads this file directly.</CardDescription>
          <CardAction className="flex items-center gap-2">
            <Button variant="outline" className={CONTROL} onClick={() => { setOpenFile(null); setDirty(false); void list(path); }}>
              <Close size={14} aria-hidden />
              Close
            </Button>
            <Button className={CONTROL} disabled={!dirty || saving} onClick={() => void saveFile()} data-testid="mc-file-save">
              {saving ? <Spinner /> : null}
              Save
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent className="space-y-3 pt-4">
          {editError ? (
            <FormError>
              {editError.message}
              {editError.hint ? <span className="block text-destructive/80">{editError.hint}</span> : null}
            </FormError>
          ) : null}
          {openFile.truncated ? (
            <p className="flex items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm text-muted-foreground">
              <Warning size={14} aria-hidden className="shrink-0" />
              Only the first 256 KB is shown — the rest of the file is still on disk. Saving replaces the whole file with what you see.
            </p>
          ) : null}
          <Textarea
            value={openFile.content}
            onChange={(e) => {
              setOpenFile({ ...openFile, content: e.target.value });
              setDirty(true);
            }}
            spellCheck={false}
            data-testid="mc-file-content"
            className="min-h-[50vh] font-mono text-xs leading-5"
            aria-label={`Contents of ${openFile.rel}`}
          />
        </CardContent>
      </Card>
    );
  }

  return (
    <Card size="sm" data-testid="mc-files">
      <CardHeader className="border-b">
        <CardTitle className="flex min-w-0 flex-wrap items-center gap-1 text-base">
          <button
            type="button"
            onClick={() => goTo("")}
            className={cn("rounded-md px-1 py-0.5 hover:bg-muted/60", crumbs.length === 0 ? "text-foreground" : "text-muted-foreground")}
          >
            Server files
          </button>
          {crumbs.map((seg, i) => {
            const rel = crumbs.slice(0, i + 1).join("/");
            const last = i === crumbs.length - 1;
            return (
              <span key={rel} className="flex items-center gap-1">
                <ChevronRight size={12} aria-hidden className="text-muted-foreground" />
                <button
                  type="button"
                  onClick={() => !last && goTo(rel)}
                  className={cn("rounded-md px-1 py-0.5 font-mono text-sm hover:bg-muted/60", last ? "text-foreground" : "text-muted-foreground")}
                >
                  {seg}
                </button>
              </span>
            );
          })}
        </CardTitle>
        <CardDescription>Everything the server reads and writes, under data/.</CardDescription>
        <CardAction className="flex items-center gap-2">
          <Button variant="ghost" size="icon" className="size-8 max-md:size-11" aria-label="Refresh files" onClick={() => void list(path)}>
            <Restart size={14} aria-hidden />
          </Button>
          <Button variant="outline" className={CONTROL} onClick={() => { setMkdirError(null); setMkdirOpen(true); }} data-testid="mc-file-mkdir">
            <Plus size={14} aria-hidden />
            New folder
          </Button>
          <Button variant="outline" className={CONTROL} onClick={() => uploadRef.current?.click()} data-testid="mc-file-upload">
            <Upload size={14} aria-hidden />
            Upload
          </Button>
          <input
            ref={uploadRef}
            type="file"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void upload(f);
            }}
          />
        </CardAction>
      </CardHeader>
      <CardContent className="pt-4">
        {loading && !entries ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner size={14} /> Loading files…
          </p>
        ) : !entries || entries.length === 0 ? (
          <EmptyState
            icon={Folder}
            title="Nothing here yet"
            description="Start the server once and it writes its world, config and mods into this folder. Or upload files yourself."
            action={
              <Button variant="outline" className={CONTROL} onClick={() => uploadRef.current?.click()}>
                <Upload size={14} aria-hidden />
                Upload a file
              </Button>
            }
          />
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {entries.map((entry) => (
              <li key={entry.name} data-testid={`mc-file-${testIdFor(entry.name)}`} className="flex min-w-0 items-center gap-3 px-3 py-2">
                <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-muted-foreground">
                  {entry.type === "dir" ? <Folder size={14} /> : <Logs size={14} />}
                </span>
                {entry.type === "dir" ? (
                  <button
                    type="button"
                    onClick={() => navigate(entry.name)}
                    className="min-w-0 flex-1 truncate text-left font-mono text-sm text-foreground hover:underline"
                  >
                    {entry.name}/
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void openTextFile(entry)}
                    className="min-w-0 flex-1 truncate text-left font-mono text-sm text-foreground hover:underline"
                    title={entry.bytes > MAX_EDIT_BYTES ? "Too large to edit here" : "Edit file"}
                  >
                    {opening === entry.name ? <Spinner size={12} className="mr-1.5 inline" /> : null}
                    {entry.name}
                  </button>
                )}
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {entry.type === "dir" ? "—" : formatBytes(entry.bytes)}
                </span>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7 shrink-0 text-muted-foreground hover:text-destructive max-md:size-11"
                  aria-label={`Delete ${entry.name}`}
                  onClick={() => setDeleteTarget(entry)}
                >
                  <Trash size={13} aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>

      {/* New folder */}
      <Dialog open={mkdirOpen} onOpenChange={setMkdirOpen}>
        <DialogContent className="sm:max-w-sm">
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              void mkdir();
            }}
          >
            <DialogHeader>
              <DialogTitle>New folder</DialogTitle>
              <DialogDescription>
                Created under data/{crumbs.length ? `${path}/` : ""}.
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-1.5">
              <Label htmlFor="mc-mkdir-name">Folder name</Label>
              <Input
                id="mc-mkdir-name"
                value={mkdirName}
                onChange={(e) => setMkdirName(e.target.value)}
                placeholder="mods"
                autoComplete="off"
                spellCheck={false}
                className="font-mono text-[13px] max-md:h-11"
                data-testid="mc-mkdir-name"
              />
              {mkdirError ? <p className="text-xs text-destructive">{mkdirError}</p> : null}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setMkdirOpen(false)} className="max-md:h-11">
                Cancel
              </Button>
              <Button type="submit" disabled={!mkdirName.trim() || mkdirBusy} className="max-md:h-11" data-testid="mc-mkdir-submit">
                {mkdirBusy ? <Spinner /> : null}
                Create
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete confirm */}
      <AlertDialog open={deleteTarget !== null} onOpenChange={(open) => !open && !deleting && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleteTarget?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget?.type === "dir"
                ? "The folder and everything inside it is removed from the server's data folder for good."
                : "The file is removed from the server's data folder for good."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleting}
              onClick={(e) => {
                e.preventDefault();
                void remove();
              }}
              data-testid="mc-file-delete-confirm"
            >
              {deleting ? <Spinner /> : null}
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
