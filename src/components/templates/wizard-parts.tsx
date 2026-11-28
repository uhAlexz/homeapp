"use client";

import { useId, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { AppIcon } from "@/components/app-icon";
import { Check, Eye, EyeOff, Restart, Warning } from "@/components/icons";
import { ActionTooltip } from "@/components/projects/parts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { AccessPoint } from "./compose-ports";
import { diffHunks, lineDiff, regenerateLike, testIdPart, type TemplateEnvVar, type TemplateMount } from "./shared";

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

export type StepId = 1 | 2 | 3 | 4;

export const STEPS: readonly { id: StepId; title: string; description: string }[] = [
  { id: 1, title: "Basics", description: "Name the project and the stack." },
  { id: 2, title: "Access", description: "Choose how you reach each service from your network." },
  { id: 3, title: "Configuration", description: "Check the environment variables and config files." },
  { id: 4, title: "Review", description: "Check everything, then deploy." },
];

/** Segmented progress bar with step labels. Steps up to `reached` are clickable. */
export function Stepper({
  step,
  reached,
  invalid,
  onSelect,
}: {
  step: StepId;
  reached: StepId;
  /** Steps that currently have errors. */
  invalid: ReadonlySet<StepId>;
  onSelect: (step: StepId) => void;
}) {
  return (
    <nav aria-label="Setup steps">
      <ol className="grid grid-cols-4 gap-2">
        {STEPS.map((s) => {
          const current = s.id === step;
          const done = s.id < step;
          const enabled = s.id <= reached && !current;
          const bad = invalid.has(s.id) && s.id <= reached;
          return (
            <li key={s.id} className="min-w-0">
              <button
                type="button"
                data-testid={`wizard-stepper-${s.id}`}
                aria-current={current ? "step" : undefined}
                disabled={!enabled}
                onClick={() => onSelect(s.id)}
                className={cn(
                  "group flex w-full min-w-0 flex-col gap-2 rounded-md pt-1 pb-1.5 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-default max-md:min-h-11",
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "h-1 w-full rounded-full transition-colors duration-200 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none",
                    bad ? "bg-status-error" : s.id <= step ? "bg-foreground" : "bg-muted",
                  )}
                />
                <span
                  className={cn(
                    "flex min-w-0 items-center gap-1.5 text-xs",
                    current ? "font-medium text-foreground" : "text-muted-foreground",
                    enabled && "group-hover:text-foreground",
                  )}
                >
                  <span className="tabular-nums max-sm:hidden">{s.id}</span>
                  <span className="truncate">{s.title}</span>
                  {done && !bad ? <Check size={12} aria-hidden className="shrink-0 max-sm:hidden" /> : null}
                  {bad ? <Warning size={12} aria-hidden className="shrink-0 text-status-error" /> : null}
                  <span className="sr-only">
                    {current ? " (current step)" : done ? " (done)" : ""}
                    {bad ? " (needs attention)" : ""}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

// ---------------------------------------------------------------------------
// Form bits
// ---------------------------------------------------------------------------

export function FieldError({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <p id={id} className="flex items-start gap-1.5 text-xs text-destructive">
      <Warning size={12} aria-hidden className="mt-0.5 shrink-0" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

export function FieldHint({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <p id={id} className="text-xs text-muted-foreground">
      {children}
    </p>
  );
}

/** Error banner with the server's hint underneath (UX primitives: what happened + next step). */
export function ErrorNotice({ message, hint, action }: { message: string; hint?: string; action?: ReactNode }) {
  return (
    <div
      role="alert"
      tabIndex={-1}
      data-testid="wizard-error"
      className="flex items-start gap-2.5 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2.5 text-sm outline-none"
    >
      <Warning size={16} aria-hidden className="mt-0.5 shrink-0 text-destructive" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="break-words text-destructive">{message}</p>
        {hint ? <p className="text-muted-foreground">{hint}</p> : null}
        {action ? <div className="pt-1">{action}</div> : null}
      </div>
    </div>
  );
}

export function Notice({ children, tone = "default" }: { children: ReactNode; tone?: "default" | "warning" }) {
  return (
    <div
      role="status"
      className={cn(
        "flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-sm text-muted-foreground",
        tone === "warning" ? "border-status-warning/40 bg-status-warning/5" : "border-border bg-card",
      )}
    >
      <Warning
        size={16}
        aria-hidden
        className={cn("mt-0.5 shrink-0", tone === "warning" ? "text-status-warning" : "text-muted-foreground")}
      />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/** Browser hostname (for "Opens at http://host:port"); a placeholder during SSR. */
export function useHostname(): string {
  return useSyncExternalStore(
    () => () => {},
    () => window.location.hostname,
    () => "your-server",
  );
}

// ---------------------------------------------------------------------------
// Access
// ---------------------------------------------------------------------------

export type AccessMode = "host" | "none";

export interface AccessChoice {
  mode: AccessMode;
  port: string;
}

export function portTestId(p: Pick<AccessPoint, "service" | "target" | "protocol">): string {
  return `wizard-port-${testIdPart(p.service)}-${p.target}${p.protocol === "udp" ? "-udp" : ""}`;
}

export function AccessRow({
  point: p,
  image,
  choice,
  error,
  suggestion,
  hostname,
  onChange,
}: {
  point: AccessPoint;
  image: string | null;
  choice: AccessChoice;
  error: string | null;
  /** A free port to offer when the typed one doesn't work. */
  suggestion: number | null;
  hostname: string;
  onChange: (next: AccessChoice) => void;
}) {
  const id = useId();
  const inputId = `${id}-port`;
  const msgId = `${id}-msg`;
  const groupLabel = `How to reach ${p.service} on port ${p.target}`;
  const scheme = p.target === 443 || p.target === 8443 ? "https" : "http";

  return (
    <li className="space-y-3 rounded-xl border border-border bg-card p-4" data-testid={`wizard-access-${p.id}`}>
      <div className="flex min-w-0 items-start gap-3">
        <AppIcon image={image ?? p.service} name={p.service} size="sm" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-foreground">
            {p.service}
            {p.http ? <span className="font-normal text-muted-foreground"> web interface</span> : null}
          </p>
          <p className="text-xs text-muted-foreground">
            Container port <span className="font-mono text-foreground">{p.target}/{p.protocol}</span>
            {p.published ? <>, published on {p.published} by the template</> : null}
          </p>
        </div>
      </div>

      {p.hostNetwork ? (
        <FieldHint>
          Uses host networking, so it&rsquo;s reachable on port <span className="font-mono">{p.target}</span> of this
          server as is.
        </FieldHint>
      ) : (
        <>
          <ToggleGroup
            type="single"
            variant="outline"
            spacing={1.5}
            value={choice.mode}
            onValueChange={(v) => {
              if (v === "host" || v === "none") onChange({ ...choice, mode: v });
            }}
            aria-label={groupLabel}
            className="grid w-full grid-cols-3 sm:flex sm:w-fit"
          >
            <ToggleGroupItem value="host" className="px-3 max-md:h-11">
              Host port
            </ToggleGroupItem>
            <ActionTooltip reason="Coming soon: Cloudflare Tunnel, Tailscale Serve and custom domains.">
              {(describedBy) => (
                <ToggleGroupItem
                  value="domain"
                  disabled
                  aria-describedby={describedBy}
                  className="w-full px-3 max-md:h-11 sm:w-auto"
                >
                  Domain
                </ToggleGroupItem>
              )}
            </ActionTooltip>
            <ToggleGroupItem value="none" className="px-3 max-md:h-11">
              Don&rsquo;t publish
            </ToggleGroupItem>
          </ToggleGroup>

          {choice.mode === "host" ? (
            <div className="space-y-1.5">
              <Label htmlFor={inputId} className="text-xs text-muted-foreground">
                Host port
              </Label>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id={inputId}
                  data-testid={portTestId(p)}
                  value={choice.port}
                  onChange={(e) => onChange({ ...choice, port: e.target.value.replace(/[^\d]/g, "").slice(0, 5) })}
                  inputMode="numeric"
                  autoComplete="off"
                  aria-invalid={error ? true : undefined}
                  aria-describedby={msgId}
                  className="h-9 w-28 font-mono tabular-nums max-md:h-11"
                />
                {error && suggestion ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="max-md:h-10"
                    onClick={() => onChange({ ...choice, port: String(suggestion) })}
                  >
                    Use {suggestion}
                  </Button>
                ) : null}
              </div>
              {error ? (
                <FieldError id={msgId}>{error}</FieldError>
              ) : (
                <FieldHint id={msgId}>
                  Opens at{" "}
                  <span className="font-mono text-foreground">
                    {scheme}://{hostname}:{choice.port}
                  </span>
                </FieldHint>
              )}
            </div>
          ) : (
            <FieldHint>Only the other containers of this stack can reach it. You can publish it later.</FieldHint>
          )}
        </>
      )}
    </li>
  );
}

// ---------------------------------------------------------------------------
// Environment
// ---------------------------------------------------------------------------

export function EnvRow({
  row,
  revealed,
  onReveal,
  onChange,
  onRegenerate,
}: {
  row: TemplateEnvVar;
  revealed: boolean;
  onReveal: () => void;
  onChange: (value: string) => void;
  onRegenerate: () => void;
}) {
  const id = useId();
  const masked = row.secret && !revealed;
  const canRegenerate = row.generated && regenerateLike(row.value) !== null;
  const empty = row.value.trim() === "";
  return (
    <li className="grid gap-1.5 py-3 sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)] sm:items-start sm:gap-4">
      <div className="min-w-0 space-y-1 sm:pt-2">
        <Label htmlFor={id} className="block font-mono text-xs break-all text-foreground">
          {row.key}
        </Label>
        <div className="flex flex-wrap gap-1">
          {row.generated ? (
            <Badge variant="secondary" className="font-normal">
              Generated
            </Badge>
          ) : null}
          {row.secret ? (
            <Badge variant="outline" className="font-normal text-muted-foreground">
              Secret
            </Badge>
          ) : null}
          {empty ? (
            <Badge variant="outline" className="border-status-warning/50 font-normal text-status-warning">
              Empty
            </Badge>
          ) : null}
        </div>
      </div>
      <div className="min-w-0 space-y-1">
        <InputGroup className={cn("h-9 max-md:h-11", empty && "border-status-warning/60")}>
          <InputGroupInput
            id={id}
            data-testid={`wizard-env-${row.key}`}
            type={masked ? "password" : "text"}
            value={row.value}
            onChange={(e) => onChange(e.target.value)}
            autoComplete={row.secret ? "new-password" : "off"}
            spellCheck={false}
            data-1p-ignore=""
            data-lpignore="true"
            className="font-mono text-xs"
            aria-describedby={empty ? `${id}-empty` : undefined}
          />
          {row.secret || canRegenerate ? (
            <InputGroupAddon align="inline-end">
              {row.secret ? (
                <InputGroupButton
                  size="icon-xs"
                  aria-label={revealed ? `Hide ${row.key}` : `Show ${row.key}`}
                  aria-pressed={revealed}
                  onClick={onReveal}
                  className="max-md:size-9"
                >
                  {revealed ? <EyeOff size={14} aria-hidden /> : <Eye size={14} aria-hidden />}
                </InputGroupButton>
              ) : null}
              {canRegenerate ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <InputGroupButton
                      size="icon-xs"
                      aria-label={`Generate a new ${row.key}`}
                      onClick={onRegenerate}
                      data-testid={`wizard-env-regenerate-${row.key}`}
                      className="max-md:size-9"
                    >
                      <Restart size={14} aria-hidden />
                    </InputGroupButton>
                  </TooltipTrigger>
                  <TooltipContent>Generate a new value</TooltipContent>
                </Tooltip>
              ) : null}
            </InputGroupAddon>
          ) : null}
        </InputGroup>
        {empty ? (
          <FieldHint id={`${id}-empty`}>Empty. Set a value if the app needs one.</FieldHint>
        ) : null}
      </div>
    </li>
  );
}

export function MountEditor({
  mount,
  index,
  onChange,
}: {
  mount: TemplateMount;
  index: number;
  onChange: (content: string) => void;
}) {
  const id = useId();
  const lines = mount.content.split("\n").length;
  return (
    <li className="space-y-1.5">
      <Label htmlFor={id} className="font-mono text-xs break-all text-foreground">
        {mount.filePath}
      </Label>
      <Textarea
        id={id}
        data-testid={`wizard-mount-${index}`}
        value={mount.content}
        onChange={(e) => onChange(e.target.value)}
        spellCheck={false}
        autoComplete="off"
        rows={Math.min(Math.max(lines, 4), 14)}
        className="field-sizing-fixed max-h-96 resize-y font-mono text-xs leading-5"
      />
    </li>
  );
}

// ---------------------------------------------------------------------------
// Review
// ---------------------------------------------------------------------------

/** Changed compose lines with two lines of context; empty when nothing changed. */
export function ComposeDiff({ before, after }: { before: string; after: string }) {
  const hunks = useMemo(() => (before === after ? [] : diffHunks(lineDiff(before, after))), [before, after]);
  if (hunks.length === 0) {
    return (
      <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
        No changes. The compose file is deployed as the template ships it.
      </p>
    );
  }
  return (
    <div
      className="overflow-x-auto rounded-lg border border-border bg-card py-2 font-mono text-xs leading-5"
      data-testid="wizard-compose-diff"
      role="region"
      aria-label="Changes to the compose file"
    >
      {hunks.map((l, i) =>
        l === null ? (
          <div key={`gap-${i}`} className="px-3 text-muted-foreground select-none" aria-hidden="true">
            ⋯
          </div>
        ) : (
          <div
            key={i}
            className={cn(
              "flex min-w-max gap-3 px-3 whitespace-pre",
              l.kind === "add" && "bg-status-running/10 text-foreground",
              l.kind === "del" && "bg-status-error/10 text-muted-foreground line-through decoration-status-error/40",
              l.kind === "same" && "text-muted-foreground",
            )}
          >
            <span className="w-4 shrink-0 text-center select-none" aria-hidden="true">
              {l.kind === "add" ? "+" : l.kind === "del" ? "−" : " "}
            </span>
            <span className="sr-only">{l.kind === "add" ? "Added: " : l.kind === "del" ? "Removed: " : ""}</span>
            <span>{l.text || " "}</span>
          </div>
        ),
      )}
    </div>
  );
}

/** Masked value with a reveal toggle, for the review summary. */
export function MaskedValue({ value }: { value: string }) {
  const [shown, setShown] = useState(false);
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      <span className="truncate font-mono text-xs">{shown ? value : "•".repeat(Math.min(Math.max(value.length, 8), 16))}</span>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={shown ? "Hide value" : "Show value"}
        aria-pressed={shown}
        onClick={() => setShown((v) => !v)}
        className="text-muted-foreground"
      >
        {shown ? <EyeOff size={12} aria-hidden /> : <Eye size={12} aria-hidden />}
      </Button>
    </span>
  );
}
