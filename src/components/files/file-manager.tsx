"use client";

import { useCallback, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import { toast } from "sonner";
import { ChevronRight, Edit, File as FileIcon, Folder, Plus, Restart, Trash, Upload } from "@/components/icons";
import { ErrorPanel, formatAbsolute, toastApiError, useApiGet } from "@/components/project/tabs/tab-shared";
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
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch } from "@/lib/api-client";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * Reusable file manager for a Files API target (`stack=<id>` or
 * `volume=<name>`): breadcrumb nav, entry table, text editor, new-folder,
 * upload (button + drag-drop onto the table) and delete confirm.
 * Consumed by the project Storage tab and the Minecraft module.
 */

export interface FileEntry {
  name: string;
  type: "file" | "dir";
  bytes: number;
  mtime: string;
}

interface ListResponse {
  entries: FileEntry[];
  path: string;
  target: { kind: string; name: string };
}

interface ReadResponse {
  content: string;
  bytes: number;
  truncated: boolean;
}

interface EditorState {
  open: boolean;
  path: string;
  name: string;
  content: string;
  truncated: boolean;
  loading: boolean;
  saving: boolean;
}

const CLOSED_EDITOR: EditorState = { open: false, path: "", name: "", content: "", truncated: false, loading: false, saving: false };

const joinRel = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

