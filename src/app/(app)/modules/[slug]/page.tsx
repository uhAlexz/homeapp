import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { getModule } from "@/lib/adapters/registry";
import { ModuleIcon } from "@/components/module-icon";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

export const dynamic = "force-dynamic";

/** What each module will let you do once it ships. */
const COMING_SOON_DETAIL: Record<string, string> = {
  cloudflare:
    "Create and edit DNS records, then put projects behind Cloudflare Tunnel with a single click — no open ports.",
  tailscale:
    "See every device on your tailnet, check which are online, and share a project to your private network.",
  git: "Point Home at a GitHub, Gitea, GitLab or GitBucket repo and deploy it as a project in a few clicks.",
  importers:
    "Read your existing Dokploy or Umbrel setup and bring projects, env files and volumes across.",
  minecraft:
    "Run Minecraft servers next to your other apps, manage the player list and send console commands.",
  mcp: "Expose typed Home tools so AI assistants can check status, start projects and run cleanups for you.",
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
  if (!mod) notFound();

  return (
    <div className="mx-auto flex max-w-xl flex-col items-start gap-6 py-10">
      <Button variant="ghost" size="sm" asChild className="-ml-2">
        <Link href="/projects">
          <ArrowLeft className="size-4" />
          Back to projects
        </Link>
      </Button>

      <div className="flex size-14 items-center justify-center rounded-xl border border-border bg-card text-primary">
        <ModuleIcon icon={mod.icon} className="size-7" />
      </div>

      <div className="space-y-2">
        <div className="flex items-center gap-3">
          <h1 className="font-display text-3xl font-semibold tracking-tight text-foreground">
            {mod.name}
          </h1>
          <Badge variant="secondary">Coming soon</Badge>
        </div>
        <p className="text-base text-muted-foreground">{mod.description}</p>
      </div>

      <div className="w-full rounded-xl border border-border bg-card/50 p-5">
        <h2 className="text-sm font-medium text-foreground">What it will do</h2>
        <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
          {COMING_SOON_DETAIL[mod.slug] ?? mod.description}
        </p>
      </div>
    </div>
  );
}
