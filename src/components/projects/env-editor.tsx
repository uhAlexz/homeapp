"use client";

import { useCallback, useEffect, useRef, useState, type ClipboardEvent } from "react";
import { toast } from "sonner";
import { Environment, Eye, EyeOff, Plus, Trash } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Skeleton } from "@/components/ui/skeleton";
import {
  ENV_KEY_RE,
  looksLikeEnvPaste,
  mergeEnvPairs,
  parseEnvText,
  pasteSummary,
  type EnvPair,
} from "./env-paste";
import { CopyButton, EmptyState, FormError, Spinner, useReportDirty } from "./parts";
import { apiFetch, toastFailure } from "./shared";

interface EnvResponse {
  vars: EnvPair[];
  path: string;
}

/** A variable row plus a stable client id (indexes shift on delete/paste). */
interface Row extends EnvPair {
  id: number;
}

const ROW_GRID =
  "grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-1.5 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto] sm:items-start";

function serialize(vars: readonly EnvPair[]): string {
  return JSON.stringify(vars.map(({ key, value }) => ({ key, value })));
}

export function EnvEditor({
  projectId,
  onDirtyChange,
}: {
  projectId: string;
  /** Lifted to the sheet so closing / switching tabs can ask before discarding edits. */
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [saved, setSaved] = useState<string>("[]");
  const [envPath, setEnvPath] = useState<string | null>(null);
  /** Global "Show values" toggle. */
  const [revealed, setRevealed] = useState(false);
  /** Rows revealed individually (by row id) while the global toggle is off. */
  const [shown, setShown] = useState<ReadonlySet<number>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** Validation messages keyed by row id. */
  const [rowErrors, setRowErrors] = useState<Record<number, string>>({});
  const [focusId, setFocusId] = useState<number | null>(null);
  const idRef = useRef(0);

  const toRows = useCallback(
    (vars: readonly EnvPair[]): Row[] =>
      vars.map((v) => ({ key: v.key, value: v.value, id: ++idRef.current })),
    [],
  );

  const load = useCallback(async () => {
    const out = await apiFetch<EnvResponse>(`/api/projects/${projectId}/env`);
    if (!out.ok) {
      setError(out.error);
      return;
    }
    setRows(toRows(out.data.vars));
    setSaved(serialize(out.data.vars));
    setEnvPath(out.data.path);
    setError(null);
  }, [projectId, toRows]);

  useEffect(() => {
    void Promise.resolve().then(load);
  }, [load]);

  const dirty = rows !== null && serialize(rows) !== saved;
  useReportDirty(dirty, onDirtyChange);

  function clearRowError(id: number) {
    if (rowErrors[id] === undefined) return;
    setRowErrors((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }

  function update(id: number, patch: Partial<EnvPair>) {
    setRows((prev) => (prev ? prev.map((r) => (r.id === id ? { ...r, ...patch } : r)) : prev));
    clearRowError(id);
  }

  function remove(id: number) {
    setRows((prev) => (prev ? prev.filter((r) => r.id !== id) : prev));
    clearRowError(id);
  }

  function add() {
    const id = ++idRef.current;
    setFocusId(id);
    setRows((prev) => [...(prev ?? []), { key: "", value: "", id }]);
  }

  /** `A=1\nB=2` (or `export A=1`, quoted values, comments) pasted into a key → one row each. */
  function onKeyPaste(e: ClipboardEvent<HTMLInputElement>, index: number) {
    if (!rows) return;
    const text = e.clipboardData.getData("text");
    if (!looksLikeEnvPaste(text)) return;
    e.preventDefault();
    const { rows: next, added, updated } = mergeEnvPairs(rows, index, parseEnvText(text), (p) => ({
      ...p,
      id: ++idRef.current,
    }));
    setRows(next);
    setRowErrors({});
    toast.success(pasteSummary(added, updated));
  }

  function toggleAll() {
    setRevealed((v) => !v);
    setShown(new Set());
  }

  function toggleRow(id: number) {
    if (revealed) {
      // Leave "show all" mode, keeping every other row visible.
      setRevealed(false);
      setShown(new Set((rows ?? []).map((r) => r.id).filter((x) => x !== id)));
      return;
    }
    setShown((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function validate(): boolean {
    if (!rows) return false;
    const seen = new Set<string>();
    const errs: Record<number, string> = {};
    for (const r of rows) {
      const key = r.key.trim();
      if (!key) {
        errs[r.id] = "Key is required.";
        continue;
      }
      if (!ENV_KEY_RE.test(key)) {
        errs[r.id] = "Use letters, numbers and underscores; start with a letter or underscore.";
        continue;
      }
      if (seen.has(key)) {
        errs[r.id] = "Duplicate key. Remove one of them or rename it.";
        continue;
      }
      seen.add(key);
    }
    setRowErrors(errs);
    return Object.keys(errs).length === 0;
  }

  async function save() {
    if (!rows || saving) return;
    if (!validate()) {
      toast.error("Some variables need fixing. Check the highlighted rows, then save again.");
      return;
    }
    setSaving(true);
    const out = await apiFetch<EnvResponse>(`/api/projects/${projectId}/env`, {
      method: "PUT",
      json: { vars: rows.map((r) => ({ key: r.key.trim(), value: r.value })) },
    });
    setSaving(false);
    if (!out.ok) {
      toastFailure(out, "Couldn't save the environment.");
      return;
    }
    const savedVars = out.data.vars;
    // Same rows (keys trimmed): keep row ids so inputs and per-row reveal state survive.
    setRows((prev) =>
      prev && prev.length === savedVars.length
        ? prev.map((r, i) => ({ ...r, key: savedVars[i].key, value: savedVars[i].value }))
        : toRows(savedVars),
    );
    setSaved(serialize(savedVars));
    setEnvPath(out.data.path);
    toast.success("Environment saved");
  }

  if (error) {
    return (
      <div className="space-y-3">
        <FormError>{error}</FormError>
        <Button
          variant="outline"
          size="sm"
          className="h-8 max-md:h-11"
          onClick={() => {
            setError(null);
            void load();
          }}
        >
          Try again
        </Button>
      </div>
    );
  }
  if (rows === null) {
    return (
      <div className="space-y-2" aria-busy="true">
        <span className="sr-only">Loading environment</span>
        <Skeleton className="h-9 w-full rounded-lg" />
        <Skeleton className="h-40 w-full rounded-lg" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 text-[13px] text-muted-foreground">
          Changes apply the next time you run{" "}
          <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground">
            docker compose up -d
          </code>
          . Paste <code className="font-mono text-xs">KEY=value</code> lines into a key to add
          several at once.
        </p>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 max-md:h-11"
            onClick={toggleAll}
            aria-pressed={revealed}
          >
            {revealed ? <EyeOff size={14} aria-hidden /> : <Eye size={14} aria-hidden />}
            {revealed ? "Hide values" : "Show values"}
          </Button>
          <Button variant="outline" size="sm" className="h-8 gap-1.5 max-md:h-11" onClick={add}>
            <Plus size={14} aria-hidden />
            Add variable
          </Button>
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-border">
        <div
          className={`${ROW_GRID} hidden border-b border-border bg-muted/40 px-3 py-2 text-xs font-medium text-muted-foreground sm:grid`}
          aria-hidden
        >
          <span>Key</span>
          <span>Value</span>
          <span className="w-8" />
        </div>

        {rows.length === 0 ? (
          <EmptyState
            icon={Environment}
            title="No variables yet"
            description="Add a variable to create the .env file next to the compose file."
            className="rounded-none border-0"
            action={
              <Button size="sm" className="h-8 gap-1.5 max-md:h-11" onClick={add}>
                <Plus size={14} aria-hidden />
                Add variable
              </Button>
            }
          />
        ) : (
          <ul className="divide-y divide-border">
            {rows.map((r, i) => {
              const err = rowErrors[r.id];
              const visible = revealed || shown.has(r.id);
              const name = r.key.trim() || `variable ${i + 1}`;
              return (
                <li
                  key={r.id}
                  data-testid={`env-row-${r.key || "new"}`}
                  className={`${ROW_GRID} px-3 py-2`}
                >
                  <Input
                    value={r.key}
                    onChange={(e) => update(r.id, { key: e.target.value })}
                    onPaste={(e) => onKeyPaste(e, i)}
                    placeholder="KEY"
                    title={r.key || undefined}
                    className="col-start-1 row-start-1 h-8 font-mono text-xs md:text-xs max-md:h-11"
                    aria-label={`Variable ${i + 1} key`}
                    aria-invalid={err !== undefined || undefined}
                    aria-describedby={err ? `env-err-${r.id}` : undefined}
                    autoComplete="off"
                    spellCheck={false}
                    autoFocus={focusId === r.id}
                  />
                  <InputGroup className="col-span-2 row-start-2 h-8 sm:col-span-1 sm:col-start-2 sm:row-start-1 max-md:h-11">
                    <InputGroupInput
                      value={r.value}
                      onChange={(e) => update(r.id, { value: e.target.value })}
                      placeholder="value"
                      type={visible ? "text" : "password"}
                      className="h-full font-mono text-xs md:text-xs"
                      aria-label={`Variable ${i + 1} value`}
                      autoComplete="off"
                      spellCheck={false}
                      data-1p-ignore=""
                      data-lpignore="true"
                    />
                    <InputGroupAddon align="inline-end">
                      <InputGroupButton
                        size="icon-xs"
                        aria-label={visible ? `Hide value of ${name}` : `Show value of ${name}`}
                        aria-pressed={visible}
                        className="text-muted-foreground hover:text-foreground max-md:size-9"
                        onClick={() => toggleRow(r.id)}
                      >
                        {visible ? <EyeOff size={14} aria-hidden /> : <Eye size={14} aria-hidden />}
                      </InputGroupButton>
                    </InputGroupAddon>
                  </InputGroup>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="col-start-2 row-start-1 size-8 text-muted-foreground hover:text-foreground sm:col-start-3 max-md:size-11"
                    aria-label={`Remove ${r.key || "variable"}`}
                    onClick={() => remove(r.id)}
                  >
                    <Trash size={14} aria-hidden />
                  </Button>
                  {err ? (
                    <p id={`env-err-${r.id}`} className="col-span-full text-xs text-destructive">
                      {err}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}

        <div className="flex flex-col gap-2 border-t border-border bg-muted/30 px-3 py-2.5 sm:flex-row sm:items-center">
          <div className="flex min-w-0 flex-1 items-center gap-1">
            {envPath ? (
              <>
                <code className="truncate font-mono text-xs text-muted-foreground" title={envPath}>
                  {envPath}
                </code>
                <CopyButton value={envPath} label="Copy .env path" />
              </>
            ) : null}
          </div>
          <div className="flex items-center justify-end gap-3">
            {dirty ? <span className="text-xs text-muted-foreground">Unsaved changes</span> : null}
            <Button
              className="h-8 max-md:h-11"
              data-testid="env-save"
              onClick={() => void save()}
              disabled={saving || !dirty}
            >
              {saving ? <Spinner /> : null}
              Save changes
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
