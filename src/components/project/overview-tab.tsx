"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import {
  Apps,
  Code,
  Compose,
  Containers,
  Cpu,
  Environment,
  GitBranch,
  Layers,
  Logs,
  Memory,
  Plus,
  type IconComponent,
} from "@/components/icons";
import { StatusDot, statusLabel } from "@/components/status-dot";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatBytes, formatPercent } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useProject } from "./project-context";
import { Panel } from "./panel";
import {
  DeploymentStatusDot,
  deploymentHref,
  deploymentStatusLabel,
  ErrorCallout,
  otherContainers,
  projectHref,
  RelativeTime,
  runningText,
  SOURCE_LABEL,
  triggerLabel,
} from "./shared";
import { useProjectDeployments } from "./use-project-deployments";

const LINK_ROW =
  "flex min-w-0 items-center gap-3 rounded-lg px-2 py-2 -mx-2 outline-none transition-colors duration-150 ease-standard hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/50 max-md:min-h-11 motion-reduce:transition-none";

export function OverviewTab() {
  const { detail } = useProject();
  const { project, group, stacks } = detail;
  const slug = project.slug;
  const others = otherContainers(detail);
  const isEmpty = stacks.length === 0 && (group?.containers.length ?? 0) === 0;

  if (isEmpty) return <GettingStarted slug={slug} />;

  return (
    <div className="grid gap-4 lg:grid-cols-3" data-testid="project-overview">
      <Panel
        title="Status"
        description={runningText(group?.runningCount ?? 0, group?.total ?? 0)}
        className="lg:col-span-2"
        actions={
          <Button asChild variant="ghost" size="sm" className="h-7 text-[13px] text-muted-foreground max-md:h-11">
            <Link href={projectHref(slug, "containers")}>View containers</Link>
          </Button>
        }
      >
        <ul className="divide-y divide-border">
          {stacks.map((stack) => {
            const s = stack.summary;
            const status = s?.status ?? "empty";
            return (
              <li key={stack.id}>
                <Link href={`${projectHref(slug, "containers")}#stack-${stack.slug}`} className={LINK_ROW}>
                  <StatusDot status={status} label={statusLabel(status)} />
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-sm text-foreground">{stack.name}</span>
                      <Badge variant="outline" className="shrink-0 font-normal text-muted-foreground">
                        {SOURCE_LABEL[stack.source]}
                      </Badge>
                    </span>
                    <span className="block truncate font-mono text-xs text-muted-foreground">{stack.composeProject}</span>
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    {runningText(s?.runningCount ?? 0, s?.containerCount ?? 0)}
                  </span>
                </Link>
              </li>
            );
          })}
          {others.length > 0 ? (
            <li>
              <Link href={`${projectHref(slug, "containers")}#other-containers`} className={LINK_ROW}>
                <Containers size={16} aria-hidden className="shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-sm text-foreground">Other containers</span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {runningText(others.filter((c) => c.state === "running").length, others.length)}
                </span>
              </Link>
            </li>
          ) : null}
          {stacks.length === 0 ? (
            <li className="pt-3 text-sm text-muted-foreground">
              No stacks yet. These containers are assigned by hand.{" "}
              <Link href={`${projectHref(slug, "containers")}?add=1`} className="text-foreground underline underline-offset-2">
                Add a stack
              </Link>{" "}
              to deploy from Home.
            </li>
          ) : null}
        </ul>
      </Panel>

      <Panel title="Resources" description="Running containers right now">
        <dl className="grid grid-cols-2 gap-3 lg:grid-cols-1 xl:grid-cols-2">
          <Metric icon={Cpu} label="CPU" value={formatPercent(group?.cpuPercent ?? 0, 1)} />
          <Metric icon={Memory} label="Memory" value={formatBytes(group?.memBytes ?? 0)} />
          <Metric icon={Containers} label="Containers" value={String(group?.total ?? 0)} />
          <Metric icon={Compose} label="Stacks" value={String(stacks.length)} />
        </dl>
      </Panel>

      <LatestDeployments slug={slug} />

      <Panel title="Quick actions">
        <div className="grid gap-1">
          <QuickLink href={`${projectHref(slug, "containers")}?add=1`} icon={Plus} label="Add a stack" />
          <QuickLink href={`/templates?project=${encodeURIComponent(slug)}`} icon={Apps} label="Deploy a template" />
          <QuickLink href={projectHref(slug, "logs")} icon={Logs} label="View logs" />
          <QuickLink href={projectHref(slug, "environment")} icon={Environment} label="Edit environment" />
          <QuickLink href={projectHref(slug, "deployments")} icon={Layers} label="Deployment history" />
        </div>
      </Panel>
    </div>
  );
}

function Metric({ icon: Icon, label, value }: { icon: IconComponent; label: string; value: string }) {
  return (
    <div className="rounded-lg border border-border px-3 py-2.5">
      <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Icon size={14} aria-hidden />
        {label}
      </dt>
      <dd className="mt-1 text-lg font-semibold tracking-tight tabular-nums">{value}</dd>
    </div>
  );
}

function QuickLink({ href, icon: Icon, label }: { href: string; icon: IconComponent; label: string }) {
  return (
    <Link href={href} className={cn(LINK_ROW, "text-sm text-muted-foreground hover:text-foreground")}>
      <Icon size={16} aria-hidden className="shrink-0" />
      <span className="truncate">{label}</span>
    </Link>
  );
}

