import Link from "next/link";
import { Info, Projects, Warning } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface TargetProject {
  id: string;
  slug: string;
  name: string;
  /** Existing stack names (stack names must be unique within the project). */
  stackNames: string[];
}

/**
 * "Adding to <project>" banner shown while `?project=<slug>` is set: templates deploy as a
 * new stack in that project instead of creating a project. `cancelHref` drops the param.
 */
export function ProjectBanner({
  target,
  missingSlug,
  cancelHref,
  className,
}: {
  target: TargetProject | null;
  /** `?project=` pointed at a project that doesn't exist. */
  missingSlug?: string | null;
  cancelHref: string;
  className?: string;
}) {
  if (!target && !missingSlug) return null;
  if (!target) {
    return (
      <div
        role="alert"
        data-testid="template-project-missing"
        className={cn(
          "flex flex-col gap-3 rounded-xl border border-border bg-card p-3 text-sm sm:flex-row sm:items-center",
          className,
        )}
      >
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-status-warning">
          <Warning size={16} aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-medium text-foreground">Project &ldquo;{missingSlug}&rdquo; wasn&rsquo;t found</p>
          <p className="text-muted-foreground">It may have been deleted. Deploying now creates a new project.</p>
        </div>
        <Button asChild variant="outline" size="sm" className="max-md:h-10">
          <Link href={cancelHref}>Deploy as a new project</Link>
        </Button>
      </div>
    );
  }
  return (
    <div
      role="status"
      data-testid="template-project-banner"
      className={cn(
        "flex flex-col gap-3 rounded-xl border border-border bg-card p-3 text-sm sm:flex-row sm:items-center",
        className,
      )}
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground">
        <Projects size={16} aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium text-foreground">
          Adding to <Link href={`/projects/${encodeURIComponent(target.slug)}`} className="underline-offset-4 hover:underline">{target.name}</Link>
        </p>
        <p className="flex items-center gap-1 text-muted-foreground">
          <Info size={12} aria-hidden className="shrink-0" />
          The template becomes a new stack in this project.
        </p>
      </div>
      <Button asChild variant="ghost" size="sm" className="self-start max-md:h-10 sm:self-auto">
        <Link href={cancelHref}>Create a new project instead</Link>
      </Button>
    </div>
  );
}
