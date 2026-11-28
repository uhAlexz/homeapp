"use client";

/**
 * Import wizard: pick a source (Dokploy / Umbrel), connect it, review the
 * discovered apps, then apply. Steps:
 *   source → connect → select → apply → result
 * Every network hop goes through /api/import/{detect,scan,apply}; the server
 * re-scans on apply so what lands is always fresh.
 */

import { Fragment, useState, type FormEvent } from "react";
import Link from "next/link";
import { ArrowLeft, Check, Download, Server, Warning } from "@/components/icons";
import { EmptyState, Spinner } from "@/components/projects/parts";
import { ErrorCallout } from "@/components/project/shared";
import { testIdFor } from "@/components/projects/testid";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiFetch } from "@/lib/api-client";
import type { DiscoveredApp, ImportPlan, ImportResult, ImporterSource } from "@/lib/adapters";
import { cn } from "@/lib/utils";

const CONTROL = "h-9 max-md:h-11";
const FIELD = "space-y-2";
const HELP = "text-xs text-muted-foreground";
const ERROR = "text-xs text-destructive";

type Step = "source" | "connect" | "select" | "apply";

interface SourceMeta {
  source: ImporterSource;
  title: string;
  description: string;
  icon: typeof Server;
}

const SOURCES: SourceMeta[] = [
  {
    source: "dokploy",
    title: "Dokploy",
    description: "Reads projects and compose services over the Dokploy API and copies them in as Home projects.",
    icon: Server,
  },
  {
    source: "umbrel",
    title: "Umbrel",
    description: "Scans an Umbrel app-data folder and points each app at its existing compose file — nothing is moved.",
    icon: Download,
  },
];

/** Form values that become the request body for detect/scan/apply. */
interface ConnectValues {
  baseUrl: string;
  apiToken: string;
  dataPath: string;
}

interface FieldProblem {
  message: string;
  hint?: string;
}

type StepErrors = Partial<Record<"baseUrl" | "apiToken" | "dataPath" | "form", FieldProblem>>;

function configBody(source: ImporterSource, v: ConnectValues): Record<string, string> {
  return source === "dokploy"
    ? { source, baseUrl: v.baseUrl.trim(), apiToken: v.apiToken.trim() }
    : { source, dataPath: v.dataPath.trim() };
}

