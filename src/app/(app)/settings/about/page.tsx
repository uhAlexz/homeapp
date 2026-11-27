import path from "node:path";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { SettingsPage } from "@/components/settings/settings-page";
import { APP_VERSION } from "@/lib/constants";
import { dataDir } from "@/lib/db/client";
import { isDemoMode } from "@/lib/docker";
import { defaultSocketPath } from "@/lib/docker/real";

export const dynamic = "force-dynamic";

export const metadata = { title: "About" };

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 px-4 py-3 sm:grid-cols-[160px_minmax(0,1fr)] sm:items-center sm:gap-4">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-sm text-foreground">{children}</dd>
    </div>
  );
}

function Mono({ children }: { children: ReactNode }) {
  return <span className="font-mono text-[13px] break-all">{children}</span>;
}

export default function SettingsAboutPage() {
  const demo = isDemoMode();
  const dir = dataDir();
  return (
    <SettingsPage title="About" description="Version, runtime and licenses.">
      <Card className="gap-0 pb-0">
        <CardHeader className="border-b">
          <CardTitle>This Home</CardTitle>
          <CardDescription>Read-only details about how this instance runs.</CardDescription>
        </CardHeader>
        <CardContent className="px-0">
          <dl className="divide-y divide-border">
            <Row label="Version">
              <span className="tabular-nums">v{APP_VERSION}</span>
            </Row>
            <Row label="Mode">
              {demo ? (
                <span className="flex flex-wrap items-center gap-2">
                  <Badge variant="secondary">Demo</Badge>
                  <span className="text-muted-foreground">Sample containers, nothing touches Docker.</span>
                </span>
              ) : (
                <Badge variant="outline">Docker</Badge>
              )}
            </Row>
            <Row label="Storage">
              <Mono>{dir}</Mono>
            </Row>
            <Row label="Database">
              <Mono>{path.join(dir, "home.db")}</Mono>
            </Row>
            <Row label="Docker socket">
              {demo ? <span className="text-muted-foreground">Not used in demo mode</span> : <Mono>{defaultSocketPath()}</Mono>}
            </Row>
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Licenses</CardTitle>
          <CardDescription>Open-source work Home is built on.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm text-muted-foreground">
          <p>
            App icons from{" "}
            <a
              href="https://github.com/homarr-labs/dashboard-icons"
              target="_blank"
              rel="noreferrer"
              className="text-foreground underline underline-offset-4 hover:no-underline"
            >
              homarr-labs/dashboard-icons
            </a>
            , Apache License 2.0. Product names and logos belong to their owners and only identify the
            matching apps.
          </p>
          <p>
            Liquid glass components from{" "}
            <a
              href="https://github.com/bilalgursen/liquid-glass"
              target="_blank"
              rel="noreferrer"
              className="text-foreground underline underline-offset-4 hover:no-underline"
            >
              bilalgursen/liquid-glass
            </a>
            , MIT License, by Bilal Abdullah Gürşen.
          </p>
          <p>Geist and Geist Mono by Vercel, SIL Open Font License 1.1.</p>
        </CardContent>
      </Card>
    </SettingsPage>
  );
}
