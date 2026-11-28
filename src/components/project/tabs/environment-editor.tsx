"use client";

import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { Environment, Eye, EyeOff, Plus, Trash } from "@/components/icons";
import {
  ENV_KEY_RE,
  looksLikeEnvPaste,
  mergeEnvPairs,
  parseEnvText,
  pasteSummary,
  type EnvPair,
} from "@/components/projects/env-paste";
import { CopyButton, EmptyState, Spinner } from "@/components/projects/parts";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch, useBeforeUnload } from "@/lib/api-client";
import { ErrorPanel, errorInfo, toastApiError, type ApiErrorInfo } from "./tab-shared";

interface EnvResponse {
  vars: EnvPair[];
  path: string;
}

interface Row extends EnvPair {
  id: number;
}

/** Stable React keys for rows (module-level so render-time closures never touch a ref). */
let rowIdCounter = 0;
function nextRowId(): number {
  return ++rowIdCounter;
}

const ROW_GRID =
  "grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-1.5 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto] sm:items-start";

function serialize(vars: readonly EnvPair[]): string {
  return JSON.stringify(vars.map(({ key, value }) => ({ key: key.trim(), value })));
}

export interface EnvironmentEditorProps {
  /** GET/PUT endpoint returning { vars, path } (stack or legacy project env). */
  endpoint: string;
  /** Stack to redeploy for "Save and redeploy"; omit to hide the action. */
  redeployStackId?: string | null;
  /** Shown instead of the error panel when loading fails (e.g. "no stacks" empty state). */
  renderLoadError?: (error: ApiErrorInfo, retry: () => void) => ReactNode;
  onDirtyChange?: (dirty: boolean) => void;
  /** Called after a redeploy was queued. */
  onRedeployed?: () => void;
  /** Extra controls in the card header (e.g. the stack picker). */
  headerExtra?: ReactNode;
}

/**
 * .env editor for one stack: key/value rows, per-row and global reveal, paste
 * `KEY=value` lines into a key to add many, dirty guard, save (+ redeploy).
 * Behaviour mirrors src/components/projects/env-editor.tsx, endpoint-agnostic.
 */