function LatestDeployments({ slug }: { slug: string }) {
  const { detail } = useProject();
  const { deployments, error, reload } = useProjectDeployments({ limit: 3 });

  let body: ReactNode;
  if (deployments === null && error === null) {
    body = (
      <div className="space-y-2" aria-busy="true">
        <span className="sr-only">Loading deployments</span>
        {Array.from({ length: 3 }, (_, i) => (
          <Skeleton key={i} className="h-10 w-full rounded-lg" />
        ))}
      </div>
    );
  } else if (deployments !== null && deployments.length === 0) {
    body = (
      <p className="text-sm text-muted-foreground">
        {detail.stacks.length === 0
          ? "Deployments show up here once the project has a stack."
          : "No deployments yet. Use Redeploy above to run the first one."}
      </p>
    );
  } else {
    body = (
      <>
        {error ? (
          <ErrorCallout
            className="mb-3"
            message={error.message}
            hint={error.hint ?? "Check that Home is reachable, then try again."}
            action={
              <Button variant="outline" size="sm" className="h-7 max-md:h-11" onClick={() => void reload()}>
                Try again
              </Button>
            }
          />
        ) : null}
        <ul className="divide-y divide-border">
          {(deployments ?? []).map((d) => (
            <li key={d.id}>
              <Link href={deploymentHref(slug, d.id)} className={LINK_ROW}>
                <DeploymentStatusDot status={d.status} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-foreground">
                    {d.summary ?? deploymentStatusLabel(d.status)}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">{d.stackName}</span>
                </span>
                <Badge variant="outline" className="shrink-0 font-normal text-muted-foreground max-sm:hidden">
                  {triggerLabel(d.trigger)}
                </Badge>
                <RelativeTime value={d.startedAt as Date | string} className="shrink-0 text-xs text-muted-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      </>
    );
  }

  return (
    <Panel
      title="Latest deployments"
      className="lg:col-span-2"
      actions={
        <Button asChild variant="ghost" size="sm" className="h-7 text-[13px] text-muted-foreground max-md:h-11">
          <Link href={projectHref(slug, "deployments")}>View all</Link>
        </Button>
      }
    >
      {body}
    </Panel>
  );
}

const START_OPTIONS: { id: string; title: string; description: string; icon: IconComponent; href: (slug: string) => string }[] = [
  {
    id: "editor",
    title: "Write a compose file",
    description: "Paste or write YAML in the editor. Home validates it and deploys it.",
    icon: Code,
    href: (slug) => `${projectHref(slug, "containers")}?add=editor`,
  },
  {
    id: "template",
    title: "From a template",
    description: "Pick one of hundreds of self-hosted apps with sensible defaults.",
    icon: Apps,
    href: (slug) => `/templates?project=${encodeURIComponent(slug)}`,
  },
  {
    id: "local",
    title: "Existing compose file",
    description: "Point Home at a compose file that's already on this machine.",
    icon: Compose,
    href: (slug) => `${projectHref(slug, "containers")}?add=local`,
  },
  {
    id: "assign",
    title: "Assign running containers",
    description: "Group containers you already run, without a compose file.",
    icon: Containers,
    href: (slug) => `${projectHref(slug, "containers")}?assign=1`,
  },
];

/** Empty project: one clear next step, with the ways to add a stack. */
function GettingStarted({ slug }: { slug: string }) {
  return (
    <section
      aria-labelledby="getting-started-title"
      data-testid="project-getting-started"
      className="rounded-xl border border-dashed border-border px-4 py-8 sm:px-8"
    >
      <div className="mx-auto max-w-3xl">
        <div className="flex flex-col items-center gap-2 text-center">
          <span className="flex size-10 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground">
            <Layers size={20} aria-hidden />
          </span>
          <h2 id="getting-started-title" className="text-base font-medium">
            Add your first stack
          </h2>
          <p className="max-w-md text-sm text-muted-foreground">
            A stack is a compose project. Add one to deploy containers into this project.
          </p>
          <Button asChild className="mt-2 h-9 gap-1.5 max-md:h-11" data-testid="getting-started-add-stack">
            <Link href={`${projectHref(slug, "containers")}?add=1`}>
              <Plus size={16} aria-hidden />
              Add a stack
            </Link>
          </Button>
        </div>

        <ul className="mt-8 grid gap-3 sm:grid-cols-2">
          {START_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            return (
              <li key={opt.id}>
                <Link
                  href={opt.href(slug)}
                  className="flex h-full items-start gap-3 rounded-xl border border-border bg-card p-4 outline-none transition-colors duration-150 ease-standard hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring/50 motion-reduce:transition-none"
                >
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground">
                    <Icon size={16} aria-hidden />
                  </span>
                  <span className="min-w-0 space-y-0.5">
                    <span className="block text-sm font-medium text-foreground">{opt.title}</span>
                    <span className="block text-xs text-muted-foreground">{opt.description}</span>
                  </span>
                </Link>
              </li>
            );
          })}
          <li className="sm:col-span-2">
            <div
              aria-disabled="true"
              className="flex items-start gap-3 rounded-xl border border-border p-4 opacity-60"
              title="Git deploys are coming next"
            >
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground">
                <GitBranch size={16} aria-hidden />
              </span>
              <span className="min-w-0 space-y-0.5">
                <span className="flex items-center gap-2 text-sm font-medium text-foreground">
                  From Git
                  <Badge variant="outline" className="font-normal text-muted-foreground">
                    Coming soon
                  </Badge>
                </span>
                <span className="block text-xs text-muted-foreground">Git deploys are coming next.</span>
              </span>
            </div>
          </li>
        </ul>
      </div>
    </section>
  );
}
