"use client";

import { useEffect, useRef, type MouseEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AppIcon } from "@/components/app-icon";
import { useContextMenuItems } from "@/components/context-menu";
import {
  Cpu,
  Environment,
  Logs,
  Memory,
  More,
  Plus,
  Settings,
} from "@/components/icons";
import { StatusDot, statusLabel } from "@/components/status-dot";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { ProjectGroup } from "@/lib/docker/types";
import { formatBytes, formatPercent } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ActionTooltip, Spinner } from "./parts";
import {
  ACTION_ICON,
  ACTION_LABEL,
  CONTAINER_ACTIONS,
  disabledReason,
  kindLabel,
  type ContainerAction,
  type DetailTab,
} from "./shared";
import { testIdFor } from "./testid";

const MAX_CHIPS = 4;

/** Clicks from buttons, menus or portalled content must not open the details sheet. */
function isCardBackgroundClick(e: MouseEvent<HTMLElement>): boolean {
  const target = e.target;
  if (!(target instanceof Element)) return false;
  if (!e.currentTarget.contains(target)) return false; // portalled menu content
  return !target.closest("button, a, input, [role=menuitem], [data-card-actions]");
}

export function ProjectCard({
  group: g,
  href,
  pending,
  savingAuto = false,
  highlighted = false,
  onAction,
  onOpen,
  onSaveAuto,
}: {
  group: ProjectGroup;
  /** Project page URL (registered projects): "Details" becomes a real link. */
  href?: string;
  /** Action currently running for this group, if any. */
  pending: ContainerAction | undefined;
  /** "Save as project" request in flight. */
  savingAuto?: boolean;
  /** Just created/saved: outline the card and scroll it into view. */
  highlighted?: boolean;
  onAction: (action: ContainerAction) => void;
  onOpen: (tab?: DetailTab) => void;
  onSaveAuto?: () => void;
}) {
  const key = testIdFor(g.key);
  const chips = g.containers.slice(0, MAX_CHIPS);
  const overflow = g.containers.length - chips.length;
  const busy = pending !== undefined || savingAuto;
  const hasEnv = g.kind === "compose" && !!g.composePath && !!g.projectId;
  const ref = useRef<HTMLElement>(null);
  const router = useRouter();

  // Right-click on the card: the same actions as its buttons and "More" menu.
  useContextMenuItems(
    ref,
    () => [
      ...CONTAINER_ACTIONS.map((action) => {
        const reason = disabledReason(action, g.containers);
        return {
          label: ACTION_LABEL[action],
          icon: ACTION_ICON[action],
          disabled: busy || reason !== null,
          hint: !busy && reason ? reason : undefined,
          onSelect: () => onAction(action),
        };
      }),
      { type: "separator" },
      { label: "Open details", icon: Settings, onSelect: () => (href ? router.push(href) : onOpen()) },
      { label: "View logs", icon: Logs, disabled: g.containers.length === 0, onSelect: () => onOpen("logs") },
      hasEnv && { label: "Environment", icon: Environment, onSelect: () => onOpen("environment") },
      g.kind === "auto" &&
        onSaveAuto && { label: "Save as project", icon: Plus, disabled: savingAuto, onSelect: onSaveAuto },
    ],
    { label: g.name },
  );

  useEffect(() => {
    if (!highlighted) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    ref.current?.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
  }, [highlighted]);

  return (
    <article
      ref={ref}
      data-testid={`project-card-${key}`}
      data-highlighted={highlighted || undefined}
      aria-busy={busy || undefined}
      onClick={(e) => {
        if (isCardBackgroundClick(e)) onOpen();
      }}
      className={cn(
        "group/card relative flex min-w-0 cursor-pointer flex-col rounded-xl border border-border bg-card p-4 transition-colors duration-150 ease-[cubic-bezier(0.2,0,0,1)] hover:bg-accent/40 motion-reduce:transition-none",
        highlighted && "border-primary",
      )}
    >
      <StatusDot
        status={g.status}
        label={statusLabel(g.status)}
        className="absolute -top-1 -right-1 ring-4 ring-background"
      />

      <div className="flex min-w-0 items-start gap-3">
        <AppIcon group={g} size="sm" dimmed={g.status === "stopped"} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <h2 className="truncate text-sm font-medium text-foreground" title={g.name}>
              {g.name}
            </h2>
            <Badge variant="outline" className="shrink-0 font-normal text-muted-foreground">
              {kindLabel(g.kind)}
            </Badge>
          </div>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            <span className="tabular-nums">
              {g.runningCount} of {g.total} running
            </span>
            <span className="inline-flex items-center gap-1 tabular-nums" title="CPU">
              <Cpu size={12} aria-hidden />
              <span className="sr-only">CPU </span>
              {formatPercent(g.cpuPercent, 0)}
            </span>
            <span className="inline-flex items-center gap-1 tabular-nums" title="Memory">
              <Memory size={12} aria-hidden />
              <span className="sr-only">Memory </span>
              {formatBytes(g.memBytes)}
            </span>
          </p>
        </div>
      </div>

      <div className="mt-3 mb-4 min-h-6">
        {chips.length > 0 ? (
          <ul className="flex min-w-0 flex-wrap gap-1" aria-label={`Containers in ${g.name}`}>
            {chips.map((c) => (
              <li
                key={c.id}
                title={`${c.name} (${c.state})`}
                className="max-w-[11rem] truncate rounded-md border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-[11px] leading-4 text-muted-foreground"
              >
                {c.name}
              </li>
            ))}
            {overflow > 0 ? (
              <li className="rounded-md px-1 py-0.5 text-[11px] leading-4 text-muted-foreground tabular-nums">
                <span aria-hidden>+{overflow}</span>
                <span className="sr-only">and {overflow} more</span>
              </li>
            ) : null}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">
            {g.kind === "folder" ? "No containers yet. Add some in Details." : "No containers."}
          </p>
        )}
      </div>

      <div
        data-card-actions
        className="mt-auto -mb-1 flex items-center gap-0.5 border-t border-border pt-3"
        onClick={(e) => e.stopPropagation()}
      >
        {CONTAINER_ACTIONS.map((action) => {
          const Icon = ACTION_ICON[action];
          const label = ACTION_LABEL[action];
          const reason = disabledReason(action, g.containers);
          return (
            <ActionTooltip key={action} label={label} reason={busy ? null : reason}>
              {(describedBy) => (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`${label} ${g.name}`}
                  aria-describedby={describedBy}
                  data-testid={`project-action-${action}-${key}`}
                  className="size-8 text-muted-foreground hover:text-foreground active:scale-[0.97] max-md:size-11"
                  disabled={busy || reason !== null}
                  onClick={() => onAction(action)}
                >
                  {pending === action ? <Spinner /> : <Icon size={16} aria-hidden />}
                </Button>
              )}
            </ActionTooltip>
          );
        })}

        <div className="ml-auto flex items-center gap-0.5">
          {href ? (
            <Button
              asChild
              variant="ghost"
              size="sm"
              className="h-8 px-2.5 text-[13px] active:scale-[0.97] max-md:h-11"
            >
              <Link href={href}>Details</Link>
            </Button>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              className="h-8 px-2.5 text-[13px] active:scale-[0.97] max-md:h-11"
              onClick={() => onOpen()}
            >
              Details
            </Button>
          )}
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`More actions for ${g.name}`}
                className="size-8 text-muted-foreground hover:text-foreground max-md:size-11"
              >
                {savingAuto ? <Spinner /> : <More size={16} aria-hidden />}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48" onClick={(e) => e.stopPropagation()}>
              <DropdownMenuItem onSelect={() => onOpen("logs")} disabled={g.containers.length === 0}>
                <Logs size={16} aria-hidden />
                View logs
              </DropdownMenuItem>
              {hasEnv ? (
                <DropdownMenuItem onSelect={() => onOpen("environment")}>
                  <Environment size={16} aria-hidden />
                  Environment
                </DropdownMenuItem>
              ) : null}
              {g.projectId ? (
                <DropdownMenuItem onSelect={() => onOpen("settings")}>
                  <Settings size={16} aria-hidden />
                  Settings
                </DropdownMenuItem>
              ) : null}
              {g.kind === "auto" && onSaveAuto ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={onSaveAuto} disabled={savingAuto}>
                    {savingAuto ? <Spinner size={16} /> : <Plus size={16} aria-hidden />}
                    {savingAuto ? "Saving…" : "Save as project"}
                  </DropdownMenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </article>
  );
}
