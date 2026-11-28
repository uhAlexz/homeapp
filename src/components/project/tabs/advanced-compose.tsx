"use client";

import { EditorView } from "@uiw/react-codemirror";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Check, Warning } from "@/components/icons";
import { ComposeEditor, lineFromMessage } from "@/components/project/compose-editor";
import { CopyButton, Spinner } from "@/components/projects/parts";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch, useBeforeUnload } from "@/lib/api-client";
import { parseCompose } from "@/lib/compose/parse";
import type { ProjectDetail, StackCompose, ComposeValidation } from "@/lib/stacks/service";
import { ErrorPanel, errorInfo, toastApiError, type ApiErrorInfo } from "./tab-shared";

type StackItem = ProjectDetail["stacks"][number];

/** Any ${VAR} resolves to a placeholder so unset variables don't look like errors. */
const ANY_ENV = new Proxy({} as Record<string, string | undefined>, {
  get: (_t, key) => (typeof key === "string" ? "value" : undefined),
});

/** Client-side mirror of validateComposeText (structure + line numbers; the server re-validates on save). */
export function validateComposeClient(content: string): ComposeValidation {
  if (new Blob([content]).size > 1_000_000) {
    return { ok: false, error: { code: "invalid_compose", message: "The compose file is larger than 1 MB." } };
  }
  const res = parseCompose(content, { env: ANY_ENV });
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true, services: res.model.services, volumes: res.model.volumes };
}

/** Move the CodeMirror cursor to `line` (1-based) inside `root`; falls back to a textarea. */
function jumpToLine(root: HTMLElement | null, line: number) {
  if (!root) return;
  const editorEl = root.querySelector<HTMLElement>(".cm-editor");
  const view = editorEl ? EditorView.findFromDOM(editorEl) : null;
  if (view) {
    const doc = view.state.doc;
    const target = doc.line(Math.max(1, Math.min(line, doc.lines)));
    view.dispatch({ selection: { anchor: target.from, head: target.to }, scrollIntoView: true });
    view.focus();
    return;
  }
  const textarea = root.querySelector("textarea");
  if (textarea) {
    const lines = textarea.value.split("\n");
    const start = lines.slice(0, Math.max(0, line - 1)).reduce((n, l) => n + l.length + 1, 0);
    textarea.focus();
    textarea.setSelectionRange(start, start + (lines[line - 1]?.length ?? 0));
  }
}

function sourceNote(stack: StackItem, path: string | null): string | null {
  if (!path) return null;
  if (stack.source === "local") return "Edits change the file on disk. Home keeps the previous version next to it as a .bak file.";
  if (stack.source === "git") return "This file comes from Git. The next Git deploy replaces edits made here; commit them to the repository instead.";
  return "Stored in Home's data folder. The previous version is kept as compose.yaml.bak.";
}

