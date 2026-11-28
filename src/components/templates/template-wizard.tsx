"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useBreadcrumbs } from "@/components/shell/breadcrumbs";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Plus, Warning } from "@/components/icons";
import { PageBody, PageHeader } from "@/components/page-header";
import { EmptyState, Spinner } from "@/components/projects/parts";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiFetch, useBeforeUnload, type ApiResult } from "@/lib/api-client";
import type { ProjectGroup } from "@/lib/docker/types";
import {
  applyPortBindings,
  ComposePortsError,
  listAccessPoints,
  portKey,
  preferredHostPort,
  suggestHostPort,
  usedHostPorts,
  validateHostPort,
  type AccessPoint,
  type PortBinding,
} from "./compose-ports";
import { ComposePreview } from "./compose-preview";
import { ProjectBanner, type TargetProject } from "./project-banner";
import {
  deployHref,
  displayName,
  nameTaken,
  regenerateLike,
  replaceSecretEverywhere,
  suggestFreeName,
  templateHref,
  type CatalogSource,
  type TemplateDetail,
  type TemplateEnvVar,
  type TemplateMount,
  type TemplateResponse,
} from "./shared";
import { TemplateLogo } from "./template-logo";
import {
  AccessRow,
  ComposeDiff,
  EnvRow,
  ErrorNotice,
  FieldError,
  FieldHint,
  MaskedValue,
  MountEditor,
  Notice,
  portTestId,
  STEPS,
  Stepper,
  useHostname,
  type AccessChoice,
  type StepId,
} from "./wizard-parts";

/**
 * Template setup wizard (`/templates/[id]/deploy`): Basics → Access → Configuration → Review.
 * Creates a project with a template stack (POST /api/projects, type "template") or, with
 * `?project=<slug>`, a stack in that project (POST /api/projects/<slug>/stacks), then opens the
 * deployment log. Ports are written into the compose file client-side (compose-ports.ts).
 */

interface OverviewLite {
  groups: ProjectGroup[];
  docker?: { reachable: boolean; message?: string };
}

interface CreatedProjectResponse {
  project: { id: string; slug: string; name: string };
  stack: { id: string; name: string };
  deployment: { id: string } | null;
}

interface CreatedStackResponse {
  stack: { id: string; name: string };
  deployment: { id: string } | null;
}

type ServerErrors = Partial<Record<"projectName" | "stackName" | "env" | "mounts" | "compose" | "ports" | "general", string>> & {
  hint?: string;
};

type ResolveValues = { domain: string; email: string; username: string };
const EMPTY_VALUES: ResolveValues = { domain: "", email: "", username: "" };

const LAST_STEP: StepId = 4;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const isDigits = (s: string) => /^\d+$/.test(s.trim());

