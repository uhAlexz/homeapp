"use client";

/**
 * The Git "Source" section of a stack card (stack.source === "git"): repo +
 * branch + compose file, last deployed commit and check time, the push webhook
 * (URL, secret hint, rotate) and the auto-deploy / poll controls. Lives inside
 * StackCard between the header and the container table. Backed by
 * GET/PATCH /api/stacks/<id>/git, POST .../git/check and .../git/rotate-secret.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { GitBranch, Restart, Shield } from "@/components/icons";
import { PROVIDERS } from "@/components/integrations/providers";
import { CopyButton, Spinner } from "@/components/projects/parts";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { apiFetch } from "@/lib/api-client";
import type { GitSettingsView } from "@/lib/git/service";
import type { IntegrationView } from "@/lib/integrations/service";
import { useProject } from "../project-context";
import { deploymentHref, RelativeTime, toastApiError, type ProjectStack } from "../shared";
import { ErrorPanel, useApiGet } from "../tabs/tab-shared";
import { GIT_POLL_OPTIONS } from "./git-source-form";

interface CheckResult {
  checked: true;
  changed: boolean;
  remoteSha: string;
  remoteMessage: string;
  deploymentId: string | null;
}

export function StackSourceCard({ stack }: { stack: ProjectStack }) {
  const { detail, refresh } = useProject();
  const router = useRouter();
  const gitUrl = `/api/stacks/${encodeURIComponent(stack.id)}/git`;
  const gitQ = useApiGet<{ git: GitSettingsView }>(gitUrl);
  const integrationsQ = useApiGet<{ integrations: IntegrationView[] }>("/api/integrations");
  const [overrides, setOverrides] = useState<Partial<GitSettingsView>>({});
  const [patching, setPatching] = useState(false);
  const [busy, setBusy] = useState<"check" | "rotate" | null>(null);
  const [confirmRotate, setConfirmRotate] = useState(false);

  const git = gitQ.data?.git ? { ...gitQ.data.git, ...overrides } : null;
  const integration = git?.integrationId
    ? integrationsQ.data?.integrations.find((i) => i.id === git.integrationId)
    : undefined;
  const providerLabel = integration ? PROVIDERS[integration.kind].label : "your Git provider";

  async function settle() {
    await gitQ.reload();
    setOverrides({});
  }

  /** Optimistic PATCH of autoDeploy / pollIntervalMin — reverts + toasts on failure. */
  async function patchGit(patch: { autoDeploy?: boolean; pollIntervalMin?: number | null }) {
    if (!git || patching) return;
    const revert: Partial<GitSettingsView> = {};
    if (patch.autoDeploy !== undefined) revert.autoDeploy = git.autoDeploy;
    if (patch.pollIntervalMin !== undefined) revert.pollIntervalMin = git.pollIntervalMin;
    setPatching(true);
    setOverrides((o) => ({ ...o, ...patch }));
    const out = await apiFetch<{ git: GitSettingsView }>(gitUrl, { method: "PATCH", json: patch });
    setPatching(false);
    if (!out.ok) {
      setOverrides((o) => ({ ...o, ...revert }));
      toastApiError(out, "Couldn't update the Git settings.");
      return;
    }
    setOverrides(out.data.git);
    if (patch.autoDeploy !== undefined) {
      toast.success(patch.autoDeploy ? "Redeploy on push is on" : "Redeploy on push is off");
    } else if (patch.pollIntervalMin !== undefined) {
      const o = GIT_POLL_OPTIONS.find((x) => x.value === String(patch.pollIntervalMin ?? 0));
      toast.success(!o || o.value === "0" ? "Commit checks are off" : `Commit checks: ${o.label.toLowerCase()}`);
    }
    void settle();
  }

  async function check() {
    if (!git || busy) return;
    setBusy("check");
    const out = await apiFetch<CheckResult>(`${gitUrl}/check`, { method: "POST" });
    setBusy(null);
    if (!out.ok) {
      toastApiError(out, "Couldn't check for updates.");
      return;
    }
    const r = out.data;
    if (r.changed) {
      toast.success(`Deploying ${r.remoteSha.slice(0, 7)}`, {
        ...(r.remoteMessage ? { description: r.remoteMessage } : {}),
        ...(r.deploymentId
          ? { action: { label: "View", onClick: () => router.push(deploymentHref(detail.project.slug, r.deploymentId!)) } }
          : {}),
      });
    } else {
      toast.success("Up to date", { description: `${git.repo}@${git.branch} is already on ${r.remoteSha.slice(0, 7)}.` });
    }
    await settle();
    void refresh();
  }

  async function rotate() {
    setBusy("rotate");
    const out = await apiFetch<{ git: GitSettingsView }>(`${gitUrl}/rotate-secret`, { method: "POST" });
    setBusy(null);
    if (!out.ok) {
      toastApiError(out, "Couldn't rotate the webhook secret.");
      return;
    }
    setOverrides(out.data.git);
    setConfirmRotate(false);
    toast.success("Rotated the webhook secret", {
      description: "Update the hook in the repository settings to use the new secret.",
    });
    void settle();
  }

  if (gitQ.loading && !gitQ.data) {
    return (
      <section aria-label="Git source" data-testid="source-card" className="border-t border-border p-4">
        <div className="space-y-2" aria-busy="true">
          <span className="sr-only">Loading git settings</span>
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-16 w-full rounded-lg" />
        </div>
      </section>
    );
  }

  if (gitQ.error && !gitQ.data) {
    return (
      <section aria-label="Git source" data-testid="source-card" className="border-t border-border p-4">
        <ErrorPanel
          title="Couldn't load the Git settings"
          error={gitQ.error}
          onRetry={() => void gitQ.reload()}
          testId="source-card-error"
        />
      </section>
    );
  }
  if (!git) return null;

  const hookText = git.webhook.url ?? git.webhook.path;
  const pollValue = String(git.pollIntervalMin ?? 0);
  const pollOptions = GIT_POLL_OPTIONS.some((o) => o.value === pollValue)
    ? GIT_POLL_OPTIONS
    : [...GIT_POLL_OPTIONS, { value: pollValue, label: `Every ${git.pollIntervalMin} minutes` }];

  return (
    <section aria-label="Git source" data-testid="source-card" className="space-y-4 border-t border-border p-4">
      {/* Repo · branch · compose file */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
        <span className="inline-flex min-w-0 items-center gap-0.5">
          <code
            className="truncate font-mono"
            data-context-copy={git.repo}
            data-context-copy-label="Copy repository name"
          >
            {git.repo}
          </code>
          <CopyButton value={git.repo} label="Copy repository name" />
        </span>
        <Badge variant="outline" className="gap-1 font-normal">
          <GitBranch size={11} aria-hidden />
          <span className="font-mono text-xs">{git.branch}</span>
        </Badge>
        <code
          className="truncate font-mono text-xs text-muted-foreground"
          title={git.composeFile}
          data-context-copy={git.composeFile}
          data-context-copy-label="Copy compose file path"
        >
          {git.composeFile}
        </code>
        {integration ? <span className="text-xs text-muted-foreground">via {integration.name}</span> : null}
      </div>

      {/* Last commit + last check */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {git.lastCommitSha ? (
          <span className="inline-flex items-center gap-1">
            Last commit
            <span className="inline-flex items-center gap-0.5">
              <code
                className="font-mono text-foreground"
                data-context-copy={git.lastCommitSha}
                data-context-copy-label="Copy commit SHA"
              >
                {git.lastCommitSha.slice(0, 7)}
              </code>
              <CopyButton value={git.lastCommitSha} label="Copy commit SHA" />
            </span>
          </span>
        ) : (
          <span>No commit deployed yet</span>
        )}
        {git.lastCheckedAt ? (
          <span>
            checked <RelativeTime value={git.lastCheckedAt} />
          </span>
        ) : (
          <span>not checked yet</span>
        )}
      </div>

      {/* Push webhook */}
      <div className="space-y-2 rounded-lg border border-border p-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 space-y-1">
            <p className="text-xs font-medium text-foreground">Push webhook</p>
            <div className="flex items-center gap-0.5">
              <code
                className="break-all font-mono text-xs"
                data-context-copy={hookText}
                data-context-copy-label="Copy webhook URL"
              >
                {hookText}
              </code>
              <CopyButton value={hookText} label="Copy webhook URL" />
            </div>
            <p className="text-xs text-muted-foreground">
              {git.webhook.hasSecret ? (
                <>
                  Secret <span className="font-mono">{git.webhook.secretHint || "saved"}</span>
                </>
              ) : (
                "No secret saved — rotate to create one."
              )}
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="max-md:h-11"
            onClick={() => setConfirmRotate(true)}
            disabled={busy !== null}
            data-testid="git-rotate-secret"
          >
            <Shield size={14} aria-hidden />
            Rotate secret
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          {git.webhook.managed
            ? `Home registered this hook on ${providerLabel} — pushes to ${git.branch} deploy automatically.`
            : `Add this URL as a push webhook in the repository settings on ${providerLabel}.${
                git.webhook.url
                  ? ""
                  : " Home only knows the path — set HOME_PUBLIC_URL or serve it at the same public base URL."
              }`}
        </p>
      </div>

      {/* Controls */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <div className="flex items-center gap-2">
          <Switch
            id={`source-autodeploy-${stack.id}`}
            checked={git.autoDeploy}
            onCheckedChange={(v) => void patchGit({ autoDeploy: v })}
            disabled={patching}
            aria-label="Redeploy on push"
            data-testid="source-autodeploy"
          />
          <Label htmlFor={`source-autodeploy-${stack.id}`} className="cursor-pointer text-sm font-normal">
            Redeploy on push
          </Label>
        </div>
        <div className="flex items-center gap-2">
          <Label htmlFor={`source-poll-${stack.id}`} className="text-sm font-normal">
            Check for commits
          </Label>
          <Select value={pollValue} onValueChange={(v) => void patchGit({ pollIntervalMin: Number(v) })} disabled={patching}>
            <SelectTrigger id={`source-poll-${stack.id}`} className="w-40" data-testid="source-poll">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              {pollOptions.map((o) => (
                <SelectItem key={o.value} value={o.value} className="pointer-coarse:min-h-11">
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="ml-auto max-md:h-11"
          onClick={() => void check()}
          disabled={busy !== null || patching}
          data-testid="git-check-updates"
        >
          {busy === "check" ? <Spinner /> : <Restart size={14} aria-hidden />}
          Check for updates
        </Button>
      </div>

      <AlertDialog open={confirmRotate} onOpenChange={setConfirmRotate}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Rotate the webhook secret?</AlertDialogTitle>
            <AlertDialogDescription>
              The hook on {providerLabel} keeps the old secret until you update it — pushes won&apos;t deploy in
              between. Update the hook in the repository settings afterwards.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy === "rotate"}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                void rotate();
              }}
              disabled={busy === "rotate"}
              data-testid="git-rotate-confirm"
            >
              {busy === "rotate" ? <Spinner /> : null}
              Rotate secret
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