export function FileManager({
  stack,
  volume,
  title,
  className,
}: {
  /** Stack id — browses the managed stack dir (or the compose file's folder for local stacks). */
  stack?: string;
  /** Named Docker volume — browsed through an ephemeral helper. */
  volume?: string;
  /** Root breadcrumb label (default: the volume name or "Files"). */
  title?: string;
  className?: string;
}) {
  const targetParam = stack ? `stack=${encodeURIComponent(stack)}` : `volume=${encodeURIComponent(volume ?? "")}`;
  const [dir, setDir] = useState("");
  const listUrl = `/api/files/list?${targetParam}&path=${encodeURIComponent(dir)}`;
  const { data, error, loading, reload } = useApiGet<ListResponse>(listUrl);

  const [editor, setEditor] = useState<EditorState>(CLOSED_EDITOR);
  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [mkdirName, setMkdirName] = useState("");
  const [mkdirBusy, setMkdirBusy] = useState(false);
  const [mkdirError, setMkdirError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<FileEntry | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [dragDepth, setDragDepth] = useState(0);
  const [uploading, setUploading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const rootLabel = title ?? data?.target.name ?? volume ?? "Files";
  const crumbs = dir ? dir.split("/") : [];

  const openFile = useCallback(
    async (entry: FileEntry) => {
      const path = joinRel(dir, entry.name);
      setEditor({ ...CLOSED_EDITOR, open: true, path, name: entry.name, loading: true });
      const out = await apiFetch<ReadResponse>(`/api/files/read?${targetParam}&path=${encodeURIComponent(path)}`);
      if (!out.ok) {
        setEditor(CLOSED_EDITOR);
        toastApiError(out, "Couldn't open the file.");
        return;
      }
      setEditor({
        open: true,
        path,
        name: entry.name,
        content: out.data.content,
        truncated: out.data.truncated,
        loading: false,
        saving: false,
      });
    },
    [dir, targetParam],
  );

  const saveFile = useCallback(async () => {
    setEditor((e) => ({ ...e, saving: true }));
    const body = stack ? { stack, path: editor.path, content: editor.content } : { volume, path: editor.path, content: editor.content };
    const out = await apiFetch(`/api/files/write`, { method: "PUT", json: body });
    if (!out.ok) {
      setEditor((e) => ({ ...e, saving: false }));
      toastApiError(out, "Couldn't save the file.");
      return;
    }
    toast.success(`Saved ${editor.name}`);
    setEditor(CLOSED_EDITOR);
    void reload();
  }, [editor.path, editor.name, editor.content, stack, volume, reload]);

  const createFolder = useCallback(async () => {
    const name = mkdirName.trim();
    if (!name) return;
    setMkdirBusy(true);
    setMkdirError(null);
    const body = stack ? { stack, path: dir, name } : { volume, path: dir, name };
    const out = await apiFetch(`/api/files/mkdir`, { json: body });
    setMkdirBusy(false);
    if (!out.ok) {
      setMkdirError(out.hint ? `${out.error} ${out.hint}` : out.error);
      return;
    }
    setMkdirOpen(false);
    setMkdirName("");
    toast.success(`Created ${name}`);
    void reload();
  }, [mkdirName, dir, stack, volume, reload]);

  const confirmDelete = useCallback(async () => {
    if (!deleting) return;
    const path = joinRel(dir, deleting.name);
    setDeleteBusy(true);
    const body = stack
      ? { stack, path, recursive: deleting.type === "dir" }
      : { volume, path, recursive: deleting.type === "dir" };
    const out = await apiFetch(`/api/files`, { method: "DELETE", json: body });
    setDeleteBusy(false);
    if (!out.ok) {
      toastApiError(out, `Couldn't delete ${deleting.name}.`);
      return;
    }
    toast.success(`Deleted ${deleting.name}`);
    setDeleting(null);
    void reload();
  }, [deleting, dir, stack, volume, reload]);

  const uploadFiles = useCallback(
    async (files: Iterable<File> | ArrayLike<File>) => {
      const list = Array.from(files);
      if (list.length === 0) return;
      setUploading(true);
      const form = new FormData();
      for (const f of list) form.append("files", f, f.name);
      const out = await apiFetch(`/api/files/upload?${targetParam}&dir=${encodeURIComponent(dir)}`, {
        method: "POST",
        body: form,
      });
      setUploading(false);
      if (!out.ok) {
        toastApiError(out, "Upload failed.");
        return;
      }
      toast.success(`Uploaded ${list.length} ${list.length === 1 ? "file" : "files"}`);
      void reload();
    },
    [dir, targetParam, reload],
  );

  const onDrop = useCallback(
    (e: DragEvent) => {
      e.preventDefault();
      setDragDepth(0);
      if (e.dataTransfer?.files?.length) void uploadFiles(e.dataTransfer.files);
    },
    [uploadFiles],
  );

  const onDrag = useCallback((e: DragEvent, entering: boolean) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    // dragover fires continuously — only enter/leave move the counter.
    if (e.type === "dragover") return;
    setDragDepth((d) => Math.max(0, d + (entering ? 1 : -1)));
  }, []);

  const entries = data?.entries ?? [];

  return (
    <div className={cn("space-y-3", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <nav aria-label="Current folder" data-testid="fm-breadcrumb" className="flex min-w-0 items-center gap-0.5 text-sm">
          <button
            type="button"
            onClick={() => setDir("")}
            className={cn(
              "max-w-[10rem] truncate rounded-md px-1.5 py-1 font-medium transition-colors hover:bg-accent",
              crumbs.length === 0 ? "text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {rootLabel}
          </button>
          {crumbs.map((seg, i) => (
            <span key={i} className="flex min-w-0 items-center gap-0.5">
              <ChevronRight size={12} aria-hidden className="shrink-0 text-muted-foreground" />
              <button
                type="button"
                onClick={() => setDir(crumbs.slice(0, i + 1).join("/"))}
                className={cn(
                  "max-w-[10rem] truncate rounded-md px-1.5 py-1 transition-colors hover:bg-accent",
                  i === crumbs.length - 1 ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {seg}
              </button>
            </span>
          ))}
        </nav>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Refresh"
            onClick={() => void reload()}
            disabled={loading}
            className="max-md:size-11"
          >
            <Restart size={14} aria-hidden className={loading ? "animate-spin motion-reduce:animate-none" : undefined} />
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="max-md:h-11"
            onClick={() => {
              setMkdirName("");
              setMkdirError(null);
              setMkdirOpen(true);
            }}
          >
            <Plus size={14} aria-hidden />
            New folder
          </Button>
          <Button size="sm" className="max-md:h-11" onClick={() => fileInput.current?.click()} disabled={uploading} data-testid="fm-upload">
            {uploading ? <Spinner size={14} /> : <Upload size={14} aria-hidden />}
            Upload
          </Button>
          <input
            ref={fileInput}
            type="file"
            multiple
            className="hidden"
            onChange={(e: ChangeEvent<HTMLInputElement>) => {
              if (e.target.files?.length) void uploadFiles(e.target.files);
              e.target.value = "";
            }}
          />
        </div>
      </div>

      {error && !data ? (
        <ErrorPanel title="Couldn't list files" error={error} onRetry={() => void reload()} testId="fm-error" />
      ) : (
        <div
          data-testid="fm-dropzone"
          onDragEnter={(e) => onDrag(e, true)}
          onDragOver={(e) => onDrag(e, true)}
          onDragLeave={(e) => onDrag(e, false)}
          onDrop={onDrop}
          className={cn(
            "relative overflow-x-auto rounded-lg border border-border transition-colors",
            dragDepth > 0 && "border-ring bg-accent/40",
          )}
        >
          {dragDepth > 0 ? (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-background/60 text-sm font-medium">
              Drop files to upload them here
            </div>
          ) : null}
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead className="w-28 text-right">Size</TableHead>
                <TableHead className="hidden w-44 sm:table-cell">Modified</TableHead>
                <TableHead className="w-24 text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading && !data ? (
                Array.from({ length: 3 }, (_, i) => (
                  <TableRow key={`skel-${i}`}>
                    <TableCell>
                      <Skeleton className="h-4 w-40" />
                    </TableCell>
                    <TableCell>
                      <Skeleton className="ml-auto h-4 w-12" />
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">
                      <Skeleton className="h-4 w-28" />
                    </TableCell>
                    <TableCell />
                  </TableRow>
                ))
              ) : entries.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4} className="py-8 text-center text-sm text-muted-foreground">
                    This folder is empty. Upload files or create a folder to get started.
                  </TableCell>
                </TableRow>
              ) : (
                entries.map((entry) => (
                  <TableRow key={entry.name} data-testid={`fm-entry-${entry.name}`}>
                    <TableCell className="max-w-[20rem]">
                      <button
                        type="button"
                        className="flex w-full min-w-0 items-center gap-2 rounded-md py-0.5 text-left transition-colors hover:text-foreground"
                        onClick={() => (entry.type === "dir" ? setDir(joinRel(dir, entry.name)) : void openFile(entry))}
                      >
                        {entry.type === "dir" ? (
                          <Folder size={14} aria-hidden className="shrink-0 text-muted-foreground" />
                        ) : (
                          <FileIcon size={14} aria-hidden className="shrink-0 text-muted-foreground" />
                        )}
                        <span className="truncate font-medium">{entry.name}</span>
                      </button>
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-muted-foreground">
                      {entry.type === "dir" ? "—" : formatBytes(entry.bytes)}
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground sm:table-cell">{formatAbsolute(entry.mtime)}</TableCell>
                    <TableCell>
                      <div className="flex items-center justify-end gap-0.5">
                        {entry.type === "file" ? (
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`Edit ${entry.name}`}
                            onClick={() => void openFile(entry)}
                          >
                            <Edit size={12} aria-hidden />
                          </Button>
                        ) : null}
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label={`Delete ${entry.name}`}
                          className="text-muted-foreground hover:text-destructive"
                          onClick={() => setDeleting(entry)}
                        >
                          <Trash size={12} aria-hidden />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      )}

      {/* Text editor */}
      <Dialog
        open={editor.open}
        onOpenChange={(open) => {
          if (!open && !editor.saving) setEditor(CLOSED_EDITOR);
        }}
      >
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle className="truncate">{editor.name}</DialogTitle>
            <DialogDescription className="truncate font-mono text-xs">{editor.path}</DialogDescription>
          </DialogHeader>
          {editor.loading ? (
            <div className="space-y-2 py-2">
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-5/6" />
              <Skeleton className="h-4 w-2/3" />
            </div>
          ) : (
            <>
              {editor.truncated ? (
                <p className="rounded-lg border border-border bg-muted px-3 py-2 text-xs text-muted-foreground">
                  Only the first 256 kB are shown — the file is too large to edit here. Saving is disabled.
                </p>
              ) : null}
              <Textarea
                data-testid="fm-editor"
                value={editor.content}
                onChange={(e) => setEditor((s) => ({ ...s, content: e.target.value }))}
                readOnly={editor.truncated}
                spellCheck={false}
                className="field-sizing-fixed min-h-[50vh] resize-y font-mono text-xs leading-5"
              />
            </>
          )}
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setEditor(CLOSED_EDITOR)} disabled={editor.saving}>
              Close
            </Button>
            <Button size="sm" onClick={() => void saveFile()} disabled={editor.loading || editor.saving || editor.truncated}>
              {editor.saving ? <Spinner size={14} /> : null}
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* New folder */}
      <Dialog open={mkdirOpen} onOpenChange={(o) => (mkdirBusy ? undefined : setMkdirOpen(o))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New folder</DialogTitle>
            <DialogDescription>
              Created in <span className="font-mono text-xs">{dir || "/"}</span>
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void createFolder();
            }}
            className="space-y-2"
          >
            <Label htmlFor="fm-mkdir-name">Name</Label>
            <Input
              id="fm-mkdir-name"
              value={mkdirName}
              onChange={(e) => setMkdirName(e.target.value)}
              placeholder="e.g. config"
              autoFocus
              data-testid="fm-mkdir-input"
            />
            {mkdirError ? <p className="text-xs text-destructive">{mkdirError}</p> : null}
            <DialogFooter>
              <Button type="button" variant="outline" size="sm" onClick={() => setMkdirOpen(false)} disabled={mkdirBusy}>
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={mkdirBusy || !mkdirName.trim()}>
                {mkdirBusy ? <Spinner size={14} /> : null}
                Create folder
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete confirm */}
      <AlertDialog open={!!deleting} onOpenChange={(o) => (!o && !deleteBusy ? setDeleting(null) : undefined)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleting?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleting?.type === "dir"
                ? "This deletes the folder and everything inside it. It can\u2019t be undone."
                : "This deletes the file. It can\u2019t be undone."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel size="sm" disabled={deleteBusy}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction size="sm" variant="destructive" onClick={() => void confirmDelete()} disabled={deleteBusy}>
              {deleteBusy ? <Spinner size={14} /> : null}
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
