"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { copyText, useContextMenuRef } from "@/components/context-menu";
import { Copy, External, Info, Plus } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  deployHref,
  displayName,
  externalUrl,
  formatStars,
  formatStarsLong,
  oneLiner,
  templateHref,
  testIdPart,
  type CatalogSource,
  type TemplateSummary,
} from "./shared";
import { TemplateLogo } from "./template-logo";

const MAX_TAGS = 2;

/** Stars, e.g. "★ 12.3k" (full count in the tooltip and for screen readers). */
export function Stars({ value, className }: { value: number | null; className?: string }) {
  const short = formatStars(value);
  if (!short) return null;
  const long = formatStarsLong(value)!;
  return (
    <span className={cn("inline-flex items-center gap-1 text-xs tabular-nums text-muted-foreground", className)} title={long}>
      <span aria-hidden="true">★</span>
      <span aria-hidden="true">{short}</span>
      <span className="sr-only">{long}</span>
    </span>
  );
}

/**
 * Catalog card (Umbrel App Store tile, Dokploy card chrome). The name is a stretched link to
 * the details page; "Deploy" sits above it. Right-click: Deploy, Open details, Copy template ID,
 * Open website.
 */
export function TemplateCard({
  template: t,
  source,
  projectSlug,
  featured = false,
}: {
  template: TemplateSummary;
  source: CatalogSource | null;
  /** Adding to an existing project (`?project=`). */
  projectSlug: string | null;
  featured?: boolean;
}) {
  const router = useRouter();
  const name = displayName(t);
  const detail = templateHref(t.id, projectSlug);
  const deploy = deployHref(t.id, projectSlug);
  const website = externalUrl(t.links.website) ?? externalUrl(t.links.github);
  const tags = t.tags.slice(0, MAX_TAGS);
  const description = oneLiner(t);

  const menuRef = useContextMenuRef<HTMLElement>(
    () => [
      { label: `Deploy ${name}`, icon: Plus, onSelect: () => router.push(deploy) },
      { label: "Open details", icon: Info, onSelect: () => router.push(detail) },
      { type: "separator" },
      {
        label: "Copy template ID",
        icon: Copy,
        onSelect: async () => {
          if (await copyText(t.id)) toast.success("Copied template ID");
          else toast.error("Couldn't copy. Select the ID on the details page instead.");
        },
      },
      website
        ? {
            label: t.links.website ? "Open website" : "Open on GitHub",
            icon: External,
            onSelect: () => {
              window.open(website, "_blank", "noopener,noreferrer");
            },
          }
        : null,
    ],
    { label: name },
  );

  return (
    <article
      ref={menuRef}
      data-testid={`template-card-${testIdPart(t.id)}`}
      className={cn(
        "group/card relative flex min-w-0 flex-col rounded-xl border border-border bg-card transition-colors duration-150 ease-[cubic-bezier(0.2,0,0,1)] hover:bg-accent/40 motion-reduce:transition-none",
        "has-[a[data-card-link]:focus-visible]:ring-3 has-[a[data-card-link]:focus-visible]:ring-ring/50",
        featured ? "gap-4 p-5" : "gap-3 p-4",
      )}
    >
      <div className="flex min-w-0 items-start gap-3">
        <TemplateLogo template={t} source={source} size={featured ? "lg" : "md"} />
        <div className="min-w-0 flex-1 pt-0.5">
          <h3 className={cn("truncate font-medium text-foreground", featured ? "text-base" : "text-sm")}>
            <Link
              href={detail}
              data-card-link=""
              className="outline-none after:absolute after:inset-0 after:rounded-xl after:content-['']"
            >
              {name}
            </Link>
          </h3>
          <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <Stars value={t.stars} />
            {t.version ? (
              <span className="truncate font-mono text-xs text-muted-foreground" title={`Version ${t.version}`}>
                {t.version}
              </span>
            ) : null}
          </div>
        </div>
      </div>

      <p
        className={cn(
          "line-clamp-2 text-sm text-muted-foreground",
          featured ? "min-h-10" : "min-h-10 text-[13px] leading-5",
        )}
      >
        {description || "No description yet."}
      </p>

      <div className="mt-auto flex min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap gap-1 overflow-hidden" aria-label="Tags">
          {tags.map((tag) => (
            <Badge key={tag} variant="outline" className="max-w-[9rem] truncate font-normal text-muted-foreground">
              {tag}
            </Badge>
          ))}
        </div>
        <Button
          asChild
          size="sm"
          variant={featured ? "default" : "outline"}
          className="relative z-10 shrink-0 active:scale-[0.97] max-md:h-10 max-md:px-3"
        >
          <Link href={deploy} aria-label={`Deploy ${name}`}>
            Deploy
          </Link>
        </Button>
      </div>
    </article>
  );
}
