"use client";

/**
 * Git module view (/modules/git): connected providers, the deploy-from-repo
 * form (the shared GitSourceForm plus a project picker), every git-deployed
 * stack across projects with its latest deployment, and a short webhooks
 * explainer. Polls the stack list while a deployment is queued or running.
 */

import { useEffect } from "react";
import Link from "next/link";
import { Plus } from "@/components/icons";
import { PageBody, PageHeader } from "@/components/page-header";
import { useApiGet } from "@/components/project/tabs/tab-shared";
import { Button } from "@/components/ui/button";
import type { GitStackListItem } from "@/lib/git/service";
import { GitDeployCard } from "./deploy-card";
import { GitProvidersCard } from "./providers-card";
import { GitStacksCard } from "./stacks-card";
import { GitWebhooksCard } from "./webhooks-card";

const CONTROL = "h-9 max-md:h-11";

export function GitView() {
  const stacksQ = useApiGet<{ stacks: GitStackListItem[] }>("/api/git/stacks");
  const reloadStacks = stacksQ.reload;
  const stacks = stacksQ.data?.stacks ?? null;
  const deployActive =
    stacks?.some(
      (s) => s.latestDeployment && (s.latestDeployment.status === "queued" || s.latestDeployment.status === "running"),
    ) ?? false;

  // Follow deployments kicked off here (deploy / check-for-updates).
  useEffect(() => {
    if (!deployActive) return;
    const t = window.setInterval(() => {
      if (!document.hidden) void reloadStacks();
    }, 5_000);
    return () => window.clearInterval(t);
  }, [deployActive, reloadStacks]);

  return (
    <>
      <PageHeader
        title="Git"
        description="Deploy stacks from GitHub, Gitea, GitLab or GitBucket and redeploy on every push."
        actions={
          <Button asChild variant="outline" className={CONTROL}>
            <Link href="/settings/integrations" data-testid="git-connect">
              <Plus size={16} aria-hidden />
              Connect a provider
            </Link>
          </Button>
        }
      />
      <PageBody className="grid max-w-5xl gap-4">
        <GitProvidersCard />
        <GitDeployCard onDeployed={() => void stacksQ.reload()} />
        <GitStacksCard
          stacks={stacks}
          loading={stacksQ.loading}
          error={stacksQ.error}
          onRetry={() => void stacksQ.reload()}
          onChanged={() => void stacksQ.reload()}
        />
        <GitWebhooksCard />
      </PageBody>
    </>
  );
}
