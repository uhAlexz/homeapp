"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { copyText } from "@/components/context-menu";
import { Check, Copy, Environment as KeyIcon, External, Loader, Server, Warning } from "@/components/icons";
import { PasswordInput } from "@/components/password-input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { createIntegration, updateIntegration, verifyCredential, type ApiFailure, type VerifyResponse } from "./api";
import { ProviderLogo } from "./provider-logo";
import {
  PROVIDERS,
  accountDetails,
  accountName,
  avatarUrl,
  connectedMessage,
  normalizeBaseUrl,
  tokenPageFor,
  type IntegrationKind,
  type IntegrationView,
  type ProviderCatalog,
  type ProviderCatalogEntry,
} from "./providers";

const VERIFY_DELAY_MS = 600;
const MIN_TOKEN = 4;

type VerifyState =
  | { status: "idle" }
  | { status: "pending" }
  | { status: "checking" }
  | { status: "ok"; result: Extract<VerifyResponse, { ok: true }> }
  | { status: "error"; failure: ApiFailure };

export interface ConnectDialogProps {
  /** Provider to connect; null closes the dialog. */
  kind: IntegrationKind | null;
  catalog: ProviderCatalog;
  onOpenChange: (open: boolean) => void;
  /** Called with the saved connection (after the success toast). */
  onSaved: (integration: IntegrationView) => void;
  /** Replace the token of this connection instead of creating a new one. */
  existing?: IntegrationView | null;
}

/**
 * Connect flow for one provider: 1) open the provider's token page (pre-filled where possible)
 * with the exact permissions listed, 2) paste the token — it is verified live and Save unlocks
 * only after a successful check. Tailscale offers the server's own Tailscale first (no token).
 */
