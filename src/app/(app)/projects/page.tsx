import { FolderKanban } from "lucide-react";

export const dynamic = "force-dynamic";

export const metadata = { title: "Projects" };

export default function ProjectsPage() {
  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-display text-3xl font-semibold tracking-tight text-foreground">
          Projects
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Compose stacks and folders, grouped the way you like.
        </p>
      </header>
      <section className="flex flex-col items-start gap-3 rounded-xl border border-dashed border-border p-8">
        <FolderKanban className="size-6 text-muted-foreground" />
        <div>
          <p className="text-sm font-medium text-foreground">No projects yet</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Projects you add will show up here as tiles with live status.
          </p>
        </div>
      </section>
    </div>
  );
}
