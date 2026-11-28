import Link from "next/link";
import { notFound } from "next/navigation";
import { getModule } from "@/lib/adapters/registry";
import { ModuleIcon } from "@/components/module-icon";
import { PageBody, PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Check } from "@/components/icons";

export const dynamic = "force-dynamic";

/** What each module will let you do once it ships. Plain, short, one line each. */
const PLANNED: Record<string, string[]> = {
  cloudflare: [
    "Create and edit DNS records for your zones.",
    "Put a project behind a Cloudflare Tunnel without opening ports.",
    "See which projects are exposed and turn them off again.",
  ],
  tailscale: [
    "List every device on your tailnet and whether it is online.",
    "Share a project with your private network.",
    "Find the Tailscale address of this machine.",
  ],
  git: [
    "Connect GitHub, Gitea, GitLab or GitBucket.",
    "Deploy a repository as a project.",
    "Redeploy when you push.",
  ],
  importers: [
    "Read an existing Dokploy or Umbrel setup.",
    "Bring projects, env files and volumes across.",
    "Review everything before anything changes.",
  ],
  minecraft: [
    "Run Minecraft servers next to your other apps.",
    "Manage the player list and operators.",
    "Send console commands from the browser.",
  ],
  mcp: [
    "Expose typed Home tools to AI assistants.",
    "Check status, start projects and run cleanups.",
    "Choose which tools an assistant can use.",
  ],
};

interface ModulePageProps {
  params: Promise<{ slug: string }>;
}

export async function generateMetadata({ params }: ModulePageProps) {
  const { slug } = await params;
  const mod = getModule(slug);
  return { title: mod ? mod.name : "Module" };
}

export default async function ModulePage({ params }: ModulePageProps) {
  const { slug } = await params;
  const mod = getModule(slug);
  // This route is the coming-soon placeholder; available modules have their
  // own routes under /modules/<slug> that win over this catch-all.
  if (!mod || mod.status !== "coming-soon") notFound();

  const planned = PLANNED[mod.slug] ?? [mod.description];

  return (
    <>
      <PageHeader title={mod.name} description={mod.description} />
      <PageBody className="flex justify-center py-10 md:py-16">
        <section
          aria-labelledby="module-coming-soon"
          data-testid="module-coming-soon"
          className="flex w-full max-w-md flex-col items-center rounded-xl border border-dashed border-border bg-card px-6 py-10 text-center"
        >
          <span className="flex size-12 items-center justify-center rounded-xl border border-border bg-muted text-foreground">
            <ModuleIcon icon={mod.icon} className="size-6" />
          </span>
          <div className="mt-4 flex items-center gap-2">
            <h2 id="module-coming-soon" className="text-base font-semibold tracking-tight">
              {mod.name}
            </h2>
            <Badge variant="outline" className="font-normal text-muted-foreground">
              Coming soon
            </Badge>
          </div>
          <p className="mt-1.5 text-sm text-muted-foreground">
            This module isn&apos;t available yet. Here is what it will do.
          </p>
          <ul className="mt-6 w-full space-y-2.5 text-left text-sm">
            {planned.map((line) => (
              <li key={line} className="flex items-start gap-2.5">
                <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <span className="text-foreground">{line}</span>
              </li>
            ))}
          </ul>
          <Button variant="outline" asChild className="mt-8">
            <Link href="/projects">Back to projects</Link>
          </Button>
        </section>
      </PageBody>
    </>
  );
}