export function ImportersClient({ demo = false }: { demo?: boolean }) {
  const [step, setStep] = useState<Step>("source");
  const [source, setSource] = useState<ImporterSource | null>(null);
  const [values, setValues] = useState<ConnectValues>({
    baseUrl: demo ? "https://dokploy.home.arpa" : "",
    apiToken: demo ? "demo-api-key" : "",
    dataPath: demo ? "/umbrel/app-data" : "",
  });
  const [errors, setErrors] = useState<StepErrors>({});
  const [connecting, setConnecting] = useState(false);
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [applying, setApplying] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [applyError, setApplyError] = useState<FieldProblem | null>(null);

  function pickSource(next: ImporterSource) {
    setSource(next);
    setErrors({});
    setPlan(null);
    setResult(null);
    setApplyError(null);
    setStep("connect");
  }

  function reset() {
    setStep("source");
    setSource(null);
    setPlan(null);
    setResult(null);
    setErrors({});
    setApplyError(null);
    setSelected(new Set());
  }

  /** detect → scan; field-level problems pin to their input, the rest to the form. */
  async function connect(e: FormEvent) {
    e.preventDefault();
    if (!source || connecting) return;
    const errs: StepErrors = {};
    if (source === "dokploy") {
      if (!values.baseUrl.trim()) errs.baseUrl = { message: "Enter the Dokploy URL." };
      if (!values.apiToken.trim()) errs.apiToken = { message: "Paste the API key." };
    } else if (!values.dataPath.trim()) {
      errs.dataPath = { message: "Enter the app-data path." };
    }
    setErrors(errs);
    if (Object.keys(errs).length > 0) return;

    setConnecting(true);
    const body = configBody(source, values);
    const detected = await apiFetch<{ detected: boolean; error?: string; hint?: string }>("/api/import/detect", {
      json: body,
    });
    if (!detected.ok) {
      setConnecting(false);
      if (detected.status === 401) return;
      const key = detected.field === "baseUrl" || detected.field === "apiToken" || detected.field === "dataPath" ? detected.field : "form";
      setErrors({ [key]: { message: detected.error, hint: detected.hint } });
      return;
    }
    if (!detected.data.detected) {
      setConnecting(false);
      setErrors({
        form: {
          message: detected.data.error ?? "Couldn't reach the source.",
          hint: detected.data.hint ?? "Check the details and try again.",
        },
      });
      return;
    }
    const scanned = await apiFetch<ImportPlan>("/api/import/scan", { json: body });
    setConnecting(false);
    if (!scanned.ok) {
      if (scanned.status === 401) return;
      setErrors({ form: { message: scanned.error, hint: scanned.hint } });
      return;
    }
    setPlan(scanned.data);
    setSelected(new Set(scanned.data.apps.map((a) => a.externalId)));
    setStep("select");
  }

  function toggle(id: string, on: boolean) {
    setSelected((s) => {
      const next = new Set(s);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function apply() {
    if (!source || !plan || applying || selected.size === 0) return;
    setApplying(true);
    setApplyError(null);
    const out = await apiFetch<ImportResult>("/api/import/apply", {
      json: { ...configBody(source, values), selectedIds: [...selected] },
    });
    setApplying(false);
    if (!out.ok) {
      if (out.status === 401) return;
      setApplyError({ message: out.error, hint: out.hint });
      return;
    }
    setResult(out.data);
  }

  const sourceMeta = SOURCES.find((s) => s.source === source);
  const selectedApps = (plan?.apps ?? []).filter((a) => selected.has(a.externalId));
  const planGroups = groupApps(plan?.apps ?? []);
  const selectedGroups = groupApps(selectedApps);

  return (
    <div className="space-y-5">
      {/* Step 1 — pick a source */}
      {step === "source" ? (
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Where are your apps today? Home reads the source, shows you what it found, and only imports what you pick.
          </p>
          <div className="grid gap-3 sm:grid-cols-2" role="list">
            {SOURCES.map((s) => (
              <button
                key={s.source}
                type="button"
                role="listitem"
                onClick={() => pickSource(s.source)}
                data-testid={`importer-source-${s.source}`}
                className="group flex flex-col gap-3 rounded-xl border border-border bg-card p-4 text-left outline-none transition-colors duration-150 ease-standard hover:bg-accent/40 focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none"
              >
                <span className="flex size-10 items-center justify-center rounded-lg border border-border bg-muted text-foreground">
                  <s.icon size={20} aria-hidden />
                </span>
                <span className="space-y-1">
                  <span className="block text-sm font-medium text-foreground">{s.title}</span>
                  <span className="block text-sm text-muted-foreground">{s.description}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {/* Step 2 — connect */}
      {step === "connect" && sourceMeta ? (
        <form onSubmit={connect} className="max-w-lg space-y-5" noValidate>
          <div className="space-y-1">
            <h2 className="text-base font-medium">Connect to {sourceMeta.title}</h2>
            <p className="text-sm text-muted-foreground">
              {source === "dokploy"
                ? "Home lists projects through the Dokploy API. Create a key under Dokploy › Settings › Profile."
                : "Point Home at the folder where Umbrel keeps its apps — each app lives in its own subfolder."}
            </p>
          </div>

          {source === "dokploy" ? (
            <>
              <div className={FIELD}>
                <Label htmlFor="importer-base-url">Dokploy URL</Label>
                <Input
                  id="importer-base-url"
                  value={values.baseUrl}
                  onChange={(e) => setValues((v) => ({ ...v, baseUrl: e.target.value }))}
                  placeholder="https://dokploy.example.com"
                  autoComplete="off"
                  spellCheck={false}
                  className={CONTROL}
                  aria-invalid={errors.baseUrl ? true : undefined}
                  aria-describedby={errors.baseUrl ? "importer-base-url-error" : undefined}
                />
                {errors.baseUrl ? (
                  <p id="importer-base-url-error" className={ERROR}>
                    {errors.baseUrl.message}{" "}
                    {errors.baseUrl.hint ? <span className="text-muted-foreground">{errors.baseUrl.hint}</span> : null}
                  </p>
                ) : (
                  <p className={HELP}>The address you open Dokploy on, including the port if it isn&apos;t 443.</p>
                )}
              </div>
              <div className={FIELD}>
                <Label htmlFor="importer-api-token">API key</Label>
                <Input
                  id="importer-api-token"
                  type="password"
                  value={values.apiToken}
                  onChange={(e) => setValues((v) => ({ ...v, apiToken: e.target.value }))}
                  placeholder="Paste the API key"
                  autoComplete="off"
                  className={CONTROL}
                  aria-invalid={errors.apiToken ? true : undefined}
                  aria-describedby={errors.apiToken ? "importer-api-token-error" : undefined}
                />
                {errors.apiToken ? (
                  <p id="importer-api-token-error" className={ERROR}>
                    {errors.apiToken.message}{" "}
                    {errors.apiToken.hint ? <span className="text-muted-foreground">{errors.apiToken.hint}</span> : null}
                  </p>
                ) : (
                  <p className={HELP}>Used once for this import — it isn&apos;t stored.</p>
                )}
              </div>
            </>
          ) : (
            <div className={FIELD}>
              <Label htmlFor="importer-data-path">App-data path</Label>
              <Input
                id="importer-data-path"
                value={values.dataPath}
                onChange={(e) => setValues((v) => ({ ...v, dataPath: e.target.value }))}
                placeholder="/home/umbrel/umbrel/app-data"
                autoComplete="off"
                spellCheck={false}
                className={cn(CONTROL, "font-mono text-[13px]")}
                aria-invalid={errors.dataPath ? true : undefined}
                aria-describedby={errors.dataPath ? "importer-data-path-error" : undefined}
              />
              {errors.dataPath ? (
                <p id="importer-data-path-error" className={ERROR}>
                  {errors.dataPath.message}{" "}
                  {errors.dataPath.hint ? <span className="text-muted-foreground">{errors.dataPath.hint}</span> : null}
                </p>
              ) : (
                <p className={HELP}>Apps live in {"<app-data>/<app>/docker-compose.yml"}. Home only reads it.</p>
              )}
            </div>
          )}

          {errors.form ? (
            <ErrorCallout
              id="importer-connect-error"
              message={errors.form.message}
              hint={errors.form.hint}
            />
          ) : null}

          {demo ? <p className={HELP}>Demo mode — the fields are pre-filled and the scan returns fixture apps.</p> : null}

          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" className="max-md:h-11" onClick={reset}>
              <ArrowLeft size={16} aria-hidden className="mr-1.5" />
              Back
            </Button>
            <Button type="submit" disabled={connecting} className="max-md:h-11" data-testid="importer-connect">
              {connecting ? <Spinner className="mr-1.5" /> : null}
              {connecting ? "Checking…" : `Connect to ${sourceMeta.title}`}
            </Button>
          </div>
        </form>
      ) : null}

      {/* Step 3 — pick the apps */}
      {step === "select" && plan && sourceMeta ? (
        <div className="space-y-4">
          <div className="space-y-1">
            <h2 className="text-base font-medium">Pick what to import</h2>
            <p className="text-sm text-muted-foreground">
              {plan.apps.length === 1
                ? `Found 1 app on ${sourceMeta.title}.`
                : `Found ${plan.apps.length} apps on ${sourceMeta.title}.`}{" "}
              Untick anything you want to leave behind.
            </p>
          </div>

          {plan.warnings.length > 0 ? (
            <ErrorCallout
              tone="warning"
              title="Some things were skipped while scanning"
              message={plan.warnings.join(" ")}
            />
          ) : null}

          {plan.apps.length === 0 ? (
            <EmptyState
              icon={Download}
              title="Nothing to import"
              description={`${sourceMeta.title} didn't report any apps. Go back and check the connection.`}
            />
          ) : (
            <>
              <div className="flex items-center justify-between gap-3">
                <label htmlFor="importer-select-all" className="flex cursor-pointer items-center gap-2.5 text-sm text-muted-foreground">
                  <Checkbox
                    id="importer-select-all"
                    checked={selected.size === plan.apps.length}
                    onCheckedChange={(v) =>
                      setSelected(v === true ? new Set(plan.apps.map((a) => a.externalId)) : new Set())
                    }
                    aria-label="Select all apps"
                  />
                  {selected.size === plan.apps.length ? "All selected" : `${selected.size} of ${plan.apps.length} selected`}
                </label>
              </div>
              <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
                {planGroups.map((group) => (
                  <Fragment key={group.projectName || "apps"}>
                    {group.projectName ? (
                      <li className="bg-muted/40 px-4 py-2 text-xs font-medium text-muted-foreground">
                        {group.projectName}
                      </li>
                    ) : null}
                    {group.apps.map((app) => (
                      <AppRow key={app.externalId} app={app} checked={selected.has(app.externalId)} onChange={toggle} />
                    ))}
                  </Fragment>
                ))}
              </ul>
            </>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" className="max-md:h-11" onClick={() => setStep("connect")}>
              <ArrowLeft size={16} aria-hidden className="mr-1.5" />
              Back
            </Button>
            <Button
              type="button"
              disabled={selected.size === 0}
              className="max-md:h-11"
              onClick={() => setStep("apply")}
            >
              Review import{selected.size > 0 ? ` (${selected.size})` : ""}
            </Button>
          </div>
        </div>
      ) : null}

      {/* Step 4 — apply */}
      {step === "apply" && plan && sourceMeta ? (
        <div className="space-y-4">
          {result ? (
            <ResultPanel result={result} plan={plan} onAgain={reset} />
          ) : (
            <>
              <div className="space-y-1">
                <h2 className="text-base font-medium">Ready to import</h2>
                <p className="text-sm text-muted-foreground">
                  {source === "dokploy"
                    ? "Each Dokploy project becomes a Home project and each app a stack inside it — the stacks point at the workloads already running on the host, nothing is redeployed."
                    : selectedApps.length === 1
                      ? "1 app will become a Home project."
                      : `${selectedApps.length} apps will become Home projects.`}{" "}
                  {source === "dokploy"
                    ? "Grouping matches the live containers, so they show up straight away."
                    : "Each becomes a project that points at the compose file already on disk — nothing is copied or moved."}
                </p>
              </div>
              <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
                {selectedGroups.map((group) => (
                  <Fragment key={group.projectName || "apps"}>
                    {group.projectName ? (
                      <li className="bg-muted/40 px-4 py-2 text-xs font-medium text-muted-foreground">
                        {group.projectName}
                      </li>
                    ) : null}
                    {group.apps.map((app) => (
                      <li key={app.externalId} className="flex items-center gap-3 px-4 py-3">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-foreground">{app.name}</span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {app.volumes.length > 0
                              ? `${app.volumes.length} named ${app.volumes.length === 1 ? "volume" : "volumes"}`
                              : "No named volumes"}
                            {app.domains.length > 0 ? ` · ${app.domains.join(", ")}` : ""}
                          </span>
                          {app.warning ? (
                            <span className="mt-1 block text-xs text-status-warning">{app.warning}</span>
                          ) : null}
                        </span>
                      </li>
                    ))}
                  </Fragment>
                ))}
              </ul>
              {applyError ? <ErrorCallout message={applyError.message} hint={applyError.hint} /> : null}
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  className="max-md:h-11"
                  onClick={() => setStep("select")}
                  disabled={applying}
                >
                  <ArrowLeft size={16} aria-hidden className="mr-1.5" />
                  Back
                </Button>
                <Button
                  type="button"
                  disabled={applying || selected.size === 0}
                  className="max-md:h-11"
                  onClick={() => void apply()}
                  data-testid="importer-apply"
                >
                  {applying ? <Spinner className="mr-1.5" /> : null}
                  {applying ? "Importing…" : `Import ${selected.size} ${selected.size === 1 ? "app" : "apps"}`}
                </Button>
              </div>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

/** Apps bucketed by their source project (Dokploy nesting); flat sources stay in one unnamed group. */
function groupApps(apps: DiscoveredApp[]): { projectName: string; apps: DiscoveredApp[] }[] {
  const out: { projectName: string; apps: DiscoveredApp[] }[] = [];
  for (const app of apps) {
    const key = app.projectName ?? "";
    const last = out[out.length - 1];
    if (last && last.projectName === key) last.apps.push(app);
    else out.push({ projectName: key, apps: [app] });
  }
  return out;
}

function kindLabel(kind: DiscoveredApp["kind"]): string {
  if (kind === "umbrel-app") return "Umbrel app";
  if (kind === "application") return "Swarm app";
  if (kind === "database") return "Database";
  return "Compose";
}

/** One row of the app checklist (step 3). */
function AppRow({
  app,
  checked,
  onChange,
}: {
  app: DiscoveredApp;
  checked: boolean;
  onChange: (id: string, on: boolean) => void;
}) {
  const id = `importer-app-${testIdFor(app.externalId)}`;
  const checkboxId = `${id}-checkbox`;
  return (
    <li>
      <label
        htmlFor={checkboxId}
        className="flex cursor-pointer items-center gap-3 px-4 py-3 transition-colors duration-150 ease-standard hover:bg-accent/40 motion-reduce:transition-none"
        data-testid={id}
      >
        <Checkbox
          id={checkboxId}
          checked={checked}
          onCheckedChange={(v) => onChange(app.externalId, v === true)}
          aria-label={`Import ${app.name}`}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-foreground">{app.name}</span>
          <span className="block truncate text-xs text-muted-foreground">
            {app.appName ?? app.externalId}
            {app.domains.length > 0 ? ` · ${app.domains.join(", ")}` : ""}
          </span>
          {app.warning ? <span className="mt-1 block text-xs text-status-warning">{app.warning}</span> : null}
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          {app.volumes.length > 0 ? (
            <Badge variant="outline" className="font-normal text-muted-foreground">
              {app.volumes.length} {app.volumes.length === 1 ? "volume" : "volumes"}
            </Badge>
          ) : null}
          <Badge variant="outline" className="font-normal text-muted-foreground">
            {kindLabel(app.kind)}
          </Badge>
        </span>
      </label>
    </li>
  );
}

/** Final panel (inside the apply step): what was created, what was skipped. */
function ResultPanel({
  result,
  plan,
  onAgain,
}: {
  result: ImportResult;
  plan: ImportPlan;
  onAgain: () => void;
}) {
  const nameOf = (id: string) => plan.apps.find((a) => a.externalId === id)?.name ?? id;
  const imported = result.created.length;
  return (
    <div data-testid="importer-result" className="space-y-4">
      <div className="space-y-1">
        <h2 className="flex items-center gap-2 text-base font-medium">
          <Check size={18} aria-hidden className="text-status-running" />
          {imported === 1 ? "Imported 1 app" : `Imported ${imported} apps`}
          {result.skipped.length > 0 ? `, skipped ${result.skipped.length}` : ""}
        </h2>
        <p className="text-sm text-muted-foreground">
          {imported > 0
            ? "The new projects are waiting on the projects page — deploy them when you're ready."
            : "Nothing was imported."}
        </p>
      </div>
      {result.created.length > 0 ? (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {result.created.map((c) => (
            <li key={c.externalId} className="flex items-center gap-3 px-4 py-3">
              <Check size={16} aria-hidden className="shrink-0 text-status-running" />
              <span className="min-w-0 flex-1 truncate text-sm">{nameOf(c.externalId)}</span>
              <Button variant="outline" size="sm" asChild className="shrink-0 max-md:h-11">
                <Link href={`/projects/${encodeURIComponent(c.projectId)}`}>Open</Link>
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {result.hints && result.hints.length > 0 ? (
        <div className="space-y-1.5 rounded-xl border border-status-warning/40 bg-card px-4 py-3" data-testid="importer-hints">
          {result.hints.map((hint) => (
            <p key={hint} className="flex items-start gap-2 text-sm text-muted-foreground">
              <Warning size={16} aria-hidden className="mt-0.5 shrink-0 text-status-warning" />
              <span>{hint}</span>
            </p>
          ))}
        </div>
      ) : null}
      {result.skipped.length > 0 ? (
        <div className="space-y-2 rounded-xl border border-status-warning/40 bg-card px-4 py-3">
          <p className="flex items-center gap-2 text-sm font-medium text-foreground">
            <Warning size={16} aria-hidden className="text-status-warning" />
            Skipped
          </p>
          <ul className="space-y-1.5 text-sm">
            {result.skipped.map((s) => (
              <li key={s.externalId} className="text-muted-foreground">
                <span className="font-medium text-foreground">{nameOf(s.externalId)}</span> — {s.reason}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" className="max-md:h-11" onClick={onAgain}>
          Import more
        </Button>
        <Button variant="outline" asChild className="max-md:h-11">
          <Link href="/projects">Go to projects</Link>
        </Button>
      </div>
    </div>
  );
}
