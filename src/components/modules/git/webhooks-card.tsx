"use client";

/**
 * Short explainer for push webhooks: every git stack has its own hook URL and
 * generated secret (shown on the stack's Git card, per the existing
 * StackSourceCard). When HOME_PUBLIC_URL is set Home registers the hook on
 * the provider at create time; otherwise the user pastes it in — or uses the
 * poll-based "Check for new commits" instead.
 */

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export function GitWebhooksCard() {
  return (
    <Card size="sm" data-testid="git-webhooks">
      <CardHeader>
        <CardTitle>Push webhooks</CardTitle>
        <CardDescription>How a push reaches Home.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-2.5 text-sm text-muted-foreground">
        <p>
          Every git stack gets its own push webhook at{" "}
          <code className="font-mono text-[13px] text-foreground">/api/webhooks/git/&lt;stack-id&gt;</code> with a
          generated secret. The full URL and the secret hint live on the stack&apos;s Git card — open the project
          and find the stack on the Containers tab.
        </p>
        <p>
          When <code className="font-mono text-[13px] text-foreground">HOME_PUBLIC_URL</code> is set, Home registers
          the hook on the provider for you. Otherwise add the URL as a push webhook in the repository&apos;s
          settings — or turn on &quot;Check for new commits&quot; on the stack and Home polls for changes instead.
        </p>
      </CardContent>
    </Card>
  );
}
