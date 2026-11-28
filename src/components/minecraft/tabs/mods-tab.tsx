"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Check, Download, Folder, Gamepad, Search, Trash, Upload, Warning } from "@/components/icons";
import { EmptyState, FormError, Spinner } from "@/components/projects/parts";
import { testIdFor } from "@/components/projects/testid";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiFetch } from "@/lib/api-client";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useMinecraftServer } from "../server-context";

/**
 * Mods tab: Modrinth search scoped to the server's kind (plugins for
 * Paper/Purpur, mods for Fabric/Forge), one-click install of the newest
 * compatible version, a list of files currently in mods/ or plugins/ (via the
 * Files API when present) and the modpack importer (.mrpack / Prism exports).
 */

interface ModHit {
  projectId: string;
  slug: string;
  title: string;
  description: string;
  author: string;
  downloads: number;
  iconUrl: string | null;
}

interface ModSearchResult {
  hits: ModHit[];
  total: number;
  kind: "mod" | "plugin";
}

interface ModVersionView {
  id: string;
  versionNumber: string;
  name: string;
  versionType: string;
  gameVersions: string[];
  loaders: string[];
  datePublished: string;
  downloads: number;
  fileSize: number;
}

interface PackFileView {
  path: string;
  bytes?: number;
  source: "index" | "override";
  skip?: string;
}

interface PackSuggestion {
  type: string;
  loader: string;
  version: string;
  name?: string;
}

interface PackPreview {
  kind: "mrpack" | "mmc";
  name: string;
  summary?: string;
  suggested?: PackSuggestion;
  files: PackFileView[];
}

interface InstalledFile {
  name: string;
  type: "file" | "dir";
  bytes: number;
}

function typeLabel(type: string): string {
  return type.charAt(0).toUpperCase() + type.slice(1);
}

function fmtDownloads(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(n);
}

