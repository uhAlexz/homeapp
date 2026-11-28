"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useBreadcrumbs } from "@/components/shell/breadcrumbs";
import { AppIcon } from "@/components/app-icon";
import { useContextMenuRef } from "@/components/context-menu";
import {
  ArrowLeft,
  Code,
  Containers,
  Environment,
  External,
  Folder,
  Logs,
  Network,
  Plus,
  Volume,
  Warning,
} from "@/components/icons";
import { PageBody } from "@/components/page-header";
import { CopyButton, EmptyState, Spinner } from "@/components/projects/parts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { TemplateDomain, TemplateService } from "@/lib/templates/variables";
import { cn } from "@/lib/utils";
import { ComposePreview } from "./compose-preview";
import { ProjectBanner, type TargetProject } from "./project-banner";
import {
  deployHref,
  displayName,
  externalUrl,
  formatDate,
  templateHref,
  type CatalogSource,
  type TemplateSummary,
} from "./shared";
import { Stars } from "./template-card";
import { TemplateLogo } from "./template-logo";

/** What the details page needs (no env values: generated secrets stay out of the page payload). */
export interface TemplateOverview extends TemplateSummary {
  compose: string;
  services: TemplateService[];
  domains: TemplateDomain[];
  mountPaths: string[];
  envCount: number;
  secretCount: number;
  warnings: string[];
}

const MAX_VOLUMES = 4;

function portLabel(p: TemplateService["ports"][number]): string {
  const proto = p.protocol === "udp" ? "/udp" : "";
  const ip = p.hostIp ? `${p.hostIp}:` : "";
  return p.published ? `${ip}${p.published}:${p.target}${proto}` : `${p.target}${proto}`;
}

function ServiceRow({ service, domains }: { service: TemplateService; domains: TemplateDomain[] }) {
  const web = domains.filter((d) => d.service === service.name);
  const volumes = service.volumes.slice(0, MAX_VOLUMES);
  const moreVolumes = service.volumes.length - volumes.length;
  return (
    <li className="flex min-w-0 gap-3 rounded-xl border border-border bg-card p-4">
      <AppIcon image={service.image ?? service.name} name={service.name} size="sm" />
      <div className="min-w-0 flex-1 space-y-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-foreground">{service.name}</p>
          <p className="truncate font-mono text-xs text-muted-foreground" title={service.image ?? undefined}>
            {service.image ?? "Built from source"}
          </p>
        </div>
        <dl className="grid gap-1.5 text-xs text-muted-foreground">
          {web.length > 0 ? (
            <div className="flex min-w-0 items-start gap-2">
              <dt className="flex shrink-0 items-center gap-1">
                <Network size={12} aria-hidden />
                <span className="sr-only">Web interface</span>
              </dt>
              <dd className="min-w-0">
                Web interface on port{" "}
                {web.map((d, i) => (
                  <span key={`${d.port}-${i}`} className="font-mono text-foreground">
                    {i > 0 ? ", " : ""}
                    {d.port}
                  </span>
                ))}
              </dd>
            </div>
          ) : null}
          <div className="flex min-w-0 items-start gap-2">
            <dt className="flex shrink-0 items-center gap-1 pt-0.5">
              <Containers size={12} aria-hidden />
              <span className="sr-only">Published ports</span>
            </dt>
            <dd className="flex min-w-0 flex-wrap gap-1">
              {service.ports.length === 0 ? (
                <span>No ports published by default</span>
              ) : (
                service.ports.map((p, i) => (
                  <Badge key={`${portLabel(p)}-${i}`} variant="outline" className="font-mono font-normal text-muted-foreground">
                    {portLabel(p)}
                  </Badge>
                ))
              )}
            </dd>
          </div>
          {service.volumes.length > 0 ? (
            <div className="flex min-w-0 items-start gap-2">
              <dt className="flex shrink-0 items-center gap-1 pt-0.5">
                <Volume size={12} aria-hidden />
                <span className="sr-only">Volumes</span>
              </dt>
              <dd className="min-w-0 space-y-0.5">
                {volumes.map((v, i) => (
                  <p key={`${v.target}-${i}`} className="truncate font-mono" title={`${v.source ?? "anonymous"} → ${v.target}`}>
                    {v.source ?? "anonymous"}
                    <span aria-hidden="true"> → </span>
                    <span className="sr-only"> mounted at </span>
                    {v.target}
                    {v.readOnly ? <span className="text-muted-foreground"> (read-only)</span> : null}
                  </p>
                ))}
                {moreVolumes > 0 ? <p>and {moreVolumes} more</p> : null}
              </dd>
            </div>
          ) : null}
        </dl>
      </div>
    </li>
  );
}

