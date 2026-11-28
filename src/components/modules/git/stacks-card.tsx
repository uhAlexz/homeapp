"use client";

/**
 * "Git-deployed stacks": every stack with source "git" across projects — repo,
 * branch, update mode, last commit, latest deployment — with a per-row
 * "Check now" (POST /api/stacks/<id>/git/check) that enqueues a deploy when
 * the remote head moved. Rows link to their project; right-click offers the
 * same actions via the app context menu.
 */

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ContextMenuTarget, copyText } from "@/components/context-menu";
import { Copy, External, GitBranch, Logs, Restart } from "@/components/icons";
import {
  deploymentHref,
  deploymentStatusLabel,
  DeploymentStatusDot,
  projectHref,
  RelativeTime,
  toastApiError,
  triggerLabel,
} from "@/components/project/shared";
import { ErrorPanel, type ApiErrorInfo } from "@/components/project/tabs/tab-shared";
import { EmptyState, Spinner } from "@/components/projects/parts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiFetch } from "@/lib/api-client";
import type { GitStackListItem } from "@/lib/git/service";

interface CheckResult {
  checked: true;
  changed: boolean;
  remoteSha: string;
  remoteMessage: string;
  deploymentId: string | null;
}

export function GitStacksCard({
  stacks,
  loading,
  error,
  onRetry,
  onChanged,
}: {
  stacks: GitStackListItem[] | null;
  loading: boolean;
  error: ApiErrorInfo | null;
  onRetry: () => void;
  /** Reload the list (a check may have enqueued a deployment). */
  onChanged: () => void;
}) {
  const router = useRouter();
  /** Row action in flight, keyed by stack id. */
  const [busy, setBusy] = useState<Record<string, "check" | undefined>>({});

  async function check(s: GitStackListItem) {
    if (busy[s.stackId]) return;
    setBusy((b) => ({ ...b, [s.stackId]: "check" }));
    const out = await apiFetch<CheckResult>(`/api/stacks/${encodeURIComponent(s.stackId)}/git/check`, {
      method: "POST",
    });
    setBusy((b) => ({ ...b, [s.stackId]: undefined }));
    if (!out.ok) {
      toastApiError(out, "Couldn't check for updates.");
      return;
    }
    const r = out.data;
    if (r.changed) {
      toast.success(`Deploying ${r.remoteSha.slice(0, 7)}`, {
        ...(r.remoteMessage ? { description: r.remoteMessage } : {}),
        ...(r.deploymentId
          ? {
              action: {
                label: "View",
                onClick: () => router.push(deploymentHref(s.projectSlug, r.deploymentId!)),
              },
            }
          : {}),
      });
    } else {
      toast.success("Up to date", {
        description: `${s.repo}@${s.branch} is already on ${r.remoteSha.slice(0, 7)}.`,
      });
    }
    onChanged();
  }

  let content;
  if (loading && !stacks) {
    content = (
      <div className="grid gap-2" aria-busy="true">
        <span className="sr-only">Loading git stacks</span>
        <Skeleton className="h-11 w-full rounded-lg" />
        <Skeleton className="h-11 w-full rounded-lg" />
        <Skeleton className="h-11 w-full rounded-lg" />
      </div>
    );
  } else if (error && !stacks) {
    content = (
      <ErrorPanel
        title="Couldn't load the git stacks"
        error={error}
        onRetry={onRetry}
        testId="git-stacks-error"
      />
    );
  } else if (!stacks || stacks.length === 0) {
    content = (
      <EmptyState
        icon={GitBranch}
        title="No git stacks yet"
        description="Deploy a repository above — the stack shows up here with its deployments."
      />
    );
  } else {
    content = (
      <div className="overflow-x-auto rounded-lg border border-border" data-testid="git-stacks-table">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Stack</TableHead>
              <TableHead>Repository</TableHead>
              <TableHead className="hidden lg:table-cell">Updates</TableHead>
              <TableHead className="hidden md:table-cell">Commit</TableHead>
              <TableHead>Latest deployment</TableHead>
              <TableHead className="w-0">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {stacks.map((s) => {
              const checking = busy[s.stackId] === "check";
              const dep = s.latestDeployment;
              return (
                <ContextMenuTarget
                  key={s.stackId}
                  label={`${s.name} (${s.repo})`}
                  items={() => [
                    {
                      label: "Open project",
                      icon: External,
                      onSelect: () =>
                        router.push(`${projectHref(s.projectSlug, "containers")}#stack-${s.stackSlug}`),
                    },
                    { label: `Copy ${s.repo}`, icon: Copy, onSelect: () => void copyText(s.repo) },
                    ...(dep
                      ? [
                          {
                            label: "View latest deployment",
                            icon: Logs,
                            onSelect: () => router.push(deploymentHref(s.projectSlug, dep.id)),
                          },
                        ]
                      : []),
                    { label: "Check now", icon: Restart, onSelect: () => void check(s) },
                  ]}
                >
                  <TableRow data-testid={`git-stack-row-${s.stackId}`}>
                    {/* Stack → project link */}
                    <TableCell>
                      <Link
                        href={`${projectHref(s.projectSlug, "containers")}#stack-${s.stackSlug}`}
                        className="font-medium underline-offset-2 hover:underline"
                      >
                        {s.name}
                      </Link>
                      <span className="block truncate text-xs text-muted-foreground">{s.projectName}</span>
                    </TableCell>
                    {/* repo@branch + compose file */}
                    <TableCell>
                      <div className="flex min-w-0 items-center gap-1.5">
                        <code className="truncate font-mono text-[13px]">{s.repo}</code>
                        <Badge variant="outline" className="gap-1 font-normal">
                          <GitBranch size={11} aria-hidden />
                          <span className="font-mono text-xs">{s.branch}</span>
                        </Badge>
                      </div>
                      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                        <code className="truncate font-mono">{s.composeFile}</code>
                        <span className="truncate">{s.providerName ? `via ${s.providerName}` : "connection removed"}</span>
                      </span>
                    </TableCell>
                    {/* How updates land */}
                    <TableCell className="hidden lg:table-cell">
                      <div className="flex flex-wrap items-center gap-1">
                        {s.autoDeploy ? (
                          <Badge variant="secondary" className="font-normal">
                            On push
                          </Badge>
                        ) : null}
                        {s.pollIntervalMin ? (
                          <Badge variant="outline" className="font-normal">
                            {s.pollIntervalMin === 60 ? "Every hour" : `Every ${s.pollIntervalMin} min`}
                          </Badge>
                        ) : null}
                        {!s.autoDeploy && !s.pollIntervalMin ? (
                          <Badge variant="outline" className="font-normal text-muted-foreground">
                            Manual
                          </Badge>
                        ) : null}
                      </div>
                    </TableCell>
                    {/* Last deployed commit */}
                    <TableCell className="hidden md:table-cell">
                      {s.lastCommitSha ? (
                        <code
                          className="font-mono text-xs"
                          title={s.lastCommitSha}
                          data-context-copy={s.lastCommitSha}
                          data-context-copy-label="Copy commit SHA"
                        >
                          {s.lastCommitSha.slice(0, 7)}
                        </code>
                      ) : (
                        <span className="text-xs text-muted-foreground">Not deployed</span>
                      )}
                    </TableCell>
                    {/* Latest deployment status + when */}
                    <TableCell>
                      {dep ? (
                        <>
                          <Link
                            href={deploymentHref(s.projectSlug, dep.id)}
                            className="flex items-center gap-1.5 underline-offset-2 hover:underline"
                          >
                            <DeploymentStatusDot status={dep.status} />
                            <span className="text-sm">{deploymentStatusLabel(dep.status)}</span>
                            <RelativeTime
                              value={dep.finishedAt ?? dep.startedAt}
                              className="text-xs text-muted-foreground"
                            />
                          </Link>
                          <span className="block text-xs text-muted-foreground">{triggerLabel(dep.trigger)}</span>
                        </>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center justify-end gap-1">
                        <Button
                          variant="outline"
                          size="sm"
                          className="max-md:h-11"
                          disabled={checking}
                          onClick={() => void check(s)}
                          data-testid={`git-check-${s.stackId}`}
                        >
                          {checking ? <Spinner /> : <Restart size={14} aria-hidden />}
                          Check now
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                </ContextMenuTarget>
              );
            })}
          </TableBody>
        </Table>
      </div>
    );
  }

  return (
    <Card data-testid="git-stacks-card">
      <CardHeader>
        <CardTitle>Git-deployed stacks</CardTitle>
        <CardDescription>
          Stacks cloned from a repository. Pushes and commit checks redeploy them.
        </CardDescription>
      </CardHeader>
      <CardContent>{content}</CardContent>
    </Card>
  );
}