export function ConnectDialog({ kind, catalog, onOpenChange, onSaved, existing }: ConnectDialogProps) {
  return (
    <Dialog open={kind !== null} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid={kind ? `integration-dialog-${kind}` : undefined}
        className="max-h-[calc(100dvh-2rem)] gap-0 overflow-y-auto p-0 sm:max-w-lg"
      >
        {kind ? (
          <ConnectFlow
            key={`${kind}:${existing?.id ?? "new"}`}
            kind={kind}
            entry={catalog[kind]}
            existing={existing ?? null}
            onSaved={onSaved}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function ConnectFlow({
  kind,
  entry,
  existing,
  onSaved,
}: {
  kind: IntegrationKind;
  entry: ProviderCatalogEntry | undefined;
  existing: IntegrationView | null;
  onSaved: (integration: IntegrationView) => void;
}) {
  const meta = PROVIDERS[kind];
  const ids = useId();
  const tokenId = `${ids}-token`;
  const baseId = `${ids}-base`;
  const statusId = `${ids}-status`;

  const [mode, setMode] = useState<"socket" | "apikey" | null>(
    kind === "tailscale" ? (existing ? "apikey" : null) : "apikey",
  );
  const [baseUrl, setBaseUrl] = useState(existing?.baseUrl ?? "");
  const [showBase, setShowBase] = useState(meta.baseUrl === "required" || Boolean(existing?.baseUrl));
  const [token, setToken] = useState("");
  const [verify, setVerify] = useState<VerifyState>({ status: "idle" });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<ApiFailure | null>(null);

  const timer = useRef<number | null>(null);
  const seq = useRef(0);
  const abort = useRef<AbortController | null>(null);
  const pasted = useRef(false);
  const tokenRef = useRef<HTMLInputElement>(null);

  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
      abort.current?.abort();
    },
    [],
  );

  const baseTouched = baseUrl.trim().length > 0;
  const normalizedBase = normalizeBaseUrl(baseUrl);
  const baseInvalid = showBase && baseTouched && !normalizedBase;
  const baseMissing = meta.baseUrl === "required" && !normalizedBase;
  /** What gets sent: only when the field is in use. */
  const sendBase = showBase && normalizedBase ? normalizedBase : null;
  const tokenPage = tokenPageFor(entry, showBase ? baseUrl : null);

  function cancelPending() {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
    abort.current?.abort();
    abort.current = null;
    seq.current += 1;
  }

  async function runVerify(input: { token?: string; baseUrl: string | null; mode?: "socket" | "apikey" }) {
    cancelPending();
    const id = seq.current;
    const ctrl = new AbortController();
    abort.current = ctrl;
    setVerify({ status: "checking" });
    setSaveError(null);
    const res = await verifyCredential({ kind, ...input }, ctrl.signal);
    if (id !== seq.current) return;
    abort.current = null;
    setVerify(res.ok ? { status: "ok", result: res } : { status: "error", failure: res });
  }

  function scheduleVerify(nextToken: string, nextBase: string, nextShowBase: boolean, delay: number) {
    cancelPending();
    setSaveError(null);
    const t = nextToken.trim();
    const b = normalizeBaseUrl(nextBase);
    const needsBase = meta.baseUrl === "required" || (nextShowBase && nextBase.trim().length > 0);
    if (t.length < MIN_TOKEN || (needsBase && !b)) {
      setVerify({ status: "idle" });
      return;
    }
    const send = nextShowBase && b ? b : null;
    if (delay <= 0) {
      void runVerify({ token: t, baseUrl: send, mode: kind === "tailscale" ? "apikey" : undefined });
      return;
    }
    setVerify({ status: "pending" });
    timer.current = window.setTimeout(() => {
      void runVerify({ token: t, baseUrl: send, mode: kind === "tailscale" ? "apikey" : undefined });
    }, delay);
  }

  function checkSocket() {
    setMode("socket");
    void runVerify({ baseUrl: null, mode: "socket" });
  }

  function chooseApiKey() {
    cancelPending();
    setMode("apikey");
    setVerify({ status: "idle" });
    // Let the field render before focusing it.
    window.setTimeout(() => tokenRef.current?.focus(), 0);
  }

  const canSave = verify.status === "ok" && !saving;

  async function save() {
    if (verify.status !== "ok" || saving) return;
    setSaving(true);
    setSaveError(null);
    const socket = kind === "tailscale" && mode === "socket";
    const res = existing
      ? await updateIntegration(existing.id, {
          token: token.trim(),
          ...(sendBase !== (existing.baseUrl ?? null) ? { baseUrl: sendBase } : {}),
        })
      : await createIntegration({
          kind,
          token: socket ? undefined : token.trim(),
          baseUrl: sendBase,
          mode: kind === "tailscale" ? (socket ? "socket" : "apikey") : undefined,
        });
    setSaving(false);
    if (!res.ok) {
      setSaveError(res);
      return;
    }
    toast.success(existing ? `Saved the new ${meta.label} token` : connectedMessage(res.integration));
    onSaved(res.integration);
  }

  const showTokenFlow = kind !== "tailscale" || mode === "apikey";
  const title = existing ? `Replace the ${meta.label} token` : `Connect ${meta.title}`;

  return (
    <>
      <DialogHeader className="border-b border-border p-5 pr-12">
        <div className="flex items-center gap-3">
          <ProviderLogo kind={kind} size="md" />
          <div className="min-w-0 space-y-1">
            <DialogTitle className="text-base font-semibold">{title}</DialogTitle>
            <DialogDescription>{existing ? `Paste a new token for ${existing.name}.` : meta.blurb}</DialogDescription>
          </div>
        </div>
      </DialogHeader>

      <div className="space-y-6 p-5">
        {kind === "tailscale" && !existing ? (
          <div role="radiogroup" aria-label="How Home connects to Tailscale" className="grid gap-2 sm:grid-cols-2">
            <ModeCard
              selected={mode === "socket"}
              onSelect={checkSocket}
              icon={<Server aria-hidden className="size-4" />}
              title="Use this server's Tailscale"
              body="One click, no token. Home asks Tailscale on this machine."
              testId="integration-tailscale-socket"
            />
            <ModeCard
              selected={mode === "apikey"}
              onSelect={chooseApiKey}
              icon={<KeyIcon aria-hidden className="size-4" />}
              title="Use an API key"
              body="For when Tailscale isn't installed on this server."
              testId="integration-tailscale-apikey"
            />
          </div>
        ) : null}

        {kind === "tailscale" && mode === "socket" ? (
          <StatusLine id={statusId} kind={kind} state={verify} tokenPage={null} onRetry={checkSocket} />
        ) : null}

        {showTokenFlow ? (
          <>
            <StepBlock n={1} title="Create a token" done={verify.status === "ok"}>
              {meta.baseUrl !== "none" ? (
                meta.baseUrl === "optional" && !showBase ? (
                  <button
                    type="button"
                    className="text-sm text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 rounded-sm"
                    onClick={() => setShowBase(true)}
                  >
                    {meta.selfHostedLabel}
                  </button>
                ) : (
                  <div className="space-y-2">
                    <Label htmlFor={baseId}>Server URL</Label>
                    <Input
                      id={baseId}
                      inputMode="url"
                      autoComplete="url"
                      autoCapitalize="none"
                      spellCheck={false}
                      placeholder={meta.baseUrlPlaceholder}
                      value={baseUrl}
                      className="h-11 md:h-9"
                      aria-invalid={
                        baseInvalid || (verify.status === "error" && verify.failure.field === "baseUrl") ? true : undefined
                      }
                      aria-describedby={`${baseId}-note`}
                      onChange={(e) => {
                        setBaseUrl(e.target.value);
                        if (token.trim()) scheduleVerify(token, e.target.value, true, VERIFY_DELAY_MS);
                      }}
                    />
                    <p id={`${baseId}-note`} className={cn("text-xs", baseInvalid ? "text-destructive" : "text-muted-foreground")}>
                      {baseInvalid
                        ? `That doesn't look like a web address. Use the address you open in the browser, e.g. ${meta.baseUrlPlaceholder}.`
                        : `The address you open in the browser, e.g. ${meta.baseUrlPlaceholder}.`}
                    </p>
                  </div>
                )
              ) : null}

              {tokenPage ? (
                <Button asChild size="lg" className="h-11 w-full gap-2 text-[15px] active:scale-[0.97] md:h-10 md:text-sm">
                  <a href={tokenPage} target="_blank" rel="noopener noreferrer" data-testid="integration-open-token-page">
                    Open {meta.label} to create a token
                    <External aria-hidden className="size-4" />
                  </a>
                </Button>
              ) : (
                <div className="space-y-1.5">
                  <Button type="button" size="lg" disabled className="h-11 w-full md:h-10">
                    Open {meta.label} to create a token
                  </Button>
                  <p className="text-xs text-muted-foreground">
                    {baseMissing ? "Enter your server URL first so Home can open the right page." : "Enter a valid server URL first."}
                  </p>
                </div>
              )}

              <p className="text-sm text-muted-foreground">{meta.tokenSteps}</p>
              {entry && entry.permissions.length > 0 ? (
                <PermissionList entry={entry} />
              ) : null}
            </StepBlock>

            <StepBlock n={2} title="Paste it" done={verify.status === "ok"}>
              <div className="space-y-2">
                <Label htmlFor={tokenId}>{meta.tokenLabel}</Label>
                <PasswordInput
                  ref={tokenRef}
                  id={tokenId}
                  name={`${kind}-token`}
                  data-testid="integration-token-input"
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  data-1p-ignore
                  data-lpignore="true"
                  capsLockHint={false}
                  placeholder={meta.tokenPlaceholder}
                  className="h-11 font-mono text-[15px] md:h-9 md:text-sm"
                  value={token}
                  aria-invalid={verify.status === "error" && verify.failure.field === "token" ? true : undefined}
                  aria-describedby={statusId}
                  onPaste={() => {
                    pasted.current = true;
                  }}
                  onChange={(e) => {
                    const v = e.target.value;
                    setToken(v);
                    scheduleVerify(v, baseUrl, showBase, pasted.current ? 0 : VERIFY_DELAY_MS);
                    pasted.current = false;
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      if (canSave) void save();
                      else if (token.trim().length >= MIN_TOKEN) scheduleVerify(token, baseUrl, showBase, 0);
                    }
                  }}
                />
              </div>
              <StatusLine
                id={statusId}
                kind={kind}
                state={verify}
                tokenPage={tokenPage}
                onRetry={() => scheduleVerify(token, baseUrl, showBase, 0)}
              />
            </StepBlock>
          </>
        ) : null}

        {saveError ? <FailureBlock failure={saveError} kind={kind} tokenPage={tokenPage} /> : null}
      </div>

      <DialogFooter className="border-t border-border p-4 sm:px-5">
        <DialogClose asChild>
          <Button type="button" variant="outline" className="h-11 md:h-9">
            Cancel
          </Button>
        </DialogClose>
        <Button
          type="button"
          data-testid="integration-save"
          disabled={!canSave}
          aria-busy={saving || undefined}
          onClick={() => void save()}
          className="h-11 gap-2 active:scale-[0.97] md:h-9"
        >
          {saving ? <Loader aria-hidden className="size-4 animate-spin motion-reduce:animate-none" /> : null}
          {saving ? "Saving…" : existing ? "Save token" : "Connect"}
        </Button>
      </DialogFooter>
    </>
  );
}

function ModeCard({
  selected,
  onSelect,
  icon,
  title,
  body,
  testId,
}: {
  selected: boolean;
  onSelect: () => void;
  icon: ReactNode;
  title: string;
  body: string;
  testId: string;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      data-testid={testId}
      onClick={onSelect}
      className={cn(
        "flex min-h-11 flex-col items-start gap-1.5 rounded-lg border p-3 text-left transition-colors duration-150 ease-standard outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
        selected ? "border-foreground/60 bg-muted" : "border-border hover:bg-muted/60",
      )}
    >
      <span className="flex items-center gap-2 text-sm font-medium">
        {icon}
        {title}
      </span>
      <span className="text-xs text-muted-foreground">{body}</span>
    </button>
  );
}

function StepBlock({ n, title, done, children }: { n: number; title: string; done: boolean; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-3">
      <div className="flex items-center gap-2.5">
        <span
          aria-hidden
          className={cn(
            "flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-medium tabular-nums transition-colors duration-150",
            done ? "bg-status-running/15 text-status-running" : "bg-muted text-foreground",
          )}
        >
          {done ? <Check className="size-3.5" /> : n}
        </span>
        <h3 id={id} className="text-sm font-medium">
          {title}
        </h3>
      </div>
      <div className="space-y-3 sm:pl-[2.125rem]">{children}</div>
    </section>
  );
}

function PermissionList({ entry }: { entry: ProviderCatalogEntry }) {
  async function copy(value: string, label: string) {
    const ok = await copyText(value);
    if (ok) toast.success(`Copied ${label}`);
    else toast.error("Couldn't copy. Select the text and copy it instead.");
  }
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium text-muted-foreground">
          {entry.prefilled ? "Already ticked on that page" : entry.copyable ? "Add these permissions" : "Give it these permissions"}
        </p>
        {entry.copyable ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 gap-1.5 text-xs text-muted-foreground"
            onClick={() => void copy(entry.permissions.map((p) => p.name).join("\n"), "all permissions")}
          >
            <Copy aria-hidden className="size-3.5" />
            Copy all
          </Button>
        ) : null}
      </div>
      <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
        {entry.permissions.map((p) => (
          <li key={p.name} className="flex items-center gap-3 px-3 py-2">
            <Check aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <p className="font-mono text-xs break-words text-foreground">{p.name}</p>
              {p.note ? <p className="text-xs text-muted-foreground">{p.note}</p> : null}
            </div>
            {!p.required ? (
              <Badge variant="outline" className="shrink-0 text-muted-foreground">
                Optional
              </Badge>
            ) : null}
            {entry.copyable ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="size-9 shrink-0 md:size-7"
                aria-label={`Copy ${p.name}`}
                onClick={() => void copy(p.name, p.name)}
              >
                <Copy aria-hidden className="size-3.5" />
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

const TAILSCALE_SNIPPET = `services:
  home:
    volumes:
      - /var/run/tailscale:/var/run/tailscale`;

function StatusLine({
  id,
  kind,
  state,
  tokenPage,
  onRetry,
}: {
  id: string;
  kind: IntegrationKind;
  state: VerifyState;
  tokenPage: string | null;
  onRetry: () => void;
}) {
  const meta = PROVIDERS[kind];
  let content: ReactNode;
  switch (state.status) {
    case "idle":
      content = (
        <p className="text-sm text-muted-foreground">
          {kind === "tailscale" ? "Paste the key and Home checks it right away." : "Paste the token and Home checks it right away."}
        </p>
      );
      break;
    case "pending":
      content = <p className="text-sm text-muted-foreground">Checks when you stop typing…</p>;
      break;
    case "checking":
      content = (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
          Checking with {meta.label}…
        </p>
      );
      break;
    case "ok":
      content = <VerifiedAccountRow kind={kind} result={state.result} />;
      break;
    case "error":
      content = (
        <FailureBlock failure={state.failure} kind={kind} tokenPage={state.failure.tokenPage || tokenPage} onRetry={onRetry} />
      );
      break;
  }
  return (
    <div id={id} role="status" aria-live="polite" data-testid="integration-verify-status" data-state={state.status}>
      {content}
    </div>
  );
}

function VerifiedAccountRow({ kind, result }: { kind: IntegrationKind; result: Extract<VerifyResponse, { ok: true }> }) {
  const meta = PROVIDERS[kind];
  const who = accountName(kind, result.account);
  const details = accountDetails(kind, result.account);
  const avatar = avatarUrl(result.account);
  const [avatarFailed, setAvatarFailed] = useState(false);
  return (
    <div className="space-y-3 rounded-lg border border-status-running/30 bg-status-running/[0.06] p-3">
      <div className="flex items-center gap-3">
        {avatar && !avatarFailed ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={avatar}
            alt=""
            referrerPolicy="no-referrer"
            className="size-9 shrink-0 rounded-full bg-muted object-cover"
            onError={() => setAvatarFailed(true)}
          />
        ) : (
          <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-status-running/15 text-status-running">
            <Check aria-hidden className="size-4" />
          </span>
        )}
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">
            {who ? (
              <>
                Connected as {who} ({meta.label})
              </>
            ) : (
              <>{meta.label} accepted this token</>
            )}
          </p>
          {details.length > 0 ? <p className="truncate text-xs text-muted-foreground">{details.join(", ")}</p> : null}
        </div>
      </div>
      {result.scopes.length > 0 ? (
        <ul aria-label="Granted scopes" className="flex flex-wrap gap-1.5">
          {result.scopes.map((s) => (
            <li key={s}>
              <Badge variant="secondary" className="font-mono">
                {s}
              </Badge>
            </li>
          ))}
        </ul>
      ) : null}
      {result.warnings.map((w) => (
        <p key={w} className="flex gap-2 text-xs text-status-warning">
          <Warning aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span>{w}</span>
        </p>
      ))}
    </div>
  );
}

function FailureBlock({
  failure,
  kind,
  tokenPage,
  onRetry,
}: {
  failure: ApiFailure;
  kind: IntegrationKind;
  tokenPage: string | null;
  onRetry?: () => void;
}) {
  const meta = PROVIDERS[kind];
  const retryable = failure.code === "network_unreachable" || failure.code === "provider_error" || failure.code === "not_running" || failure.code === "socket_unavailable" || failure.status === 0 || failure.status >= 500;
  const [copied, setCopied] = useState(false);
  return (
    // Inside the status line the live region announces it; standalone (save errors) it's an alert.
    <div role={onRetry ? undefined : "alert"} className="space-y-2.5 rounded-lg border border-destructive/30 bg-destructive/[0.06] p-3">
      <p className="flex gap-2 text-sm font-medium text-foreground">
        <Warning aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
        <span>{failure.error}</span>
      </p>
      {failure.hint ? <p className="text-sm text-muted-foreground sm:pl-6">{failure.hint}</p> : null}
      {failure.missingScopes?.length ? (
        <div className="space-y-1.5 sm:pl-6">
          <p className="text-xs text-muted-foreground">Missing</p>
          <ul className="flex flex-wrap gap-1.5">
            {failure.missingScopes.map((s) => (
              <li key={s}>
                <Badge variant="destructive" className="font-mono">
                  {s}
                </Badge>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {failure.code === "socket_unavailable" ? (
        <div className="space-y-1.5 sm:pl-6">
          <p className="text-xs text-muted-foreground">Add this to Home&apos;s compose file, then recreate the container:</p>
          <div className="relative">
            <pre className="overflow-x-auto rounded-md border border-border bg-background p-3 pr-11 font-mono text-xs leading-relaxed">
              {TAILSCALE_SNIPPET}
            </pre>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="absolute top-1.5 right-1.5"
              aria-label="Copy compose snippet"
              onClick={async () => {
                const ok = await copyText(TAILSCALE_SNIPPET);
                setCopied(ok);
                if (!ok) toast.error("Couldn't copy. Select the text and copy it instead.");
              }}
            >
              {copied ? <Check aria-hidden className="size-3.5" /> : <Copy aria-hidden className="size-3.5" />}
            </Button>
          </div>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2 sm:pl-6">
        {(failure.code === "missing_scopes" || failure.code === "bad_token") && tokenPage ? (
          <Button asChild variant="outline" size="sm" className="h-9 gap-1.5 md:h-8">
            <a href={tokenPage} target="_blank" rel="noopener noreferrer">
              {failure.code === "missing_scopes" ? `Open ${meta.label} again` : `Create a new token`}
              <External aria-hidden className="size-3.5" />
            </a>
          </Button>
        ) : null}
        {retryable && onRetry ? (
          <Button type="button" variant="outline" size="sm" className="h-9 md:h-8" onClick={onRetry}>
            Check again
          </Button>
        ) : null}
      </div>
    </div>
  );
}
