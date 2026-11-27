"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Eye, EyeOff, Loader2, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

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

export function EnvEditor({ projectId }: { projectId: string }) {
  const [vars, setVars] = useState<EnvVar[] | null>(null);
  const [envPath, setEnvPath] = useState<string | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [rowErrors, setRowErrors] = useState<Record<number, string>>({});

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/projects/${projectId}/env`, { cache: "no-store" });
      const data: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const msg =
          data && typeof data === "object" && "error" in data && typeof data.error === "string"
            ? data.error
            : `Request failed (${res.status}).`;
        setError(msg);
        return;
      }
      const env = data as EnvResponse;
      setVars(env.vars);
      setEnvPath(env.path);
      setError(null);
    } catch {
      setError("Couldn't reach Home. Check your connection and try again.");
    }
  }, [projectId]);

  useEffect(() => {
    void Promise.resolve().then(load);
  }, [load]);

  function update(index: number, patch: Partial<EnvVar>) {
    setVars((prev) =>
      prev ? prev.map((v, i) => (i === index ? { ...v, ...patch } : v)) : prev,
    );
  }

  function validate(): string | null {
    if (!vars) return "Nothing to save.";
    const seen = new Set<string>();
    const errs: Record<number, string> = {};
    for (let i = 0; i < vars.length; i++) {
      const v = vars[i];
      if (!v.key.trim()) {
        errs[i] = "Key is required.";
        continue;
      }
      if (!KEY_RE.test(v.key.trim())) {
        errs[i] = "Use letters, numbers and underscores; start with a letter or underscore.";
        continue;
      }
      const key = v.key.trim();
      if (seen.has(key)) {
        errs[i] = "Duplicate key.";
        continue;
      }
      seen.add(key);
    }
    setRowErrors(errs);
    const first = Object.keys(errs)[0];
    return first !== undefined ? "Fix the highlighted variables first." : null;
  }

  async function save() {
    if (!vars) return;
    const problem = validate();
    if (problem) {
      toast.error(problem);
      return;
    }
    setSaving(true);
    const out = await fetch(`/api/projects/${projectId}/env`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        vars: vars.map((v) => ({ key: v.key.trim(), value: v.value })),
      }),
    });
    const data: unknown = await out.json().catch(() => null);
    setSaving(false);
    if (out.ok) {
      const env = data as EnvResponse;
      setVars(env.vars);
      setEnvPath(env.path);
      toast.success("Environment saved");
    } else {
      const msg =
        data && typeof data === "object" && "error" in data && typeof data.error === "string"
          ? data.error
          : `Request failed (${out.status}).`;
      toast.error(msg);
    }
  }

  if (error) {
    return (
      <div className="rounded-lg border border-status-error/40 bg-card p-4 text-sm text-status-error">
        {error}
      </div>
    );
  }
  if (vars === null) {
    return (
      <div className="flex h-40 items-center justify-center rounded-lg border border-border bg-card/50">
        <Loader2 className="size-5 animate-spin text-muted-foreground" aria-label="Loading environment" />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        Changes apply the next time you run <code className="rounded bg-muted px-1 py-0.5">docker compose up -d</code>.
      </p>

      <div className="overflow-hidden rounded-xl border border-border">
        <div className="hidden grid-cols-[minmax(10rem,2fr)_minmax(0,3fr)_auto] items-center gap-2 border-b border-border bg-card/60 px-3 py-2 text-xs text-muted-foreground sm:grid">
          <span>Key</span>
          <span>Value</span>
          <span className="w-16 text-right"> </span>
        </div>
        {vars.length === 0 ? (
          <p className="px-3 py-4 text-sm text-muted-foreground">No variables yet.</p>
        ) : (
          vars.map((v, i) => (
            <div
              key={i}
              data-testid={`env-row-${v.key || "new"}`}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-b border-border px-3 py-1.5 last:border-b-0 sm:grid-cols-[minmax(10rem,2fr)_minmax(0,3fr)_auto]"
            >
              <Input
                value={v.key}
                onChange={(e) => update(i, { key: e.target.value })}
                placeholder="KEY"
                title={v.key || undefined}
                className="col-start-1 row-start-1 h-9 text-xs"
                aria-label={`Variable ${i + 1} key`}
                aria-invalid={rowErrors[i] !== undefined}
              />
              <Input
                value={v.value}
                onChange={(e) => update(i, { value: e.target.value })}
                placeholder="value"
                type={revealed ? "text" : "password"}
                className="col-span-2 row-start-2 h-9 text-xs sm:col-span-1 sm:col-start-2 sm:row-start-1"
                aria-label={`Variable ${i + 1} value`}
                autoComplete="off"
              />
              <Button
                variant="ghost"
                size="icon"
                className="size-9"
                aria-label={`Remove ${v.key || "variable"}`}
                onClick={() => setVars((prev) => (prev ? prev.filter((_, j) => j !== i) : prev))}
              >
                <Trash2 className="size-3.5" aria-hidden />
              </Button>
              {rowErrors[i] ? (
                <p className="col-span-full -mt-1 text-xs text-status-error">{rowErrors[i]}</p>
              ) : null}
            </div>
          ))
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          className="h-9 gap-1.5"
          onClick={() => setVars((prev) => [...(prev ?? []), { key: "", value: "" }])}
        >
          <Plus className="size-3.5" aria-hidden />
          Add variable
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="h-9 gap-1.5"
          onClick={() => setRevealed((v) => !v)}
          aria-pressed={revealed}
        >
          {revealed ? <EyeOff className="size-3.5" aria-hidden /> : <Eye className="size-3.5" aria-hidden />}
          {revealed ? "Hide values" : "Show values"}
        </Button>
        <Button
          size="sm"
          className="ml-auto h-9"
          data-testid="env-save"
          onClick={() => void save()}
          disabled={saving}
        >
          {saving ? <Loader2 className="animate-spin" aria-hidden /> : null}
          Save changes
        </Button>
      </div>

      {envPath ? (
        <p className="truncate text-xs text-muted-foreground" title={envPath}>
          {envPath}
        </p>
      ) : null}
    </div>
  );
}
