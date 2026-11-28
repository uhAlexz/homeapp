"use client";

import type { KeyboardEvent, ReactNode } from "react";
import Link from "next/link";
import { Apps, Check, Code, Compose, GitBranch, Plus, type IconComponent } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export type StackSourceChoice = "editor" | "template" | "local" | "git" | "empty";

export const STACK_SOURCE_CHOICES: Record<
  StackSourceChoice,
  { title: string; description: string; icon: IconComponent; comingSoon?: string }
> = {
  editor: {
    title: "Write a compose file",
    description: "Write or paste YAML. Home checks it as you type and deploys it.",
    icon: Code,
  },
  template: {
    title: "From a template",
    description: "Pick a self-hosted app with sensible defaults, then review it.",
    icon: Apps,
  },
  local: {
    title: "Existing compose file",
    description: "Use a compose file that's already on this machine.",
    icon: Compose,
  },
  git: {
    title: "From Git",
    description: "Deploy a compose file from a repository and redeploy on push.",
    icon: GitBranch,
    comingSoon: "Git deploys are coming next",
  },
  empty: {
    title: "Start empty",
    description: "Create the project now and add stacks or containers later.",
    icon: Plus,
  },
};

const CARD =
  "group relative flex h-full w-full items-start gap-3 rounded-xl border bg-card p-4 text-left outline-none transition-colors duration-150 ease-standard focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none";

/**
 * Selectable / clickable option card (Dokploy "create service" style). Pass `selected` to make it
 * a radio (inside a `role="radiogroup"`), `href` to make it a link, or `onSelect` for a button.
 * `comingSoon` renders it disabled-but-focusable with a tooltip.
 */
export function ChoiceCard({
  choice,
  selected,
  onSelect,
  href,
  className,
  "data-testid": testId,
  extra,
}: {
  choice: StackSourceChoice;
  selected?: boolean;
  onSelect?: () => void;
  href?: string;
  className?: string;
  "data-testid"?: string;
  extra?: ReactNode;
}) {
  const c = STACK_SOURCE_CHOICES[choice];
  const Icon = c.icon;
  const disabled = !!c.comingSoon;
  const isRadio = selected !== undefined;

  const inner = (
    <>
      <span
        className={cn(
          "flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground",
          selected && "border-foreground/40 text-foreground",
        )}
      >
        <Icon size={16} aria-hidden />
      </span>
      <span className="min-w-0 flex-1 space-y-0.5">
        <span className="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground">
          {c.title}
          {c.comingSoon ? (
            <Badge variant="outline" className="font-normal text-muted-foreground">
              Coming soon
            </Badge>
          ) : null}
        </span>
        <span className="block text-xs text-muted-foreground">{c.description}</span>
        {extra}
      </span>
      {isRadio ? (
        <span
          aria-hidden
          className={cn(
            "flex size-4 shrink-0 items-center justify-center rounded-full border",
            selected ? "border-foreground bg-foreground text-background" : "border-input",
          )}
        >
          {selected ? <Check size={10} /> : null}
        </span>
      ) : null}
    </>
  );

  const stateClass = disabled
    ? "cursor-not-allowed border-border opacity-60"
    : selected
      ? "border-foreground/60 bg-accent/40"
      : "border-border hover:bg-accent/40";

  if (href && !disabled) {
    return (
      <Link href={href} className={cn(CARD, stateClass, className)} data-testid={testId}>
        {inner}
      </Link>
    );
  }

  const button = (
    <button
      type="button"
      role={isRadio ? "radio" : undefined}
      aria-checked={isRadio ? selected : undefined}
      aria-disabled={disabled || undefined}
      data-testid={testId}
      onClick={() => {
        if (!disabled) onSelect?.();
      }}
      className={cn(CARD, stateClass, className)}
    >
      {inner}
    </button>
  );

  if (!c.comingSoon) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent>{c.comingSoon}</TooltipContent>
    </Tooltip>
  );
}

/** Arrow-key navigation for a radiogroup of ChoiceCards (roving focus). */
export function radioGroupKeyDown(e: KeyboardEvent<HTMLElement>) {
  const keys = ["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft"];
  if (!keys.includes(e.key)) return;
  const radios = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]:not([aria-disabled="true"])'));
  const i = radios.indexOf(document.activeElement as HTMLElement);
  if (i === -1) return;
  e.preventDefault();
  const step = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : -1;
  const next = radios[(i + step + radios.length) % radios.length];
  next.focus();
  next.click();
}
