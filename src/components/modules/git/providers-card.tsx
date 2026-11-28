"use client";

/**
 * Connected git providers (GitHub / Gitea / GitLab / GitBucket integrations):
 * logo, name, account, self-hosted host and verification status. Empty state
 * and the header action point at Settings → Integrations.
 */

import Link from "next/link";
import { GitBranch, Warning } from "@/components/icons";
import { ProviderLogo } from "@/components/integrations/provider-logo";
import {
  accountDetails,
  accountName,
  PROVIDERS,
  type IntegrationView,
} from "@/components/integrations/providers";
import { RelativeTime } from "@/components/project/shared";
import { ErrorPanel, useApiGet } from "@/components/project/tabs/tab-shared";
import { EmptyState } from "@/components/projects/parts";
import { StatusDot } from "@/components/status-dot";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

/** Integration kinds that can back a git stack (mirrors GIT_PROVIDER_KINDS server-side). */
const GIT_KINDS = new Set(["github", "gitea", "gitlab", "gitbucket"]);

function hostOf(baseUrl: string | null): string | null {
  if (!baseUrl) return null;
  try {
    return new URL(baseUrl).host;
  } catch {
    return null;
  }
}

/** "alex", "Alex A", "git.example.com" — who the connection is and where. */
function accountParts(i: IntegrationView): string[] {
  const parts: string[] = [];
  const who = accountName(i.kind, i.account);
  if (who) parts.push(who);
  for (const d of accountDetails(i.kind, i.account)) {
    if (d !== who) parts.push(d);
  }
  const host = hostOf(i.baseUrl);
  if (host) parts.push(host);
  if (parts.length === 0) parts.push(PROVIDERS[i.kind].label);
  return parts;
}

export function GitProvidersCard() {
  const integrationsQ = useApiGet<{ integrations: IntegrationView[] }>("/api/integrations");
  const providers = (integrationsQ.data?.integrations ?? []).filter((i) => GIT_KINDS.has(i.kind));

  return (
    <Card data-testid="git-providers">
      <CardHeader>
        <CardTitle>Providers</CardTitle>
        <CardDescription>Git connections Home clones repositories and receives pushes through.</CardDescription>
        <CardAction>
          <Button asChild variant="outline" size="sm" className="max-md:h-11">
            <Link href="/settings/integrations">Manage</Link>
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        {integrationsQ.loading && !integrationsQ.data ? (
          <div className="grid gap-2" aria-busy="true">
            <span className="sr-only">Loading providers</span>
            <Skeleton className="h-14 w-full rounded-lg" />
            <Skeleton className="h-14 w-full rounded-lg" />
          </div>
        ) : integrationsQ.error && !integrationsQ.data ? (
          <ErrorPanel
            title="Couldn't load the providers"
            error={integrationsQ.error}
            onRetry={() => void integrationsQ.reload()}
            testId="git-providers-error"
          />
        ) : providers.length === 0 ? (
          <EmptyState
            icon={GitBranch}
            title="No git providers connected"
            description="Connect GitHub, Gitea, GitLab or GitBucket to deploy from a repository."
            action={
              <Button asChild className="h-9 gap-1.5 max-md:h-11">
                <Link href="/settings/integrations">Connect a provider</Link>
              </Button>
            }
          />
        ) : (
          <ul className="grid gap-2">
            {providers.map((i) => (
              <li
                key={i.id}
                data-testid={`git-provider-${i.id}`}
                className="flex items-center gap-3 rounded-lg border border-border px-3 py-2.5"
              >
                <ProviderLogo kind={i.kind} size="sm" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-foreground">{i.name}</p>
                  {i.status === "error" && i.lastError ? (
                    <p className="flex items-center gap-1 truncate text-xs text-status-error" title={i.lastError}>
                      <Warning size={12} aria-hidden className="shrink-0" />
                      {i.lastError}
                    </p>
                  ) : (
                    <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                      {accountParts(i).map((p) => (
                        <span key={p} className="truncate">
                          {p}
                        </span>
                      ))}
                      {i.lastCheckedAt ? (
                        <span>
                          Checked <RelativeTime value={i.lastCheckedAt} />
                        </span>
                      ) : null}
                    </p>
                  )}
                </div>
                {i.status === "ok" ? (
                  <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                    <StatusDot status="running" label="Connected" />
                    Connected
                  </span>
                ) : (
                  <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                    <StatusDot status="degraded" label="Needs attention" />
                    Needs attention
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