export function EnvironmentEditor({
  endpoint,
  redeployStackId,
  renderLoadError,
  onDirtyChange,
  onRedeployed,
  headerExtra,
}: EnvironmentEditorProps) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [saved, setSaved] = useState("[]");
  const [envPath, setEnvPath] = useState<string | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [shown, setShown] = useState<ReadonlySet<number>>(() => new Set());
  const [error, setError] = useState<ApiErrorInfo | null>(null);
  const [busy, setBusy] = useState<"save" | "redeploy" | null>(null);
  const [rowErrors, setRowErrors] = useState<Record<number, string>>({});
  const [focusId, setFocusId] = useState<number | null>(null);

  const toRows = useCallback(
    (vars: readonly EnvPair[]): Row[] => vars.map((v) => ({ key: v.key, value: v.value, id: nextRowId() })),
    [],
  );

  const load = useCallback(async () => {
    const out = await apiFetch<EnvResponse>(endpoint);
    if (!out.ok) {
      setError(errorInfo(out));
      return;
    }
    setRows(toRows(out.data.vars));
    setSaved(serialize(out.data.vars));
    setEnvPath(out.data.path);
    setError(null);
  }, [endpoint, toRows]);

  useEffect(() => {
    void Promise.resolve().then(load);
  }, [load]);

  const dirty = rows !== null && serialize(rows) !== saved;
  useBeforeUnload(dirty);
  const reportRef = useRef(onDirtyChange);
  useEffect(() => {
    reportRef.current = onDirtyChange;
  });
  useEffect(() => {
    reportRef.current?.(dirty);
  }, [dirty]);
  useEffect(() => () => reportRef.current?.(false), []);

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
    const id = nextRowId();
    setFocusId(id);
    setRows((prev) => [...(prev ?? []), { key: "", value: "", id }]);
  }

  function onKeyPaste(e: ClipboardEvent<HTMLInputElement>, index: number) {
    if (!rows) return;
    const text = e.clipboardData.getData("text");
    if (!looksLikeEnvPaste(text)) return;
    e.preventDefault();
    const { rows: next, added, updated } = mergeEnvPairs(rows, index, parseEnvText(text), (p) => ({
      ...p,
      id: nextRowId(),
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
      if (!key) errs[r.id] = "Key is required.";
      else if (!ENV_KEY_RE.test(key)) errs[r.id] = "Use letters, numbers and underscores; start with a letter or underscore.";
      else if (seen.has(key)) errs[r.id] = "Duplicate key. Remove one of them or rename it.";
      else seen.add(key);
    }
    setRowErrors(errs);
    return Object.keys(errs).length === 0;
  }

  async function save(): Promise<boolean> {
    if (!rows) return false;
    if (!validate()) {
      toast.error("Some variables need fixing.", { description: "Check the highlighted rows, then save again." });
      return false;
    }
    const out = await apiFetch<EnvResponse>(endpoint, {
      method: "PUT",
      json: { vars: rows.map((r) => ({ key: r.key.trim(), value: r.value })) },
    });
    if (!out.ok) {
      toastApiError(out, "Couldn't save the environment.");
      return false;
    }
    const savedVars = out.data.vars;
    setRows((prev) =>
      prev && prev.length === savedVars.length
        ? prev.map((r, i) => ({ ...r, key: savedVars[i].key, value: savedVars[i].value }))
        : toRows(savedVars),
    );
    setSaved(serialize(savedVars));
    setEnvPath(out.data.path);
    return true;
  }

  async function onSave() {
    if (busy) return;
    setBusy("save");
    const ok = await save();
    setBusy(null);
    if (ok) toast.success("Environment saved", { description: "Changes apply on the next deploy." });
  }

  async function onSaveAndRedeploy() {
    if (busy || !redeployStackId) return;
    setBusy("redeploy");
    if (dirty && !(await save())) {
      setBusy(null);
      return;
    }
    const out = await apiFetch(`/api/stacks/${encodeURIComponent(redeployStackId)}/actions`, {
      json: { action: "redeploy" },
    });
    setBusy(null);
    if (!out.ok) {
      toastApiError(out, "Saved, but couldn't start the redeploy.");
      return;
    }
    toast.success(dirty ? "Environment saved. Redeploying" : "Redeploying", {
      description: "Follow progress in the Deployments tab.",
    });
    onRedeployed?.();
  }

  const header = (
    <CardHeader className="border-b">
      <CardTitle>Environment variables</CardTitle>
      <CardDescription>
        Stored in the <code className="font-mono text-xs">.env</code> file next to the compose file. Changes apply on
        the next deploy. Paste <code className="font-mono text-xs">KEY=value</code> lines into a key to add several at
        once.
      </CardDescription>
      {headerExtra ? <CardAction className="flex flex-wrap items-center justify-end gap-2">{headerExtra}</CardAction> : null}
    </CardHeader>
  );

  if (error) {
    if (renderLoadError) return <>{renderLoadError(error, () => void load())}</>;
    return (
      <Card size="sm">
        {header}
        <CardContent>
          <ErrorPanel
            title="Couldn't load the environment"
            error={error}
            testId="project-env-error"
            onRetry={() => {
              setError(null);
              void load();
            }}
          />
        </CardContent>
      </Card>
    );
  }

  if (rows === null) {
    return (
      <Card size="sm" aria-busy="true">
        {header}
        <CardContent className="space-y-2">
          <span className="sr-only">Loading environment</span>
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-3/4" />
        </CardContent>
      </Card>
    );
  }

  return (
    <Card size="sm" data-testid="project-env-editor">
      {header}
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button
            variant="outline"
            size="sm"
            className="max-md:h-11"
            onClick={toggleAll}
            aria-pressed={revealed}
            data-testid="project-env-reveal"
          >
            {revealed ? <EyeOff size={14} aria-hidden /> : <Eye size={14} aria-hidden />}
            {revealed ? "Hide values" : "Show values"}
          </Button>
          <Button variant="outline" size="sm" className="max-md:h-11" onClick={add} data-testid="project-env-add">
            <Plus size={14} aria-hidden />
            Add variable
          </Button>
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
              className="rounded-none border-0 py-8"
              action={
                <Button size="sm" className="max-md:h-11" onClick={add} data-testid="project-env-empty-add">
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
                  <li key={r.id} data-testid={`project-env-row-${r.key || "new"}`} className={`${ROW_GRID} px-3 py-2`}>
                    <Input
                      value={r.key}
                      onChange={(e) => update(r.id, { key: e.target.value })}
                      onPaste={(e) => onKeyPaste(e, i)}
                      placeholder="KEY"
                      title={r.key || undefined}
                      className="col-start-1 row-start-1 h-8 font-mono text-xs md:text-xs max-md:h-11"
                      aria-label={`Variable ${i + 1} key`}
                      aria-invalid={err !== undefined || undefined}
                      aria-describedby={err ? `project-env-err-${r.id}` : undefined}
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
                      className="col-start-2 row-start-1 text-muted-foreground hover:text-foreground sm:col-start-3 max-md:size-11"
                      aria-label={`Remove ${r.key || "variable"}`}
                      onClick={() => remove(r.id)}
                    >
                      <Trash size={14} aria-hidden />
                    </Button>
                    {err ? (
                      <p id={`project-env-err-${r.id}`} className="col-span-full text-xs text-destructive">
                        {err}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </CardContent>
      <CardFooter className="flex-col items-stretch gap-2 sm:flex-row sm:items-center">
        <div className="flex min-w-0 flex-1 items-center gap-1">
          {envPath ? (
            <>
              <code
                className="truncate font-mono text-xs text-muted-foreground"
                title={envPath}
                data-testid="project-env-path"
                data-context-copy={envPath}
                data-context-copy-label="Copy .env path"
              >
                {envPath}
              </code>
              <CopyButton value={envPath} label="Copy .env path" />
            </>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {dirty ? <span className="text-xs text-muted-foreground">Unsaved changes</span> : null}
          {redeployStackId ? (
            <Button
              variant="outline"
              className="max-md:h-11"
              onClick={() => void onSaveAndRedeploy()}
              disabled={busy !== null}
              data-testid="project-env-redeploy"
            >
              {busy === "redeploy" ? <Spinner /> : null}
              {dirty ? "Save and redeploy" : "Redeploy"}
            </Button>
          ) : null}
          <Button
            className="max-md:h-11"
            onClick={() => void onSave()}
            disabled={busy !== null || !dirty}
            data-testid="project-env-save"
          >
            {busy === "save" ? <Spinner /> : null}
            Save
          </Button>
        </div>
      </CardFooter>
    </Card>
  );
}