export function ComposeCard({
  stack,
  headerExtra,
  onDirtyChange,
  onRedeployed,
}: {
  stack: StackItem;
  headerExtra?: ReactNode;
  onDirtyChange?: (dirty: boolean) => void;
  onRedeployed?: () => void;
}) {
  const [loaded, setLoaded] = useState<StackCompose | null>(null);
  const [loadError, setLoadError] = useState<ApiErrorInfo | null>(null);
  const [value, setValue] = useState("");
  const [saved, setSaved] = useState("");
  const [validation, setValidation] = useState<ComposeValidation | null>(null);
  const [serverError, setServerError] = useState<ApiErrorInfo | null>(null);
  const [busy, setBusy] = useState<"save" | "redeploy" | null>(null);
  const editorRoot = useRef<HTMLDivElement>(null);
  const endpoint = `/api/stacks/${encodeURIComponent(stack.id)}/compose`;

  const load = useCallback(async () => {
    const out = await apiFetch<StackCompose>(endpoint);
    if (!out.ok) {
      setLoadError(errorInfo(out));
      return;
    }
    setLoaded(out.data);
    setValue(out.data.content);
    setSaved(out.data.content);
    setValidation(out.data.validation);
    setLoadError(null);
  }, [endpoint]);

  useEffect(() => {
    void Promise.resolve().then(load);
  }, [load]);

  // Live validation, debounced.
  useEffect(() => {
    if (!loaded) return;
    const t = window.setTimeout(
      () => setValidation(value === saved ? loaded.validation : validateComposeClient(value)),
      value === saved ? 0 : 300,
    );
    return () => window.clearTimeout(t);
  }, [value, saved, loaded]);

  const dirty = loaded !== null && value !== saved;
  useBeforeUnload(dirty);
  const reportRef = useRef(onDirtyChange);
  useEffect(() => {
    reportRef.current = onDirtyChange;
  });
  useEffect(() => {
    reportRef.current?.(dirty);
  }, [dirty]);
  useEffect(() => () => reportRef.current?.(false), []);

  const fileMissing = !loaded?.path || loaded.validation.error?.code === "file_missing";
  const readOnly = fileMissing && saved === "";
  const valid = validation?.ok !== false;
  const note = useMemo(() => (loaded ? sourceNote(stack, loaded.path) : null), [loaded, stack]);

  async function save(): Promise<boolean> {
    setServerError(null);
    const out = await apiFetch<StackCompose>(endpoint, { method: "PUT", json: { content: value } });
    if (!out.ok) {
      if (out.status !== 401) setServerError(errorInfo(out));
      toastApiError(out, "Couldn't save the compose file.");
      return false;
    }
    setLoaded(out.data);
    setSaved(out.data.content);
    setValue(out.data.content);
    setValidation(out.data.validation);
    return true;
  }

  async function onSave() {
    if (busy || !dirty) return;
    setBusy("save");
    const ok = await save();
    setBusy(null);
    if (ok) toast.success("Compose file saved", { description: "Redeploy the stack to apply the changes." });
  }

  async function onSaveAndRedeploy() {
    if (busy) return;
    setBusy("redeploy");
    const wasDirty = dirty;
    if (wasDirty && !(await save())) {
      setBusy(null);
      return;
    }
    const out = await apiFetch(`/api/stacks/${encodeURIComponent(stack.id)}/actions`, { json: { action: "redeploy" } });
    setBusy(null);
    if (!out.ok) {
      toastApiError(out, wasDirty ? "Saved, but couldn't start the redeploy." : "Couldn't start the redeploy.");
      return;
    }
    toast.success(wasDirty ? "Compose file saved. Redeploying" : "Redeploying", {
      description: "Follow progress in the Deployments tab.",
    });
    onRedeployed?.();
  }

  const header = (
    <CardHeader className="border-b">
      <CardTitle>Compose file</CardTitle>
      <CardDescription>
        Edit the stack&apos;s <code className="font-mono text-xs">compose.yaml</code>. Saving validates the file; redeploy to apply it.
      </CardDescription>
      {headerExtra ? <CardAction>{headerExtra}</CardAction> : null}
    </CardHeader>
  );

  if (loadError) {
    return (
      <Card size="sm">
        {header}
        <CardContent>
          <ErrorPanel title="Couldn't load the compose file" error={loadError} onRetry={() => void load()} />
        </CardContent>
      </Card>
    );
  }
  if (!loaded) {
    return (
      <Card size="sm" aria-busy="true">
        {header}
        <CardContent className="space-y-2">
          <span className="sr-only">Loading compose file</span>
          <Skeleton className="h-72 w-full" />
        </CardContent>
      </Card>
    );
  }

  if (readOnly) {
    return (
      <Card size="sm">
        {header}
        <CardContent>
          <ErrorPanel
            title="Nothing to edit"
            error={{
              message: loaded.validation.error?.message ?? "This stack has no compose file.",
              hint: loaded.validation.error?.hint ?? "Point the stack at its compose file to edit it here.",
              status: 404,
            }}
            onRetry={() => void load()}
          />
        </CardContent>
      </Card>
    );
  }

  const error = serverError
    ? { message: serverError.message, hint: serverError.hint, line: lineFromMessage(serverError.message) }
    : validation && !validation.ok && validation.error
      ? {
          message: validation.error.message,
          hint: validation.error.hint,
          line: validation.error.line ?? lineFromMessage(validation.error.message),
        }
      : null;

  return (
    <Card size="sm" data-testid="compose-card">
      {header}
      <CardContent className="space-y-3">
        {loaded.path ? (
          <div className="flex min-w-0 items-center gap-1">
            <code
              className="truncate font-mono text-xs text-muted-foreground"
              title={loaded.path}
              data-testid="compose-path"
              data-context-copy={loaded.path}
              data-context-copy-label="Copy compose file path"
            >
              {loaded.path}
            </code>
            <CopyButton value={loaded.path} label="Copy compose file path" />
          </div>
        ) : null}
        {note ? (
          <p
            className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-sm ${
              stack.source === "local" || stack.source === "git"
                ? "border-status-warning/40 bg-status-warning/10 text-foreground"
                : "border-border text-muted-foreground"
            }`}
            data-testid="compose-source-note"
          >
            {stack.source === "local" || stack.source === "git" ? (
              <Warning size={16} aria-hidden className="mt-0.5 shrink-0 text-status-warning" />
            ) : null}
            <span>{note}</span>
          </p>
        ) : null}

        <div ref={editorRoot} data-context-menu="native">
          <ComposeEditor
            value={value}
            onChange={(next: string) => {
              setValue(next);
              if (serverError) setServerError(null);
            }}
            validation={
              serverError
                ? { ok: false, error: { message: serverError.message, hint: serverError.hint, code: serverError.code } }
                : (validation ?? undefined)
            }
            summary={false}
            height="28rem"
            ariaLabel={`Compose file of ${stack.name}`}
            data-testid="compose-editor"
          />
        </div>

        <div data-testid="compose-validation" aria-live="polite" className="rounded-lg border border-border px-3 py-2 text-sm">
          {error ? (
            <div className="flex items-start gap-2" data-state="invalid">
              <Warning size={16} aria-hidden className="mt-0.5 shrink-0 text-destructive" />
              <div className="min-w-0 space-y-0.5">
                <p className="break-words text-destructive">
                  {error.line ? (
                    <button
                      type="button"
                      className="mr-1.5 rounded font-mono text-xs underline underline-offset-2 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                      onClick={() => jumpToLine(editorRoot.current, error.line!)}
                      data-testid="compose-validation-line"
                    >
                      Line {error.line}
                    </button>
                  ) : null}
                  {error.message}
                </p>
                {error.hint ? <p className="text-muted-foreground">{error.hint}</p> : null}
              </div>
            </div>
          ) : (
            <div className="flex items-start gap-2" data-state="valid">
              <Check size={16} aria-hidden className="mt-0.5 shrink-0 text-status-running" />
              <p className="min-w-0 text-muted-foreground">
                Valid compose file.{" "}
                {validation?.services?.length
                  ? `${validation.services.length} ${validation.services.length === 1 ? "service" : "services"}: ${validation.services.map((s) => s.name).join(", ")}.`
                  : null}
                {validation?.volumes?.length ? ` Volumes: ${validation.volumes.join(", ")}.` : null}
              </p>
            </div>
          )}
        </div>
      </CardContent>
      <CardFooter className="flex-col items-stretch gap-2 sm:flex-row sm:items-center sm:justify-end">
        {dirty ? <span className="text-xs text-muted-foreground sm:mr-auto">Unsaved changes</span> : null}
        {dirty ? (
          <Button
            variant="ghost"
            className="max-md:h-11"
            onClick={() => {
              setValue(saved);
              setValidation(loaded.validation);
              setServerError(null);
            }}
            disabled={busy !== null}
          >
            Discard
          </Button>
        ) : null}
        <Button
          variant="outline"
          className="max-md:h-11"
          onClick={() => void onSaveAndRedeploy()}
          disabled={busy !== null || (dirty && !valid)}
          data-testid="compose-save-redeploy"
        >
          {busy === "redeploy" ? <Spinner /> : null}
          {dirty ? "Save and redeploy" : "Redeploy"}
        </Button>
        <Button
          className="max-md:h-11"
          onClick={() => void onSave()}
          disabled={busy !== null || !dirty || !valid}
          data-testid="compose-save"
        >
          {busy === "save" ? <Spinner /> : null}
          Save
        </Button>
      </CardFooter>
    </Card>
  );
}
