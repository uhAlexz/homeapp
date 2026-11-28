import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Dokploy card used across the project tabs: hairline border, compact header (title,
 * optional description, actions on the right) and a body. No shadow.
 */
export function Panel({
  title,
  description,
  actions,
  children,
  className,
  bodyClassName,
  as: Tag = "section",
  "data-testid": testId,
  "aria-label": ariaLabel,
}: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
  bodyClassName?: string;
  as?: "section" | "article" | "div";
  "data-testid"?: string;
  "aria-label"?: string;
}) {
  const hasHeader = title !== undefined || actions !== undefined;
  return (
    <Tag
      data-testid={testId}
      aria-label={ariaLabel}
      className={cn("relative flex min-w-0 flex-col rounded-xl border border-border bg-card", className)}
    >
      {hasHeader ? (
        <header className="flex min-w-0 items-start justify-between gap-3 px-4 pt-4">
          <div className="min-w-0 space-y-0.5">
            {title !== undefined ? <h2 className="truncate text-sm font-medium text-foreground">{title}</h2> : null}
            {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
          </div>
          {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
        </header>
      ) : null}
      <div className={cn("min-w-0 flex-1 p-4", hasHeader && "pt-3", bodyClassName)}>{children}</div>
    </Tag>
  );
}