export function MinecraftModsTab() {
  const { server } = useMinecraftServer();
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<ModSearchResult | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<{ message: string; hint?: string } | null>(null);
  const [installing, setInstalling] = useState<string | null>(null);
  const [installed, setInstalled] = useState<Set<string>>(new Set());
  // Version picker: lazily loaded per project on first open; `picked` holds the
  // chosen version id (absent = newest compatible).
  const [versions, setVersions] = useState<Record<string, ModVersionView[] | "loading" | "error">>({});
  const [picked, setPicked] = useState<Record<string, string>>({});
  const seqRef = useRef(0);

  // Files already in the add-on dir (via the Files API, when present).
  const modDir = server.type === "paper" || server.type === "purpur" ? "plugins" : "mods";
  // Adopted servers reach their data dir through the stack's volume mount.
  const filesDir = `${server.filesRoot ?? "data"}/${modDir}`;
  const [files, setFiles] = useState<InstalledFile[] | null>(null);
  const [filesApi, setFilesApi] = useState(true);
  const [removing, setRemoving] = useState<string | null>(null);

  const canMod = server.edition === "java" && server.type !== "vanilla";

  const listFiles = useCallback(async () => {
    if (!canMod) return;
    const out = await apiFetch<{ entries: InstalledFile[] }>(
      `/api/files/list?stack=${encodeURIComponent(server.id)}&path=${encodeURIComponent(filesDir)}`,
    );
    if (!out.ok) {
      // 404 + code "not_found" = the mods dir doesn't exist yet (empty list);
      // a bare 404 = this build has no Files API at all.
      if (out.status === 404) {
        if (out.code === "not_found") setFiles([]);
        else setFilesApi(false);
      }
      return;
    }
    setFiles(out.data.entries.filter((e) => e.type === "file"));
  }, [server.id, filesDir, canMod]);

  useEffect(() => {
    void Promise.resolve().then(listFiles);
  }, [listFiles]);

  const search = useCallback(
    async (q: string) => {
      if (!canMod) return;
      const seq = ++seqRef.current;
      setSearching(true);
      const out = await apiFetch<ModSearchResult>(
        `/api/minecraft/servers/${server.id}/mods?q=${encodeURIComponent(q)}`,
      );
      if (seq !== seqRef.current) return;
      setSearching(false);
      if (out.ok) {
        setResult(out.data);
        setSearchError(null);
      } else {
        if (out.status === 401) return;
        setSearchError({ message: out.error, hint: out.hint });
      }
    },
    [server.id, canMod],
  );

  // Popular add-ons on open.
  useEffect(() => {
    void Promise.resolve().then(() => search(""));
  }, [search]);

  async function loadVersions(hit: ModHit) {
    if (versions[hit.projectId] && versions[hit.projectId] !== "error") return;
    setVersions((prev) => ({ ...prev, [hit.projectId]: "loading" }));
    const out = await apiFetch<{ versions: ModVersionView[] }>(
      `/api/minecraft/servers/${server.id}/mods/versions?project=${encodeURIComponent(hit.projectId)}`,
    );
    setVersions((prev) => ({ ...prev, [hit.projectId]: out.ok ? out.data.versions : "error" }));
  }

  async function install(hit: ModHit) {
    if (installing) return;
    setInstalling(hit.projectId);
    const versionId = picked[hit.projectId];
    const out = await apiFetch(`/api/minecraft/servers/${server.id}/mods`, {
      json: { projectId: hit.projectId, ...(versionId ? { versionId } : {}) },
    });
    setInstalling(null);
    if (!out.ok) {
      if (out.status !== 401) toast.error(out.error, out.hint ? { description: out.hint } : undefined);
      return;
    }
    setInstalled((prev) => new Set(prev).add(hit.projectId));
    toast.success(`Installed ${hit.title}`, { description: "Restart the server to load it." });
    void listFiles();
  }

  async function removeFile(name: string) {
    setRemoving(name);
    const out = await apiFetch(`/api/files`, {
      method: "DELETE",
      json: { stack: server.id, path: `${filesDir}/${name}` },
    });
    setRemoving(null);
    if (!out.ok) {
      if (out.status !== 401) toast.error(out.error, out.hint ? { description: out.hint } : undefined);
      return;
    }
    toast.success(`Removed ${name}`);
    void listFiles();
  }

  const [packOpen, setPackOpen] = useState(false);

  if (!canMod) {
    return (
      <EmptyState
        icon={Gamepad}
        title={server.edition === "bedrock" ? "Bedrock servers can't use Modrinth" : "Vanilla can't run mods or plugins"}
        description={
          server.edition === "bedrock"
            ? "Mods and plugins are a Java-edition feature."
            : "Recreate the server as Paper, Purpur, Fabric or Forge to install add-ons from Modrinth."
        }
      />
    );
  }

  const kindLabel = server.type === "paper" || server.type === "purpur" ? "plugins" : "mods";

  return (
    <div className="space-y-4">
      <Card size="sm" data-testid="mc-mods">
        <CardHeader className="border-b">
          <CardTitle>Modrinth</CardTitle>
          <CardDescription>
            {typeLabel(server.type)} {server.version} installs {kindLabel} into {filesDir}/ — restart the server to load them.
          </CardDescription>
          <CardAction className="flex items-center gap-2">
            <Button variant="outline" className="h-8 gap-1.5 max-md:h-11" onClick={() => setPackOpen(true)} data-testid="mc-import-pack">
              <Upload size={14} aria-hidden />
              Import pack
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent className="space-y-4 pt-4">
          <form
            role="search"
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void search(query);
            }}
          >
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Search ${kindLabel} on Modrinth — “sodium”, “viaversion”…`}
              autoComplete="off"
              spellCheck={false}
              className="h-9 max-md:h-11"
              data-testid="mc-mod-search"
              aria-label={`Search ${kindLabel} on Modrinth`}
            />
            <Button type="submit" variant="outline" className="h-9 shrink-0 gap-1.5 max-md:h-11" disabled={searching}>
              {searching ? <Spinner /> : <Search size={14} aria-hidden />}
              Search
            </Button>
          </form>

          {searchError ? (
            <FormError>
              {searchError.message}
              {searchError.hint ? <span className="block text-destructive/80">{searchError.hint}</span> : null}
            </FormError>
          ) : null}

          {result && result.hits.length === 0 ? (
            <p className="py-4 text-center text-sm text-muted-foreground">No {kindLabel} match “{query}”.</p>
          ) : null}

          {result ? (
            <ul className="divide-y divide-border rounded-lg border border-border" data-testid="mc-mod-results">
              {result.hits.map((hit) => {
                const vs = versions[hit.projectId];
                const vlist = Array.isArray(vs) ? vs : null;
                return (
                <li key={hit.projectId} className="flex min-w-0 items-start gap-3 px-3 py-3" data-testid={`mc-mod-${testIdFor(hit.slug)}`}>
                  <span aria-hidden className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-muted text-muted-foreground">
                    {hit.iconUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={hit.iconUrl} alt="" className="size-full object-cover" />
                    ) : (
                      <Gamepad size={16} />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-foreground">{hit.title}</span>
                    <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">{hit.description}</span>
                    <span className="mt-1 block text-[11px] text-muted-foreground">
                      {hit.author ? `${hit.author} — ` : ""}
                      <span className="tabular-nums">{fmtDownloads(hit.downloads)} downloads</span>
                    </span>
                  </span>
                  <Select
                    value={picked[hit.projectId] ?? "__latest"}
                    onValueChange={(v) =>
                      setPicked((prev) => {
                        const next = { ...prev };
                        if (v === "__latest") delete next[hit.projectId];
                        else next[hit.projectId] = v;
                        return next;
                      })
                    }
                    onOpenChange={(open) => {
                      if (open) void loadVersions(hit);
                    }}
                    disabled={installing !== null || installed.has(hit.projectId)}
                  >
                    <SelectTrigger
                      className="h-8 w-[7.5rem] shrink-0 gap-1 max-md:h-11 max-md:w-[6rem]"
                      aria-label={`Version for ${hit.title}`}
                      data-testid={`mc-mod-version-${testIdFor(hit.slug)}`}
                    >
                      <SelectValue placeholder="latest" />
                    </SelectTrigger>
                    <SelectContent align="end" className="max-h-72">
                      <SelectItem value="__latest">
                        latest{vlist?.[0] ? ` (${vlist[0].versionNumber})` : ""}
                      </SelectItem>
                      {vlist
                        ? vlist.map((v) => (
                            <SelectItem key={v.id} value={v.id}>
                              <span className="truncate">{v.versionNumber}</span>
                              {v.versionType !== "release" ? (
                                <span className="ml-1 text-muted-foreground">{v.versionType}</span>
                              ) : null}
                            </SelectItem>
                          ))
                        : vs === "error" ? (
                            <SelectItem value="__err" disabled>
                              Couldn&rsquo;t load versions
                            </SelectItem>
                          ) : (
                            <SelectItem value="__loading" disabled>
                              Loading…
                            </SelectItem>
                          )}
                    </SelectContent>
                  </Select>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 shrink-0 gap-1.5 max-md:h-11"
                    disabled={installing !== null || installed.has(hit.projectId)}
                    onClick={() => void install(hit)}
                    data-testid={`mc-mod-install-${testIdFor(hit.slug)}`}
                  >
                    {installing === hit.projectId ? <Spinner /> : installed.has(hit.projectId) ? <Check size={14} aria-hidden /> : <Download size={14} aria-hidden />}
                    {installed.has(hit.projectId) ? "Installed" : "Install"}
                  </Button>
                </li>
                );
              })}
            </ul>
          ) : searching ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner size={14} /> Searching Modrinth…
            </p>
          ) : null}
        </CardContent>
      </Card>

      {filesApi && files !== null ? (
        <Card size="sm" data-testid="mc-mods-installed">
          <CardHeader className="border-b">
            <CardTitle>
              Installed {kindLabel}
            </CardTitle>
            <CardDescription>
              Files in {filesDir}/ — deletions apply on the next restart.
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-4">
            {files.length === 0 ? (
              <p className="text-sm text-muted-foreground">No {kindLabel} installed yet — search Modrinth or import a pack above.</p>
            ) : (
              <ul className="divide-y divide-border rounded-lg border border-border">
                {files.map((f) => (
                  <li key={f.name} className="flex min-w-0 items-center gap-3 px-3 py-2" data-testid={`mc-mod-file-${testIdFor(f.name)}`}>
                    <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-muted-foreground">
                      <Folder size={14} />
                    </span>
                    <span className="min-w-0 flex-1 truncate font-mono text-sm text-foreground">{f.name}</span>
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{formatBytes(f.bytes)}</span>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-7 shrink-0 text-muted-foreground hover:text-destructive max-md:size-11"
                      aria-label={`Remove ${f.name}`}
                      disabled={removing !== null}
                      onClick={() => void removeFile(f.name)}
                    >
                      {removing === f.name ? <Spinner /> : <Trash size={13} aria-hidden />}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      ) : null}

      <ImportPackDialog open={packOpen} onOpenChange={setPackOpen} serverId={server.id} onDone={() => void listFiles()} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Pack import dialog — preview, then install
// ---------------------------------------------------------------------------

function ImportPackDialog({
  open,
  onOpenChange,
  serverId,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  serverId: string;
  onDone: () => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<PackPreview | null>(null);
  const [busy, setBusy] = useState<"preview" | "import" | null>(null);
  const [error, setError] = useState<{ message: string; hint?: string } | null>(null);
  const [result, setResult] = useState<{ installed: number; skipped: number; failed: number } | null>(null);

  function reset() {
    setFile(null);
    setPreview(null);
    setError(null);
    setResult(null);
    setBusy(null);
    if (fileRef.current) fileRef.current.value = "";
  }

  async function pickFile(f: File) {
    setError(null);
    setResult(null);
    setFile(f);
    setPreview(null);
    setBusy("preview");
    const form = new FormData();
    form.set("file", f);
    const out = await apiFetch<{ preview: PackPreview }>("/api/minecraft/import-pack/preview", {
      method: "POST",
      body: form,
    });
    setBusy(null);
    if (!out.ok) {
      if (out.status !== 401) setError({ message: out.error, hint: out.hint });
      setFile(null);
      return;
    }
    setPreview(out.data.preview);
  }

  async function importNow() {
    if (!file || busy) return;
    setBusy("import");
    setError(null);
    const form = new FormData();
    form.set("file", file);
    const out = await apiFetch<{
      kind: "mrpack" | "mmc";
      imported: boolean;
      installed: number;
      skipped: { path: string; reason: string }[];
      failed: { path: string; reason: string }[];
    }>(`/api/minecraft/servers/${serverId}/import-pack`, { method: "POST", body: form });
    setBusy(null);
    if (!out.ok) {
      if (out.status !== 401) setError({ message: out.error, hint: out.hint });
      return;
    }
    if (!out.data.imported) {
      // MMC exports only produce a suggestion — preview already showed it.
      return;
    }
    setResult({
      installed: out.data.installed,
      skipped: out.data.skipped.length,
      failed: out.data.failed.length,
    });
    if (out.data.failed.length === 0) toast.success(`Installed ${out.data.installed} pack files`);
    else toast.warning(`Installed ${out.data.installed} files — ${out.data.failed.length} failed`);
    onDone();
  }

  const installable = preview?.files.filter((f) => !f.skip) ?? [];
  const skipped = preview?.files.filter((f) => f.skip) ?? [];

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) reset();
        onOpenChange(o);
      }}
    >
      <DialogContent className="sm:max-w-lg" data-testid="mc-pack-dialog">
        <DialogHeader>
          <DialogTitle>Import a modpack</DialogTitle>
          <DialogDescription>
            Modrinth .mrpack files install their server-side files here. Prism Launcher / MultiMC exports suggest a new server instead.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4">
          <div className="flex items-center gap-2">
            <Button variant="outline" className="h-9 gap-1.5 max-md:h-11" onClick={() => fileRef.current?.click()} disabled={busy !== null} data-testid="mc-pack-pick">
              <Upload size={14} aria-hidden />
              {file ? file.name : "Choose a pack file"}
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept=".mrpack,.zip,application/zip"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void pickFile(f);
              }}
            />
            {busy === "preview" ? (
              <span className="flex items-center gap-2 text-sm text-muted-foreground">
                <Spinner size={14} /> Reading the pack…
              </span>
            ) : null}
          </div>

          {error ? (
            <FormError>
              {error.message}
              {error.hint ? <span className="block text-destructive/80">{error.hint}</span> : null}
            </FormError>
          ) : null}

          {preview ? (
            <div className="space-y-3">
              <div className="rounded-lg border border-border bg-muted/30 px-3 py-2.5">
                <p className="text-sm font-medium text-foreground">{preview.name}</p>
                <p className="text-xs text-muted-foreground">
                  {preview.kind === "mrpack" ? "Modrinth pack" : "Prism / MultiMC export"}
                  {preview.suggested ? ` — ${preview.suggested.loader.replace(/-/g, " ")}, Minecraft ${preview.suggested.version}` : ""}
                </p>
              </div>

              {preview.kind === "mmc" ? (
                <p className="flex items-start gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2.5 text-sm text-muted-foreground">
                  <Warning size={14} aria-hidden className="mt-0.5 shrink-0" />
                  Prism exports can&apos;t be installed onto a running server. Create a new{" "}
                  {preview.suggested ? `${typeLabel(preview.suggested.type)} ${preview.suggested.version}` : "Java"} server for it, then use the Files tab to copy your world over.
                </p>
              ) : (
                <>
                  <div className="max-h-56 overflow-y-auto rounded-lg border border-border">
                    <ul className="divide-y divide-border">
                      {preview.files.slice(0, 200).map((f) => (
                        <li key={`${f.source}:${f.path}`} className={cn("flex items-center gap-2 px-3 py-1.5", f.skip && "opacity-60")}>
                          <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">{f.path}</span>
                          {f.skip ? (
                            <span className="shrink-0 text-[11px] text-muted-foreground">skipped — {f.skip}</span>
                          ) : (
                            <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                              {f.source === "override" ? "packed" : "download"}
                              {f.bytes !== undefined ? ` · ${formatBytes(f.bytes)}` : ""}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {installable.length} files install into the server&apos;s data folder
                    {skipped.length > 0 ? ` — ${skipped.length} skipped (client-side only)` : ""}.
                  </p>
                </>
              )}

              {result ? (
                <p className="flex items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm text-foreground">
                  <Check size={14} aria-hidden />
                  Installed {result.installed} files{result.skipped > 0 ? `, skipped ${result.skipped}` : ""}
                  {result.failed > 0 ? ` — ${result.failed} failed` : ""}. Restart the server to load them.
                </p>
              ) : null}
            </div>
          ) : null}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" className="max-md:h-11" onClick={() => onOpenChange(false)}>
            {result ? "Close" : "Cancel"}
          </Button>
          {preview?.kind === "mrpack" && !result ? (
            <Button className="max-md:h-11" disabled={!preview || busy !== null || installable.length === 0} onClick={() => void importNow()} data-testid="mc-pack-import">
              {busy === "import" ? <Spinner /> : null}
              Install {installable.length} files
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