export function TemplateWizard({
  templateId,
  source,
  target,
  missingProject,
}: {
  templateId: string;
  /** Catalog source, for the logo (no remote logos in snapshot mode). */
  source: CatalogSource | null;
  target: TargetProject | null;
  missingProject: string | null;
}) {
  const router = useRouter();
  const hostname = useHostname();

  // -- Data --------------------------------------------------------------------
  const [template, setTemplate] = useState<TemplateDetail | null>(null);
  const [loadError, setLoadError] = useState<{ error: string; hint?: string; status: number } | null>(null);
  const [overview, setOverview] = useState<OverviewLite | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [overviewDone, setOverviewDone] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const initialized = useRef(false);

  // -- Form state --------------------------------------------------------------
  const [step, setStep] = useState<StepId>(1);
  const [reached, setReached] = useState<StepId>(1);
  const [attempted, setAttempted] = useState<ReadonlySet<StepId>>(() => new Set());
  /** null = untouched: the name is derived (template name, made unique against existing ones). */
  const [projectNameInput, setProjectName] = useState<string | null>(null);
  const [stackNameInput, setStackName] = useState<string | null>(null);
  /** Access choices the user touched; untouched points use `defaults`. */
  const [access, setAccess] = useState<Record<string, AccessChoice>>({});
  const [env, setEnv] = useState<TemplateEnvVar[]>([]);
  const [editedEnv, setEditedEnv] = useState<ReadonlySet<string>>(() => new Set());
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(() => new Set());
  const [mounts, setMounts] = useState<TemplateMount[]>([]);
  const [editedMounts, setEditedMounts] = useState<ReadonlySet<string>>(() => new Set());
  const [values, setValues] = useState<ResolveValues>(EMPTY_VALUES);
  const [applied, setApplied] = useState<ResolveValues>(EMPTY_VALUES);
  const [resolving, setResolving] = useState(false);
  const [resolveError, setResolveError] = useState<{ error: string; hint?: string } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<ServerErrors>({});
  const [cancelOpen, setCancelOpen] = useState(false);

  const headingRef = useRef<HTMLHeadingElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const stepChanged = useRef(false);

  useBeforeUnload(dirty && !submitted);
  useBreadcrumbs(
    template
      ? [
          { title: "Templates", href: "/templates" },
          { title: displayName(template), href: `/templates/${encodeURIComponent(templateId)}` },
          { title: "Deploy", href: `/templates/${encodeURIComponent(templateId)}/deploy` },
        ]
      : null,
  );

  const loadTemplate = useCallback(async () => {
    const out = await apiFetch<TemplateResponse>(`/api/templates/${encodeURIComponent(templateId)}`);
    if (!out.ok) {
      if (out.status !== 401) setLoadError({ error: out.error, hint: out.hint, status: out.status });
      return;
    }
    const t = out.data.template;
    setTemplate(t);
    setLoadError(null);
    if (!initialized.current) {
      initialized.current = true;
      setEnv(t.setup.env);
      setMounts(t.setup.mounts);
    }
  }, [templateId]);

  const loadOverview = useCallback(async () => {
    const out = await apiFetch<OverviewLite>("/api/projects");
    if (out.ok) {
      setOverview(out.data);
      setOverviewError(null);
    } else if (out.status !== 401) {
      setOverviewError(out.hint ? `${out.error} ${out.hint}` : out.error);
    }
    setOverviewDone(true);
  }, []);

  useEffect(() => {
    void Promise.resolve().then(() => Promise.all([loadTemplate(), loadOverview()]));
  }, [loadTemplate, loadOverview]);

  // Move focus to the new step's heading (not on first render).
  useEffect(() => {
    if (!stepChanged.current) return;
    stepChanged.current = false;
    headingRef.current?.focus({ preventScroll: true });
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    panelRef.current?.closest("main")?.scrollTo?.({ top: 0, behavior: reduce ? "auto" : "smooth" });
    window.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" });
  }, [step]);

  // -- Derived -----------------------------------------------------------------
  const name = template ? displayName(template) : "";
  const used = useMemo(() => usedHostPorts(overview?.groups ?? []), [overview]);
  const projectNames = useMemo(
    () => (overview?.groups ?? []).filter((g) => g.projectId !== null).map((g) => g.name),
    [overview],
  );
  const projectName =
    projectNameInput ?? (template ? suggestFreeName(displayName(template), projectNames) : "");
  const stackName =
    stackNameInput ?? (template ? (target ? suggestFreeName(template.id, target.stackNames) : template.id) : "");
  const images = useMemo(
    () => new Map((template?.setup.services ?? []).map((s) => [s.name, s.image])),
    [template],
  );

  const points = useMemo((): { list: AccessPoint[]; error: ComposePortsError | null } => {
    if (!template) return { list: [], error: null };
    try {
      return { list: listAccessPoints(template.setup.compose, template.setup.domains), error: null };
    } catch (err) {
      return { list: [], error: err instanceof ComposePortsError ? err : new ComposePortsError(String(err)) };
    }
  }, [template]);

  /** Suggested choices for untouched points: free ports, avoiding the ones the user picked. */
  const defaults = useMemo(() => {
    const reserved = new Set<string>();
    for (const p of points.list) {
      const c = access[p.id];
      if (c?.mode === "host" && isDigits(c.port)) reserved.add(portKey(Number(c.port), p.protocol));
    }
    const out: Record<string, AccessChoice> = {};
    for (const p of points.list) {
      if (access[p.id]) continue;
      if (p.hostNetwork) {
        out[p.id] = { mode: "none", port: "" };
        continue;
      }
      const taken = new Set<string>([...used.keys(), ...reserved]);
      const port = suggestHostPort(preferredHostPort(p), taken, p.protocol);
      out[p.id] = port ? { mode: "host", port: String(port) } : { mode: "none", port: "" };
      if (port) reserved.add(portKey(port, p.protocol));
    }
    return out;
  }, [points, access, used]);

  const choices = useMemo(() => ({ ...defaults, ...access }), [defaults, access]);

  const reservedExcept = useCallback(
    (id: string) => {
      const set = new Set<string>();
      for (const q of points.list) {
        if (q.id === id || q.hostNetwork) continue;
        const c = choices[q.id];
        if (c?.mode === "host" && isDigits(c.port)) set.add(portKey(Number(c.port), q.protocol));
      }
      return set;
    },
    [points, choices],
  );

  const portErrors = useMemo(() => {
    const errs: Record<string, string> = {};
    for (const p of points.list) {
      const c = choices[p.id];
      if (p.hostNetwork || !c || c.mode !== "host") continue;
      const e = validateHostPort(c.port, { protocol: p.protocol, used, reserved: reservedExcept(p.id) });
      if (e) errs[p.id] = e;
    }
    return errs;
  }, [points, choices, used, reservedExcept]);

  const bindings = useMemo((): PortBinding[] => {
    return points.list
      .filter((p) => !p.hostNetwork && !portErrors[p.id])
      .map((p) => {
        const c = choices[p.id];
        return {
          service: p.service,
          target: p.target,
          protocol: p.protocol,
          hostPort: c?.mode === "host" ? Number(c.port.trim()) : null,
        };
      });
  }, [points, choices, portErrors]);

  const finalCompose = useMemo((): { text: string; error: ComposePortsError | null } => {
    if (!template) return { text: "", error: null };
    try {
      return { text: applyPortBindings(template.setup.compose, bindings), error: null };
    } catch (err) {
      return {
        text: template.setup.compose,
        error: err instanceof ComposePortsError ? err : new ComposePortsError(String(err)),
      };
    }
  }, [template, bindings]);

  const nameIssues = useMemo(() => {
    const out: {
      projectName?: string;
      projectSuggestion?: string;
      /** "Required" errors wait for a Next attempt; conflicts show right away. */
      projectRequired?: boolean;
      stackName?: string;
      stackSuggestion?: string;
      stackRequired?: boolean;
    } = {};
    if (!target) {
      const n = projectName.trim();
      if (!n) {
        out.projectName = "Give the project a name.";
        out.projectRequired = true;
      } else if (n.length > 60) out.projectName = "Use 60 characters or fewer.";
      else if (nameTaken(n, projectNames)) {
        out.projectName = `A project named “${n}” already exists.`;
        out.projectSuggestion = suggestFreeName(n, projectNames);
      }
    }
    const s = stackName.trim();
    if (s.length > 60) out.stackName = "Use 60 characters or fewer.";
    else if (target && !s) {
      out.stackName = "Give the stack a name.";
      out.stackRequired = true;
    } else if (target && nameTaken(s, target.stackNames)) {
      out.stackName = `${target.name} already has a stack named “${s}”.`;
      out.stackSuggestion = suggestFreeName(s, target.stackNames);
    }
    return out;
  }, [target, projectName, stackName, projectNames]);

  const stepValid = useCallback(
    (s: StepId): boolean => {
      if (s === 1) return !nameIssues.projectName && !nameIssues.stackName && !serverErrors.projectName && !serverErrors.stackName;
      if (s === 2) return Object.keys(portErrors).length === 0 && !finalCompose.error && !points.error;
      return true;
    },
    [nameIssues, serverErrors, portErrors, finalCompose, points],
  );

  const invalidSteps = useMemo(() => {
    const set = new Set<StepId>();
    for (const s of [1, 2, 3] as StepId[]) if (!stepValid(s)) set.add(s);
    if (serverErrors.env || serverErrors.mounts) set.add(3);
    return set;
  }, [stepValid, serverErrors]);

  // -- Navigation --------------------------------------------------------------
  function focusFirstInvalid() {
    window.requestAnimationFrame(() => {
      const el = panelRef.current?.querySelector<HTMLElement>("[aria-invalid=true], [role=alert]");
      el?.focus();
    });
  }

  function show(next: StepId) {
    stepChanged.current = next !== step;
    setStep(next);
    setReached((r) => (next > r ? next : r));
  }

  function goTo(next: StepId) {
    if (next > step) {
      for (let s = step; s < next; s = (s + 1) as StepId) {
        if (!stepValid(s)) {
          setAttempted((prev) => new Set(prev).add(s));
          if (s !== step) show(s);
          focusFirstInvalid();
          return;
        }
      }
    }
    show(next);
  }

  function edit() {
    if (!dirty) setDirty(true);
  }

  function clearServerError(key: keyof ServerErrors) {
    setServerErrors((prev) => {
      if (!prev[key] && !prev.general) return prev;
      const next = { ...prev };
      delete next[key];
      delete next.general;
      if (!next.projectName && !next.stackName && !next.env && !next.mounts && !next.compose && !next.ports) delete next.hint;
      return next;
    });
  }

  function cancel() {
    if (dirty && !submitted) setCancelOpen(true);
    else router.push(templateHref(templateId, target?.slug));
  }

  // -- Edits -------------------------------------------------------------------
  function setChoice(id: string, next: AccessChoice) {
    setAccess((prev) => ({ ...prev, [id]: next }));
    clearServerError("ports");
    clearServerError("compose");
    edit();
  }

  function setEnvValue(key: string, value: string) {
    setEnv((prev) => prev.map((e) => (e.key === key ? { ...e, value } : e)));
    setEditedEnv((prev) => (prev.has(key) ? prev : new Set(prev).add(key)));
    clearServerError("env");
    edit();
  }

  function toggleReveal(key: string) {
    setRevealed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function regenerate(key: string) {
    const row = env.find((e) => e.key === key);
    if (!row) return;
    const nextValue = regenerateLike(row.value);
    if (!nextValue) return;
    const res = replaceSecretEverywhere(env, mounts, key, row.value, nextValue);
    setEnv(res.env);
    setMounts(res.mounts);
    clearServerError("env");
    edit();
    toast.success(
      res.others > 0
        ? `Generated a new ${key}. Also updated ${plural(res.others, "value", "values")} that used it.`
        : `Generated a new ${key}`,
    );
  }

  function setMountContent(filePath: string, content: string) {
    setMounts((prev) => prev.map((m) => (m.filePath === filePath ? { ...m, content } : m)));
    setEditedMounts((prev) => (prev.has(filePath) ? prev : new Set(prev).add(filePath)));
    clearServerError("mounts");
    edit();
  }

  /** Re-resolve ${domain} / ${email} / ${username}; keeps edited values and generated secrets. */
  async function applyValues() {
    if (!template || resolving) return;
    setResolving(true);
    setResolveError(null);
    const qs = new URLSearchParams();
    if (values.domain.trim()) qs.set("domain", values.domain.trim());
    if (values.email.trim()) qs.set("email", values.email.trim());
    if (values.username.trim()) qs.set("username", values.username.trim());
    const query = qs.toString();
    const out = await apiFetch<TemplateResponse>(
      `/api/templates/${encodeURIComponent(template.id)}${query ? `?${query}` : ""}`,
    );
    setResolving(false);
    if (!out.ok) {
      if (out.status !== 401) setResolveError({ error: out.error, hint: out.hint });
      return;
    }
    const next = out.data.template;
    const oldByKey = new Map(env.map((e) => [e.key, e]));
    // Fresh random values from the server → the values the user already has (keeps secrets
    // consistent between env and config files that embed them).
    const swaps: [string, string][] = [];
    for (const e of next.setup.env) {
      const old = oldByKey.get(e.key);
      if (old && e.generated && old.value !== e.value && e.value.length >= 8) swaps.push([e.value, old.value]);
    }
    const unswap = (s: string) => swaps.reduce((acc, [fresh, kept]) => acc.split(fresh).join(kept), s);
    const mergedEnv = next.setup.env.map((e) => {
      const old = oldByKey.get(e.key);
      if (old && (editedEnv.has(e.key) || e.generated)) return { ...e, value: old.value };
      return { ...e, value: unswap(e.value) };
    });
    const oldMounts = new Map(mounts.map((m) => [m.filePath, m]));
    const mergedMounts = next.setup.mounts.map((m) => {
      const old = oldMounts.get(m.filePath);
      return old && editedMounts.has(m.filePath) ? old : { ...m, content: unswap(m.content) };
    });
    const changed =
      mergedEnv.filter((e) => oldByKey.get(e.key)?.value !== e.value).length +
      mergedMounts.filter((m) => oldMounts.get(m.filePath)?.content !== m.content).length;
    setTemplate(next);
    setEnv(mergedEnv);
    setMounts(mergedMounts);
    setApplied(values);
    edit();
    toast.success(changed > 0 ? `Updated ${plural(changed, "value", "values")}` : "Nothing needed to change");
  }

  // -- Submit ------------------------------------------------------------------
  function handleServerError(out: Extract<ApiResult<unknown>, { ok: false }>) {
    const field = out.field ?? "";
    const hint = out.hint;
    if (field === "name" || field === "stackName") {
      const onStack = field === "stackName" || target !== null;
      setServerErrors(onStack ? { stackName: out.error, hint } : { projectName: out.error, hint });
      setAttempted((prev) => new Set(prev).add(1));
      show(1);
      focusFirstInvalid();
      return;
    }
    if (field.startsWith("env")) {
      setServerErrors({ env: out.error, hint });
      show(3);
      focusFirstInvalid();
      return;
    }
    if (field.startsWith("mounts")) {
      setServerErrors({ mounts: out.error, hint });
      show(3);
      focusFirstInvalid();
      return;
    }
    if (out.code === "port_in_use") {
      setServerErrors({ ports: out.error, hint: hint ?? "Pick another host port and deploy again." });
      show(2);
      focusFirstInvalid();
      return;
    }
    if (field === "compose") {
      setServerErrors({ compose: out.error, hint });
      focusFirstInvalid();
      return;
    }
    setServerErrors({ general: out.error, hint });
    focusFirstInvalid();
  }

  async function deploy() {
    if (!template || submitting) return;
    for (const s of [1, 2, 3] as StepId[]) {
      if (!stepValid(s)) {
        setAttempted((prev) => new Set(prev).add(s));
        show(s);
        focusFirstInvalid();
        return;
      }
    }
    setSubmitting(true);
    setServerErrors({});
    const common = {
      templateId: template.id,
      compose: finalCompose.text,
      env: env.map(({ key, value }) => ({ key, value })),
      mounts: mounts.map(({ filePath, content }) => ({ filePath, content })),
      deploy: true,
    };
    const stack = stackName.trim() || undefined;
    let slug: string;
    let deploymentId: string | null;
    if (target) {
      const out = await apiFetch<CreatedStackResponse>(`/api/projects/${encodeURIComponent(target.slug)}/stacks`, {
        json: { source: "template", name: stack, ...common },
      });
      if (!out.ok) {
        setSubmitting(false);
        if (out.status !== 401) handleServerError(out);
        return;
      }
      slug = target.slug;
      deploymentId = out.data.deployment?.id ?? null;
    } else {
      const out = await apiFetch<CreatedProjectResponse>("/api/projects", {
        json: { type: "template", name: projectName.trim(), stackName: stack, ...common },
      });
      if (!out.ok) {
        setSubmitting(false);
        if (out.status !== 401) handleServerError(out);
        return;
      }
      slug = out.data.project.slug;
      deploymentId = out.data.deployment?.id ?? null;
    }
    setSubmitted(true);
    toast.success(`Deploying ${name}`);
    router.push(
      deploymentId
        ? `/projects/${encodeURIComponent(slug)}/deployments?deployment=${encodeURIComponent(deploymentId)}`
        : `/projects/${encodeURIComponent(slug)}`,
    );
  }

  async function retry() {
    setRetrying(true);
    await Promise.all([loadTemplate(), overview ? Promise.resolve() : loadOverview()]);
    setRetrying(false);
  }

  // -- Render: loading / error ---------------------------------------------------
  const title = template
    ? target
      ? `Add ${name} to ${target.name}`
      : `Deploy ${name}`
    : "Deploy template";

  if (!template || !overviewDone) {
    if (loadError) {
      const notFound = loadError.status === 404 || loadError.status === 400;
      return (
        <div data-testid="template-wizard">
          <PageHeader title="Deploy template" />
          <PageBody>
            <EmptyState
              icon={Warning}
              tone="error"
              title={notFound ? "Template not found" : "Couldn't load this template"}
              description={
                <>
                  {notFound ? `There's no template called “${templateId}”.` : loadError.error}
                  {loadError.hint ? <span className="mt-1 block">{loadError.hint}</span> : null}
                </>
              }
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  {notFound ? null : (
                    <Button variant="outline" className="h-9 gap-1.5 max-md:h-11" disabled={retrying} onClick={() => void retry()}>
                      {retrying ? <Spinner /> : null}
                      Try again
                    </Button>
                  )}
                  <Button asChild variant={notFound ? "default" : "ghost"} className="h-9 max-md:h-11">
                    <Link href="/templates">Browse templates</Link>
                  </Button>
                </div>
              }
            />
          </PageBody>
        </div>
      );
    }
    return <WizardSkeleton />;
  }

  // -- Render: steps -------------------------------------------------------------
  const meta = STEPS[step - 1];
  const showStep1Errors = attempted.has(1);
  const projectError =
    serverErrors.projectName ??
    (nameIssues.projectName && (showStep1Errors || !nameIssues.projectRequired) ? nameIssues.projectName : undefined);
  const stackError =
    serverErrors.stackName ??
    (nameIssues.stackName && (showStep1Errors || !nameIssues.stackRequired) ? nameIssues.stackName : undefined);
  const toml = template.templateToml ?? "";
  const usesDomain = toml.includes("${domain}");
  const usesEmail = toml.includes("${email}");
  const usesUsername = toml.includes("${username}");
  const firstHttp = points.list.find((p) => p.http && !p.hostNetwork && choices[p.id]?.mode === "host" && !portErrors[p.id]);
  const addressSuggestion = firstHttp ? `${hostname}:${choices[firstHttp.id].port}` : null;
  const valuesChanged =
    values.domain.trim() !== applied.domain.trim() ||
    values.email.trim() !== applied.email.trim() ||
    values.username.trim() !== applied.username.trim();
  const secretCount = env.filter((e) => e.secret).length;
  const emptyCount = env.filter((e) => !e.value.trim()).length;

  return (
    <div data-testid="template-wizard">
      <PageHeader
        title={
          <span className="flex min-w-0 items-center gap-3">
            <TemplateLogo template={template} source={source} size="sm" />
            <span className="truncate">{title}</span>
          </span>
        }
        description="Four short steps. You can change all of it later on the project page."
        actions={
          <Button variant="outline" className="h-9 max-md:h-11" onClick={cancel} disabled={submitting}>
            Cancel
          </Button>
        }
      />

      <PageBody className="space-y-6">
        <div className="mx-auto w-full max-w-3xl space-y-6">
          <ProjectBanner
            target={target}
            missingSlug={missingProject}
            cancelHref={deployHref(templateId)}
          />

          <Stepper step={step} reached={reached} invalid={invalidSteps} onSelect={(s) => goTo(s)} />

          <section
            ref={panelRef}
            data-testid={`wizard-step-${step}`}
            aria-labelledby="wizard-step-title"
            className="space-y-5"
          >
            <div className="space-y-1">
              <h2
                id="wizard-step-title"
                ref={headingRef}
                tabIndex={-1}
                className="text-base font-semibold tracking-tight text-foreground outline-none"
              >
                <span className="sr-only">
                  Step {step} of {LAST_STEP}:{" "}
                </span>
                {meta.title}
              </h2>
              <p className="text-sm text-muted-foreground">{meta.description}</p>
            </div>

            {step === 1 ? (
              <div className="space-y-5 rounded-xl border border-border bg-card p-4 sm:p-5">
                {target ? (
                  <div className="space-y-1.5">
                    <p className="text-sm font-medium text-foreground">Project</p>
                    <p className="text-sm text-muted-foreground">
                      {target.name}{" "}
                      <Link href={deployHref(templateId)} className="underline underline-offset-4 hover:text-foreground">
                        Use a new project instead
                      </Link>
                    </p>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <Label htmlFor="wizard-project-name">Project name</Label>
                    <Input
                      id="wizard-project-name"
                      data-testid="wizard-project-name"
                      value={projectName}
                      maxLength={80}
                      onChange={(e) => {
                        setProjectName(e.target.value);
                        clearServerError("projectName");
                        edit();
                      }}
                      autoComplete="off"
                      aria-invalid={projectError ? true : undefined}
                      aria-describedby="wizard-project-name-msg"
                      className="h-9 max-md:h-11"
                    />
                    {projectError ? (
                      <div id="wizard-project-name-msg" className="space-y-1.5">
                        <FieldError>{projectError}</FieldError>
                        {serverErrors.projectName && serverErrors.hint ? <FieldHint>{serverErrors.hint}</FieldHint> : null}
                        {nameIssues.projectSuggestion ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="max-md:h-10"
                            data-testid="wizard-use-suggested-name"
                            onClick={() => {
                              setProjectName(nameIssues.projectSuggestion!);
                              clearServerError("projectName");
                              edit();
                            }}
                          >
                            Use &ldquo;{nameIssues.projectSuggestion}&rdquo;
                          </Button>
                        ) : null}
                      </div>
                    ) : (
                      <FieldHint id="wizard-project-name-msg">Shown on Home and in Projects.</FieldHint>
                    )}
                  </div>
                )}

                <div className="space-y-1.5">
                  <Label htmlFor="wizard-stack-name">Stack name</Label>
                  <Input
                    id="wizard-stack-name"
                    data-testid="wizard-stack-name"
                    value={stackName}
                    maxLength={80}
                    onChange={(e) => {
                      setStackName(e.target.value);
                      clearServerError("stackName");
                      edit();
                    }}
                    placeholder={target ? template.id : "main"}
                    autoComplete="off"
                    spellCheck={false}
                    aria-invalid={stackError ? true : undefined}
                    aria-describedby="wizard-stack-name-msg"
                    className="h-9 font-mono max-md:h-11"
                  />
                  {stackError ? (
                    <div id="wizard-stack-name-msg" className="space-y-1.5">
                      <FieldError>{stackError}</FieldError>
                      {serverErrors.stackName && serverErrors.hint ? <FieldHint>{serverErrors.hint}</FieldHint> : null}
                      {nameIssues.stackSuggestion ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="max-md:h-10"
                          onClick={() => {
                            setStackName(nameIssues.stackSuggestion!);
                            clearServerError("stackName");
                            edit();
                          }}
                        >
                          Use &ldquo;{nameIssues.stackSuggestion}&rdquo;
                        </Button>
                      ) : null}
                    </div>
                  ) : (
                    <FieldHint id="wizard-stack-name-msg">
                      {target
                        ? `A project can hold several stacks. This one runs ${name}.`
                        : "The compose stack inside the project. Most apps need only one."}
                    </FieldHint>
                  )}
                </div>
              </div>
            ) : null}

            {step === 2 ? (
              <div className="space-y-4">
                {serverErrors.ports ? <ErrorNotice message={serverErrors.ports} hint={serverErrors.hint} /> : null}
                {overviewError ? (
                  <Notice tone="warning">
                    Home couldn&rsquo;t check which ports are already in use. {overviewError} Pick ports you know are free.
                  </Notice>
                ) : null}
                {points.error ? (
                  <ErrorNotice message={points.error.message} hint={points.error.hint} />
                ) : points.list.length === 0 ? (
                  <Notice>
                    This template doesn&rsquo;t publish any ports, so there&rsquo;s nothing to choose. You can publish a port
                    or add a domain later on the project page.
                  </Notice>
                ) : (
                  <ul className="space-y-3">
                    {points.list.map((p) => {
                      const c = choices[p.id] ?? { mode: "none" as const, port: "" };
                      const error = portErrors[p.id] ?? null;
                      const suggestion = error
                        ? suggestHostPort(
                            preferredHostPort(p),
                            new Set<string>([...used.keys(), ...reservedExcept(p.id)]),
                            p.protocol,
                          )
                        : null;
                      return (
                        <AccessRow
                          key={p.id}
                          point={p}
                          image={images.get(p.service) ?? null}
                          choice={c}
                          error={error}
                          suggestion={suggestion}
                          hostname={hostname}
                          onChange={(next) => setChoice(p.id, next)}
                        />
                      );
                    })}
                  </ul>
                )}
                {finalCompose.error ? (
                  <ErrorNotice message={finalCompose.error.message} hint={finalCompose.error.hint} />
                ) : null}
              </div>
            ) : null}

            {step === 3 ? (
              <div className="space-y-6">
                {usesDomain || usesEmail || usesUsername ? (
                  <div className="space-y-4 rounded-xl border border-border bg-card p-4 sm:p-5">
                    <div className="space-y-1">
                      <h3 className="text-sm font-medium text-foreground">Template values</h3>
                      <p className="text-sm text-muted-foreground">
                        Filled into the variables that use them. Values you edited and generated secrets are kept.
                      </p>
                    </div>
                    <div className="grid gap-4 sm:grid-cols-2">
                      {usesDomain ? (
                        <div className="space-y-1.5 sm:col-span-2">
                          <Label htmlFor="wizard-value-domain">Address</Label>
                          <Input
                            id="wizard-value-domain"
                            data-testid="wizard-value-domain"
                            value={values.domain}
                            onChange={(e) => setValues((v) => ({ ...v, domain: e.target.value }))}
                            placeholder={`${template.id}.localhost`}
                            autoComplete="off"
                            spellCheck={false}
                            className="h-9 font-mono max-md:h-11"
                          />
                          <div className="flex flex-wrap items-center gap-2">
                            <FieldHint>Where you&rsquo;ll open the app, without http://.</FieldHint>
                            {addressSuggestion && values.domain.trim() !== addressSuggestion ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                className="font-mono max-md:h-9"
                                onClick={() => setValues((v) => ({ ...v, domain: addressSuggestion }))}
                              >
                                Use {addressSuggestion}
                              </Button>
                            ) : null}
                          </div>
                        </div>
                      ) : null}
                      {usesEmail ? (
                        <div className="space-y-1.5">
                          <Label htmlFor="wizard-value-email">Email</Label>
                          <Input
                            id="wizard-value-email"
                            type="email"
                            value={values.email}
                            onChange={(e) => setValues((v) => ({ ...v, email: e.target.value }))}
                            placeholder="admin@example.com"
                            autoComplete="email"
                            className="h-9 max-md:h-11"
                          />
                        </div>
                      ) : null}
                      {usesUsername ? (
                        <div className="space-y-1.5">
                          <Label htmlFor="wizard-value-username">Username</Label>
                          <Input
                            id="wizard-value-username"
                            value={values.username}
                            onChange={(e) => setValues((v) => ({ ...v, username: e.target.value }))}
                            placeholder="Your Home username"
                            autoComplete="off"
                            spellCheck={false}
                            className="h-9 max-md:h-11"
                          />
                        </div>
                      ) : null}
                    </div>
                    {resolveError ? <ErrorNotice message={resolveError.error} hint={resolveError.hint} /> : null}
                    <div className="flex justify-end">
                      <Button
                        type="button"
                        variant="outline"
                        className="h-9 gap-1.5 max-md:h-11"
                        disabled={!valuesChanged || resolving}
                        onClick={() => void applyValues()}
                        data-testid="wizard-apply-values"
                      >
                        {resolving ? <Spinner /> : null}
                        Apply values
                      </Button>
                    </div>
                  </div>
                ) : null}

                <div className="space-y-2">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h3 className="text-sm font-medium text-foreground">Environment variables</h3>
                    <p className="text-xs tabular-nums text-muted-foreground">
                      {plural(env.length, "variable", "variables")}
                      {secretCount ? `, ${plural(secretCount, "secret", "secrets")}` : ""}
                      {emptyCount ? `, ${emptyCount} empty` : ""}
                    </p>
                  </div>
                  {serverErrors.env ? <ErrorNotice message={serverErrors.env} hint={serverErrors.hint} /> : null}
                  {env.length === 0 ? (
                    <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
                      This template doesn&rsquo;t need any environment variables.
                    </p>
                  ) : (
                    <ul className="divide-y divide-border rounded-xl border border-border bg-card px-4">
                      {env.map((row) => (
                        <EnvRow
                          key={row.key}
                          row={row}
                          revealed={revealed.has(row.key)}
                          onReveal={() => toggleReveal(row.key)}
                          onChange={(v) => setEnvValue(row.key, v)}
                          onRegenerate={() => regenerate(row.key)}
                        />
                      ))}
                    </ul>
                  )}
                </div>

                {mounts.length > 0 || serverErrors.mounts ? (
                  <div className="space-y-2">
                    <div className="space-y-1">
                      <h3 className="text-sm font-medium text-foreground">Config files</h3>
                      <p className="text-sm text-muted-foreground">
                        Written to the stack folder and mounted into the containers.
                      </p>
                    </div>
                    {serverErrors.mounts ? <ErrorNotice message={serverErrors.mounts} hint={serverErrors.hint} /> : null}
                    <ul className="space-y-4 rounded-xl border border-border bg-card p-4">
                      {mounts.map((m, i) => (
                        <MountEditor key={m.filePath} mount={m} index={i} onChange={(c) => setMountContent(m.filePath, c)} />
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            ) : null}

            {step === 4 ? (
              <div className="space-y-6">
                {serverErrors.general || serverErrors.compose ? (
                  <ErrorNotice
                    message={(serverErrors.general ?? serverErrors.compose)!}
                    hint={serverErrors.hint}
                    action={
                      serverErrors.compose && points.list.length > 0 ? (
                        <Button type="button" variant="outline" size="sm" onClick={() => show(2)}>
                          Review the ports
                        </Button>
                      ) : null
                    }
                  />
                ) : null}

                {template.setup.warnings.length > 0 ? (
                  <Notice tone="warning">
                    <ul className="space-y-1">
                      {template.setup.warnings.map((w) => (
                        <li key={w}>{w}</li>
                      ))}
                    </ul>
                  </Notice>
                ) : null}

                <dl className="divide-y divide-border rounded-xl border border-border bg-card text-sm">
                  <SummaryRow label="Project" onEdit={() => show(1)}>
                    {target ? (
                      <>
                        {target.name} <span className="text-muted-foreground">(existing)</span>
                      </>
                    ) : (
                      projectName.trim()
                    )}
                  </SummaryRow>
                  <SummaryRow label="Stack" onEdit={() => show(1)}>
                    <span className="font-mono">{stackName.trim() || (target ? template.id : "main")}</span>
                  </SummaryRow>
                  <SummaryRow label="Services">
                    <ul className="space-y-0.5">
                      {template.setup.services.map((s) => (
                        <li key={s.name} className="flex min-w-0 flex-wrap gap-x-2">
                          <span>{s.name}</span>
                          <span className="truncate font-mono text-xs text-muted-foreground">{s.image ?? "built from source"}</span>
                        </li>
                      ))}
                    </ul>
                  </SummaryRow>
                  <SummaryRow label="Access" onEdit={points.list.length > 0 ? () => show(2) : undefined}>
                    {points.list.length === 0 ? (
                      <span className="text-muted-foreground">No published ports</span>
                    ) : (
                      <ul className="space-y-0.5">
                        {points.list.map((p) => {
                          const c = choices[p.id];
                          return (
                            <li key={p.id} data-testid={`wizard-review-${portTestId(p).replace(/^wizard-/, "")}`}>
                              {p.service}{" "}
                              <span className="font-mono text-xs text-muted-foreground">
                                {p.target}/{p.protocol}
                              </span>{" "}
                              {p.hostNetwork ? (
                                <span className="text-muted-foreground">host networking</span>
                              ) : c?.mode === "host" ? (
                                <>
                                  on host port <span className="font-mono">{c.port}</span>
                                </>
                              ) : (
                                <span className="text-muted-foreground">not published</span>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </SummaryRow>
                  <SummaryRow label="Environment" onEdit={() => show(3)}>
                    {env.length === 0 ? (
                      <span className="text-muted-foreground">None</span>
                    ) : (
                      <details className="group">
                        <summary className="cursor-pointer list-none text-foreground marker:hidden [&::-webkit-details-marker]:hidden">
                          {plural(env.length, "variable", "variables")}
                          {secretCount ? `, ${plural(secretCount, "secret", "secrets")} hidden` : ""}
                          <span className="ml-1 text-xs text-muted-foreground underline underline-offset-4 group-open:hidden">Show</span>
                          <span className="ml-1 hidden text-xs text-muted-foreground underline underline-offset-4 group-open:inline">Hide</span>
                        </summary>
                        <ul className="mt-2 space-y-1">
                          {env.map((e) => (
                            <li key={e.key} className="flex min-w-0 items-center gap-2">
                              <span className="shrink-0 font-mono text-xs text-muted-foreground">{e.key}</span>
                              {e.secret ? (
                                <MaskedValue value={e.value} />
                              ) : (
                                <span className="truncate font-mono text-xs">{e.value || <em className="text-muted-foreground">empty</em>}</span>
                              )}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </SummaryRow>
                  {mounts.length > 0 ? (
                    <SummaryRow label="Files" onEdit={() => show(3)}>
                      <ul className="space-y-0.5">
                        {mounts.map((m) => (
                          <li key={m.filePath} className="truncate font-mono text-xs">
                            {m.filePath}
                          </li>
                        ))}
                      </ul>
                    </SummaryRow>
                  ) : null}
                </dl>

                <div className="space-y-2">
                  <h3 className="text-sm font-medium text-foreground">Compose file</h3>
                  <Tabs defaultValue="changes">
                    <TabsList>
                      <TabsTrigger value="changes" className="px-3 max-md:h-9">
                        Changes
                      </TabsTrigger>
                      <TabsTrigger value="file" className="px-3 max-md:h-9">
                        Full file
                      </TabsTrigger>
                    </TabsList>
                    <TabsContent value="changes" className="pt-2">
                      <ComposeDiff before={template.setup.compose} after={finalCompose.text} />
                    </TabsContent>
                    <TabsContent value="file" className="pt-2">
                      <ComposePreview value={finalCompose.text} height="360px" />
                    </TabsContent>
                  </Tabs>
                </div>

                <p className="text-sm text-muted-foreground">
                  Home writes the files to the project folder, pulls the images and starts the containers. You can follow
                  the log on the next page.
                </p>
              </div>
            ) : null}
          </section>

          <div className="flex items-center justify-between gap-3 border-t border-border pt-4">
            {step > 1 ? (
              <Button
                type="button"
                variant="outline"
                className="h-9 max-md:h-11"
                onClick={() => show((step - 1) as StepId)}
                disabled={submitting}
              >
                Back
              </Button>
            ) : (
              <Button type="button" variant="ghost" className="h-9 max-md:h-11" onClick={cancel}>
                Cancel
              </Button>
            )}
            {step < LAST_STEP ? (
              <Button
                type="button"
                data-testid="wizard-next"
                className="h-9 active:scale-[0.97] max-md:h-11"
                onClick={() => goTo((step + 1) as StepId)}
              >
                Next
              </Button>
            ) : (
              <Button
                type="button"
                data-testid="wizard-deploy"
                className="h-9 gap-1.5 active:scale-[0.97] max-md:h-11"
                disabled={submitting}
                onClick={() => void deploy()}
              >
                {submitting ? <Spinner /> : <Plus size={16} aria-hidden />}
                {submitting ? "Deploying…" : target ? `Add ${name}` : `Deploy ${name}`}
              </Button>
            )}
          </div>
        </div>
      </PageBody>

      <AlertDialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard this setup?</AlertDialogTitle>
            <AlertDialogDescription>
              Your names, ports and settings for {name} haven&rsquo;t been deployed yet. Leaving now discards them.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setDirty(false);
                router.push(templateHref(templateId, target?.slug));
              }}
            >
              Discard
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function SummaryRow({
  label,
  children,
  onEdit,
}: {
  label: string;
  children: ReactNode;
  onEdit?: () => void;
}) {
  return (
    <div className="grid gap-1 px-4 py-3 sm:grid-cols-[8rem_minmax(0,1fr)_auto] sm:items-start sm:gap-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-foreground">{children}</dd>
      {onEdit ? (
        <div className="max-sm:-mt-1">
          <Button type="button" variant="ghost" size="xs" onClick={onEdit} className="text-muted-foreground max-md:h-9" aria-label={`Edit ${label.toLowerCase()}`}>
            Edit
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function WizardSkeleton() {
  return (
    <div data-testid="template-wizard" aria-busy="true">
      <span className="sr-only" role="status">
        Loading template
      </span>
      <div className="flex items-center gap-3 border-b border-border px-4 py-5 md:px-6">
        <Skeleton className="size-8 rounded-[22%]" />
        <div className="space-y-2">
          <Skeleton className="h-5 w-48" />
          <Skeleton className="h-4 w-72 max-w-full" />
        </div>
      </div>
      <div className="px-4 py-5 md:px-6">
        <div className="mx-auto w-full max-w-3xl space-y-6">
          <div className="grid grid-cols-4 gap-2">
            {Array.from({ length: 4 }, (_, i) => (
              <div key={i} className="space-y-2">
                <Skeleton className="h-1 w-full rounded-full" />
                <Skeleton className="h-3 w-16" />
              </div>
            ))}
          </div>
          <div className="space-y-2">
            <Skeleton className="h-5 w-24" />
            <Skeleton className="h-4 w-64" />
          </div>
          <div className="space-y-4 rounded-xl border border-border bg-card p-5">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-9 w-full" />
          </div>
          <div className="flex justify-between border-t border-border pt-4">
            <Skeleton className="h-9 w-20" />
            <Skeleton className="h-9 w-20" />
          </div>
        </div>
      </div>
    </div>
  );
}
