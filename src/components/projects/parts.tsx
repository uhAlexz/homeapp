"use client";

import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from "react";
import { Check, Copy, Loader, Warning, type IconComponent } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { copyText } from "./shared";

/**
 * Report a form's dirty flag to the parent (the detail sheet guards close/tab switches).
 * Reports `false` on unmount so a remounted or closed form never leaves a stale flag.
 */
export function useReportDirty(dirty: boolean, onDirtyChange?: (dirty: boolean) => void) {
  const ref = useRef(onDirtyChange);
  useEffect(() => {
    ref.current = onDirtyChange;
  });
  useEffect(() => {
    const report = ref.current;
    report?.(dirty);
    return () => {
      if (dirty) report?.(false);
    };
  }, [dirty]);
}

/**
 * Tooltip for an action button that explains why it's disabled.
 * The trigger is a wrapping span: disabled buttons get `pointer-events: none`, so hover lands
 * on the span and the tooltip still opens. The reason is also linked to the button via
 * `aria-describedby` (passed to `children`) for screen readers.
 */
export function ActionTooltip({
  label,
  reason,
  children,
}: {
  /** Tooltip shown while the action is available (icon-only buttons). */
  label?: string;
  /** Why the action is unavailable; null when it's available. */
  reason: string | null;
  children: (describedBy: string | undefined) => ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const content = reason ?? label;
  return (
    // Always controlled (never switches controlled/uncontrolled); closed while there's no text.
    <Tooltip open={content ? open : false} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <span className="inline-flex">
          {children(reason ? id : undefined)}
          {reason ? (
            <span id={id} className="sr-only">
              {reason}
            </span>
          ) : null}
        </span>
      </TooltipTrigger>
      {content ? <TooltipContent>{content}</TooltipContent> : null}
    </Tooltip>
  );
}

/** Small spinner that respects prefers-reduced-motion. */
export function Spinner({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <Loader
      size={size}
      aria-hidden
      className={cn("animate-spin motion-reduce:animate-none", className)}
    />
  );
}

/** Dokploy empty state: dashed panel, icon tile, title, one line of help, one action. */
export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className,
  tone = "default",
}: {
  icon: IconComponent;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
  tone?: "default" | "error";
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-4 rounded-xl border border-dashed border-border px-6 py-12 text-center",
        className,
      )}
    >
      <span
        className={cn(
          "flex size-10 items-center justify-center rounded-lg border border-border bg-muted",
          tone === "error" ? "text-status-error" : "text-muted-foreground",
        )}
      >
        <Icon size={20} aria-hidden />
      </span>
      <div className="max-w-sm space-y-1">
        <p className="text-sm font-medium text-foreground">{title}</p>
        {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {action}
    </div>
  );
}

/** Inline server error for forms and panels. */
export function FormError({
  children,
  className,
  ref,
  id,
}: {
  children: ReactNode;
  className?: string;
  /** Lets forms move focus to the error after a failed submit. */
  ref?: Ref<HTMLDivElement>;
  id?: string;
}) {
  return (
    <div
      ref={ref}
      id={id}
      role="alert"
      tabIndex={-1}
      className={cn(
        "flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
        className,
      )}
    >
      <Warning size={16} aria-hidden className="mt-0.5 shrink-0" />
      <span className="min-w-0 break-words">{children}</span>
    </div>
  );
}

/** Icon-only copy button with a short "Copied" confirmation. */
export function CopyButton({
  value,
  label = "Copy",
  className,
}: {
  value: string;
  label?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(t);
  }, [copied]);

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={copied ? "Copied" : label}
          className={cn("text-muted-foreground hover:text-foreground", className)}
          onClick={async () => {
            if (await copyText(value)) setCopied(true);
          }}
        >
          {copied ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{copied ? "Copied" : label}</TooltipContent>
    </Tooltip>
  );
}
