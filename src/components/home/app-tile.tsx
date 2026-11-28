"use client";

import { useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AppIcon } from "@/components/app-icon";
import { Info, Loader, Logs, Plus, Restart, Start, Stop } from "@/components/icons";
import { StatusDot } from "@/components/status-dot";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import type { ProjectGroup } from "@/lib/docker/types";
import { cn } from "@/lib/utils";
import { ACTION_LABEL, actionDisabled, statusText, tileTestId, type GroupAction } from "./data";

/** Icon box per breakpoint: 56px phones, 64px md, 88px lg, 76px lg on short viewports (AppIcon "xl" scaled down). */
const ICON_BOX = "size-14 md:size-16 lg:size-[88px] lg:short:size-[76px]";
const ICON_SCALE = "scale-[0.6364] md:scale-[0.7273] lg:scale-100 lg:short:scale-[0.8636]";

const TILE =
  "group flex w-full max-w-[7.5rem] flex-col items-center gap-2 rounded-2xl outline-none [-webkit-touch-callout:none] [-webkit-tap-highlight-color:transparent]";

/** Squircle frame that carries the Umbrel hover ring + scale (ring stays 4px at every size). */
const FRAME = cn(
  "relative shrink-0 rounded-[22%]",
  ICON_BOX,
  "transition-[scale,box-shadow,opacity] duration-200 ease-standard",
  "group-hover:ring-4 group-hover:ring-white/25 group-focus-visible:ring-4 group-focus-visible:ring-white/60",
  "motion-safe:group-hover:scale-105 motion-safe:group-active:scale-95",
);

const LABEL =
  "block w-full truncate px-0.5 text-center text-[13px] font-medium leading-tight text-white [text-shadow:0_1px_3px_rgb(0_0_0/0.55)]";

export function AppTile({
  group,
  pending,
  onAction,
}: {
  group: ProjectGroup;
  /** Action in flight for this group, if any. */
  pending?: GroupAction;
  onAction: (group: ProjectGroup, action: GroupAction) => void;
}) {
  const router = useRouter();
  const menuOpen = useRef(false);
  // Registered projects have their own page; detected/ungrouped groups still open the list's sheet.
  const href = group.slug
    ? `/projects/${encodeURIComponent(group.slug)}`
    : `/projects?open=${encodeURIComponent(group.key)}`;
  const logsHref = group.slug ? `${href}/logs` : `${href}&tab=logs`;

  const dimmed = group.status === "stopped" || group.status === "empty";
  const warning = group.status === "degraded";
  const partial = group.status === "partial";

  return (
    <ContextMenu
      onOpenChange={(open) => {
        menuOpen.current = open;
      }}
    >
      <ContextMenuTrigger asChild>
        <Link
          href={href}
          prefetch={false}
          draggable={false}
          data-testid={`project-tile-${tileTestId(group.key)}`}
          data-status={group.status}
          aria-label={`${group.name}, ${statusText(group)}`}
          aria-busy={pending ? true : undefined}
          className={TILE}
          onClick={(e) => {
            // A touch long-press opens the menu; the click that follows the release must not navigate.
            if (menuOpen.current) e.preventDefault();
          }}
        >
          <span className={FRAME}>
            <span className={cn("absolute left-0 top-0 origin-top-left", ICON_SCALE, pending && "opacity-60")}>
              <AppIcon group={group} size="xl" dimmed={dimmed} warning={warning} />
            </span>
            {partial && (
              <StatusDot
                status="partial"
                className="absolute -right-0.5 -top-0.5 z-10 ring-2 ring-black/60 lg:size-3"
              />
            )}
            {pending && (
              <span
                aria-hidden="true"
                data-testid="tile-pending"
                className="absolute -bottom-1 -right-1 z-10 flex size-6 items-center justify-center rounded-full bg-black/70 text-white ring-2 ring-black/40 backdrop-blur-sm lg:size-7"
              >
                <Loader size={14} aria-hidden className="motion-safe:animate-spin" />
              </span>
            )}
          </span>
          <span className={LABEL} title={group.name}>
            {group.name}
          </span>
        </Link>
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-44">
        {(["start", "stop", "restart"] as const).map((action) => {
          const Icon = action === "start" ? Start : action === "stop" ? Stop : Restart;
          return (
            <ContextMenuItem
              key={action}
              disabled={Boolean(pending) || actionDisabled(group, action)}
              onSelect={() => onAction(group, action)}
            >
              <Icon size={16} aria-hidden />
              {ACTION_LABEL[action]}
            </ContextMenuItem>
          );
        })}
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => router.push(href)}>
          <Info size={16} aria-hidden />
          Open project
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => router.push(logsHref)}>
          <Logs size={16} aria-hidden />
          View logs
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** Final grid tile: dashed squircle that starts the new project flow. */
export function AddProjectTile() {
  return (
    <Link href="/projects/new" data-testid="home-add-project" className={TILE}>
      <span
        className={cn(
          FRAME,
          "flex items-center justify-center border-2 border-dashed border-white/25 bg-white/[0.04] text-white/70",
          "group-hover:text-white",
        )}
      >
        <Plus size={28} aria-hidden />
      </span>
      <span className={cn(LABEL, "text-white/70")}>Add project</span>
    </Link>
  );
}

/** Loading placeholder with the same footprint as a tile. */
export function AppTileSkeleton() {
  return (
    <div aria-hidden="true" className="flex w-full max-w-[7.5rem] flex-col items-center gap-2">
      <span className={cn("block animate-pulse rounded-[22%] bg-white/10", ICON_BOX)} />
      <span className="block h-3 w-12 animate-pulse rounded-full bg-white/10" />
    </div>
  );
}
