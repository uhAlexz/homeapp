"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Environment, Eye, EyeOff, Plus, Trash } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { CopyButton, EmptyState, FormError, Spinner } from "./parts";
import { OFFLINE_MESSAGE } from "./shared";

interface EnvVar {
  key: string;
  value: string;
}

interface EnvResponse {
  vars: EnvVar[];
  path: string;
}

// Mirrors validateEnvKey in src/lib/projects/env-file.ts (kept client-safe:
// that module imports node:fs and can't ship to the browser).
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

const ROW_GRID =
  "grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-1.5 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto] sm:items-start";

function errorMessage(data: unknown, status: number): string {
  return data && typeof data === "object" && "error" in data && typeof data.error === "string"
    ? data.error
    : `Request failed (${status}).`;
}

export function EnvEditor({ projectId }: { projectId: string }) {
  const [vars, setVars] = useState<EnvVar[] | null>(null);
  const [saved, setSaved] = useState<string>("[]");
  const [envPath, setEnvPath] = useState<string | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [rowErrors, setRowErrors] = useState<Record<number, string>>({});
  const [focusIndex, setFocusIndex] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/projects/${projectId}/env`, { cache: "no-store" });
      const data: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        setError(errorMessage(data, res.status));
        return;
      }
      const env = data as EnvResponse;
      setVars(env.vars);
      setSaved(JSON.stringify(env.vars));
      setEnvPath(env.path);
      setError(null);
    } catch {
      setError(OFFLINE_MESSAGE);
    }
  }, [projectId]);

  useEffect(() => {
    void Promise.resolve().then(load);
  }, [load]);

  const dirty = vars !== null && JSON.stringify(vars) !== saved;

  function update(index: number, patch: Partial<EnvVar>) {
    setVars((prev) => (prev ? prev.map((v, i) => (i === index ? { ...v, ...patch } : v)) : prev));
    if (rowErrors[index] !== undefined) {
      setRowErrors((prev) => {
        const next = { ...prev };
        delete next[index];
        return next;
      });
    }
  }

  function remove(index: number) {
    setVars((prev) => (prev ? prev.filter((_, j) => j !== index) : prev));
    setRowErrors({});
  }

  function add() {
    setFocusIndex(vars?.length ?? 0);
    setVars((prev) => [...(prev ?? []), { key: "", value: "" }]);
  }

  function validate(): string | null {
    if (!vars) return "Nothing to save.";
    const seen = new Set<string>();
    const errs: Record<number, string> = {};
    for (let i = 0; i < vars.length; i++) {
      const key = vars[i].key.trim();
      if (!key) {
        errs[i] = "Key is required.";
        continue;
      }
      if (!KEY_RE.test(key)) {
        errs[i] = "Use letters, numbers and underscores; start with a letter or underscore.";
        continue;
      }
      if (seen.has(key)) {
        errs[i] = "Duplicate key.";
        continue;
      }
      seen.add(key);
    }
    setRowErrors(errs);
    return Object.keys(errs).length > 0 ? "Fix the highlighted variables first." : null;
  }

  async function save() {
    if (!vars) return;
    const problem = validate();
    if (problem) {
      toast.error(problem);
      return;
    }
    setSaving(true);
    try {
      const out = await fetch(`/api/projects/${projectId}/env`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ vars: vars.map((v) => ({ key: v.key.trim(), value: v.value })) }),
      });
      const data: unknown = await out.json().catch(() => null);
      if (out.ok) {
        const env = data as EnvResponse;
        setVars(env.vars);
        setSaved(JSON.stringify(env.vars));
        setEnvPath(env.path);
        toast.success("Environment saved");
      } else {
        toast.error(errorMessage(data, out.status));
      }
    } catch {
      toast.error(OFFLINE_MESSAGE);
    } finally {
      setSaving(false);
    }
  }

  if (error) {
    return <FormError>{error}</FormError>;
  }
  if (vars === null) {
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
          .
        </p>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 max-md:h-11"
            onClick={() => setRevealed((v) => !v)}
            aria-pressed={revealed}
          >
            {revealed ? <EyeOff size={14} aria-hidden /> : <Eye size={14} aria-hidden />}
            {revealed ? "Hide values" : "Show values"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 max-md:h-11"
            onClick={add}
          >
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

        {vars.length === 0 ? (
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
            {vars.map((v, i) => {
              const err = rowErrors[i];
              return (
                <li
                  key={i}
                  data-testid={`env-row-${v.key || "new"}`}
                  className={`${ROW_GRID} px-3 py-2`}
                >
                  <Input
                    value={v.key}
                    onChange={(e) => update(i, { key: e.target.value })}
                    placeholder="KEY"
                    title={v.key || undefined}
                    className="col-start-1 row-start-1 h-8 font-mono text-xs md:text-xs max-md:h-11"
                    aria-label={`Variable ${i + 1} key`}
                    aria-invalid={err !== undefined || undefined}
                    aria-describedby={err ? `env-err-${i}` : undefined}
                    autoComplete="off"
                    spellCheck={false}
                    autoFocus={focusIndex === i}
                  />
                  <Input
                    value={v.value}
                    onChange={(e) => update(i, { value: e.target.value })}
                    placeholder="value"
                    type={revealed ? "text" : "password"}
                    className="col-span-2 row-start-2 h-8 font-mono text-xs md:text-xs sm:col-span-1 sm:col-start-2 sm:row-start-1 max-md:h-11"
                    aria-label={`Variable ${i + 1} value`}
                    autoComplete="off"
                    spellCheck={false}
                    data-1p-ignore=""
                    data-lpignore="true"
                  />
                  <Button
                    variant="ghost"
                    size="icon"
                    className="col-start-2 row-start-1 size-8 text-muted-foreground hover:text-foreground sm:col-start-3 max-md:size-11"
                    aria-label={`Remove ${v.key || "variable"}`}
                    onClick={() => remove(i)}
                  >
                    <Trash size={14} aria-hidden />
                  </Button>
                  {err ? (
                    <p id={`env-err-${i}`} className="col-span-full text-xs text-destructive">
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
              disabled={saving}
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