function LinkButton({ href, icon: Icon, children }: { href: string; icon: typeof Network; children: string }) {
  return (
    <Button asChild variant="outline" className="h-9 gap-1.5 max-md:h-11">
      <a href={href} target="_blank" rel="noopener noreferrer">
        <Icon size={16} aria-hidden />
        {children}
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
    </Button>
  );
}

function Fact({ icon: Icon, label, value }: { icon: typeof Network; label: string; value: string }) {
  return (
    <div className="flex items-start gap-3">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground">
        <Icon size={16} aria-hidden />
      </span>
      <div className="min-w-0">
        <dt className="text-xs text-muted-foreground">{label}</dt>
        <dd className="text-sm tabular-nums text-foreground">{value}</dd>
      </div>
    </div>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function TemplateDetailView({
  template: t,
  source,
  target,
  missingProject,
}: {
  template: TemplateOverview;
  source: CatalogSource | null;
  target: TargetProject | null;
  missingProject: string | null;
}) {
  const router = useRouter();
  const name = displayName(t);
  const projectSlug = target?.slug ?? null;
  const deploy = deployHref(t.id, projectSlug);
  const website = externalUrl(t.links.website);
  const github = externalUrl(t.links.github);
  const docs = externalUrl(t.links.docs);
  const updated = formatDate(t.lastActivity);
  const blueprint = `https://github.com/Dokploy/templates/tree/main/blueprints/${encodeURIComponent(t.id)}`;
  useBreadcrumbs([
    { title: "Templates", href: "/templates" },
    { title: name, href: `/templates/${encodeURIComponent(t.id)}` },
  ]);

  const menuRef = useContextMenuRef<HTMLElement>(
    () => [
      { label: `Deploy ${name}`, icon: Plus, onSelect: () => router.push(deploy) },
      website
        ? {
            label: "Open website",
            icon: External,
            onSelect: () => {
              window.open(website, "_blank", "noopener,noreferrer");
            },
          }
        : null,
    ],
    { label: name },
  );

  return (
    <div data-testid="template-detail">
      <header ref={menuRef} className="space-y-4 border-b border-border px-4 py-5 md:px-6">
        <Button asChild variant="ghost" size="sm" className="-ml-2 gap-1 text-muted-foreground max-md:h-10">
          <Link href={projectSlug ? `/templates?project=${encodeURIComponent(projectSlug)}` : "/templates"}>
            <ArrowLeft size={14} aria-hidden />
            All templates
          </Link>
        </Button>
        <div className="flex min-w-0 items-start gap-4">
          <TemplateLogo template={t} source={source} size="lg" />
          <div className="min-w-0 flex-1 space-y-1">
            <h1 className="text-xl font-semibold tracking-tight text-balance">{name}</h1>
            <p className="max-w-prose text-sm text-muted-foreground text-pretty">
              {t.description || t.tagline || "No description yet."}
            </p>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 pt-1">
              {t.version ? (
                <Badge variant="outline" className="font-mono font-normal text-muted-foreground">
                  {t.version}
                </Badge>
              ) : null}
              <Stars value={t.stars} />
              {updated ? <span className="text-xs text-muted-foreground">Updated {updated}</span> : null}
              {t.tags.length > 0 ? (
                <span className="flex flex-wrap gap-1" aria-label="Tags">
                  {t.tags.map((tag) => (
                    <Badge key={tag} variant="secondary" asChild className="font-normal">
                      <Link href={`/templates?tag=${encodeURIComponent(tag)}${projectSlug ? `&project=${encodeURIComponent(projectSlug)}` : ""}`}>
                        {tag}
                      </Link>
                    </Badge>
                  ))}
                </span>
              ) : null}
            </div>
          </div>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          <Button asChild data-testid="template-deploy" className="h-9 gap-1.5 active:scale-[0.97] max-md:h-11">
            <Link href={deploy}>
              <Plus size={16} aria-hidden />
              {target ? `Add ${name} to ${target.name}` : `Deploy ${name}`}
            </Link>
          </Button>
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
            {website ? <LinkButton href={website} icon={Network}>Website</LinkButton> : null}
            {github ? <LinkButton href={github} icon={Code}>GitHub</LinkButton> : null}
            {docs ? <LinkButton href={docs} icon={Logs}>Docs</LinkButton> : null}
          </div>
        </div>
      </header>

      <PageBody className="@container space-y-6">
        <ProjectBanner target={target} missingSlug={missingProject} cancelHref={templateHref(t.id)} />

        <div className="grid gap-6 @4xl:grid-cols-[minmax(0,1fr)_18rem]">
          <div className="min-w-0 space-y-8">
            <section aria-labelledby="what-you-get" className="space-y-3">
              <div className="space-y-1">
                <h2 id="what-you-get" className="text-sm font-medium text-foreground">
                  What you get
                </h2>
                <p className="text-sm text-muted-foreground">
                  {t.services.length === 0
                    ? "Home couldn't read the services of this template. Check the compose file below."
                    : `${plural(t.services.length, "container", "containers")}, set up and wired together for you.`}
                </p>
              </div>
              {t.services.length > 0 ? (
                <ul className="grid gap-3 @2xl:grid-cols-2">
                  {t.services.map((s) => (
                    <ServiceRow key={s.name} service={s} domains={t.domains} />
                  ))}
                </ul>
              ) : null}
            </section>

            <section aria-labelledby="compose-file" className="space-y-3">
              <div className="flex items-end justify-between gap-2">
                <div className="space-y-1">
                  <h2 id="compose-file" className="text-sm font-medium text-foreground">
                    Compose file
                  </h2>
                  <p className="text-sm text-muted-foreground">
                    Read-only. You choose ports and settings in the next step.
                  </p>
                </div>
                <CopyButton value={t.compose} label="Copy compose file" className="size-8 max-md:size-10" />
              </div>
              <ComposePreview value={t.compose} />
            </section>
          </div>

          <aside className="min-w-0 space-y-4">
            {t.warnings.length > 0 ? (
              <section
                aria-labelledby="template-warnings"
                className="space-y-2 rounded-xl border border-status-warning/40 bg-status-warning/5 p-4"
              >
                <h2 id="template-warnings" className="flex items-center gap-2 text-sm font-medium text-foreground">
                  <Warning size={16} aria-hidden className="text-status-warning" />
                  Before you deploy
                </h2>
                <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                  {t.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              </section>
            ) : null}

            <section aria-labelledby="template-setup" className="space-y-4 rounded-xl border border-border bg-card p-4">
              <h2 id="template-setup" className="text-sm font-medium text-foreground">
                Setup
              </h2>
              <dl className="space-y-3">
                <Fact icon={Containers} label="Containers" value={String(t.services.length)} />
                <Fact
                  icon={Environment}
                  label="Environment"
                  value={
                    t.envCount === 0
                      ? "Nothing to configure"
                      : `${plural(t.envCount, "variable", "variables")}${t.secretCount ? `, ${plural(t.secretCount, "secret", "secrets")} generated` : ""}`
                  }
                />
                <Fact
                  icon={Folder}
                  label="Files"
                  value={t.mountPaths.length === 0 ? "None" : plural(t.mountPaths.length, "config file", "config files")}
                />
                <Fact
                  icon={Network}
                  label="Access"
                  value={
                    t.domains.length > 0
                      ? `Web on port ${[...new Set(t.domains.map((d) => d.port))].join(", ")}`
                      : "Ports from the compose file"
                  }
                />
              </dl>
            </section>

            <section aria-labelledby="template-source" className="space-y-2 rounded-xl border border-border bg-card p-4 text-sm">
              <h2 id="template-source" className="font-medium text-foreground">
                Source
              </h2>
              <p className="text-muted-foreground">
                Template{" "}
                <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground" data-context-copy={t.id} data-context-copy-label="Copy template ID">
                  {t.id}
                </code>{" "}
                from the{" "}
                <a href={blueprint} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4 hover:text-foreground">
                  Dokploy templates
                </a>{" "}
                (MIT){t.selfhstSlug ? (
                  <>
                    , details from{" "}
                    <a
                      href={`https://selfh.st/apps/?search=${encodeURIComponent(t.selfhstSlug)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline underline-offset-4 hover:text-foreground"
                    >
                      selfh.st
                    </a>
                  </>
                ) : null}
                .
              </p>
            </section>
          </aside>
        </div>
      </PageBody>
    </div>
  );
}

/** Error state for /templates/[id] (not found, download failed, invalid template). */
export function TemplateDetailError({
  id,
  error,
  hint,
  status,
}: {
  id: string;
  error: string;
  hint?: string;
  status: number;
}) {
  const router = useRouter();
  const [retrying, setRetrying] = useState(false);
  const notFound = status === 404 || status === 400;
  return (
    <div data-testid="template-detail-error">
      <PageBody>
        <EmptyState
          icon={Warning}
          tone="error"
          title={notFound ? "Template not found" : "Couldn't load this template"}
          description={
            <>
              {notFound ? `There's no template called “${id}”.` : error}
              {hint ? <span className="mt-1 block">{hint}</span> : null}
            </>
          }
          action={
            <div className="flex flex-wrap justify-center gap-2">
              {notFound ? null : (
                <Button
                  variant="outline"
                  className={cn("h-9 gap-1.5 max-md:h-11")}
                  disabled={retrying}
                  onClick={() => {
                    setRetrying(true);
                    router.refresh();
                    window.setTimeout(() => setRetrying(false), 1500);
                  }}
                >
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
