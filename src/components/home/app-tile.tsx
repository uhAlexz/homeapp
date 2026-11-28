"use client";

import { useRef, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AppIcon } from "@/components/app-icon";
import { External, Info, Loader, Logs, Plus, Restart, Start, Stop } from "@/components/icons";
import { StatusDot } from "@/components/status-dot";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import type { ProjectGroup } from "@/lib/docker/types";
import { appUrlFor, type GridIconSize } from "@/lib/grid-prefs";
import { cn } from "@/lib/utils";
import { ACTION_LABEL, actionDisabled, statusText, tileTestId, type GroupAction } from "./data";

/**
 * Icon box + scale per breakpoint and per grid icon size (AppIcon "xl" = 88px scaled down).
 * sm: 48/56/64px · md: 56/64/88px (Umbrel default) · lg: 64/80/96px.
 */
const TILE_SIZES: Record<GridIconSize, { tile: string; box: string; scale: string }> = {
  sm: {
    tile: "max-w-[6.5rem]",
    box: "size-12 md:size-14 lg:size-16 lg:short:size-14",
    scale: "scale-[0.5455] md:scale-[0.6364] lg:scale-[0.7273] lg:short:scale-[0.6364]",
  },
  md: {
    tile: "max-w-[7.5rem]",
    box: "size-14 md:size-16 lg:size-[88px] lg:short:size-[76px]",
    scale: "scale-[0.6364] md:scale-[0.7273] lg:scale-100 lg:short:scale-[0.8636]",
  },
  lg: {
    tile: "max-w-[8.5rem]",
    box: "size-16 md:size-20 lg:size-24 lg:short:size-[88px]",
    scale: "scale-[0.7273] md:scale-[0.9091] lg:scale-[1.0909] lg:short:scale-100",
  },
};

const TILE =
  "group flex w-full flex-col items-center gap-2 rounded-2xl outline-none transition-[scale] duration-150 ease-standard [-webkit-touch-callout:none] [-webkit-tap-highlight-color:transparent]";

/** Squircle frame that carries the Umbrel hover ring + scale (ring stays 4px at every size). */
const FRAME = cn(
  "relative shrink-0 rounded-[22%]",
  "transition-[scale,box-shadow,opacity] duration-200 ease-standard",
  "group-hover:ring-4 group-hover:ring-white/25 group-focus-visible:ring-4 group-focus-visible:ring-white/60",
  "motion-safe:group-hover:scale-105 motion-safe:group-active:scale-95",
);

const LABEL =
  "block w-full truncate px-0.5 text-center text-[13px] font-medium leading-tight text-white [text-shadow:0_1px_3px_rgb(0_0_0/0.55)]";

const subscribeNoop = () => () => {};

export function AppTile({
  group,
  pending,
  onAction,
  size = "md",
  mono = false,
  openApp = false,
  editing = false,
  dragging = false,
}: {
  group: ProjectGroup;
  /** Action in flight for this group, if any. */
  pending?: GroupAction;
  onAction: (group: ProjectGroup, action: GroupAction) => void;
  /** Grid icon size (gridPrefs.iconSize). */
  size?: GridIconSize;
  /** Monochrome logos (gridPrefs.tint === "mono"). */
  mono?: boolean;
  /** Open the app's own URL (domain or published port) on click. */
  openApp?: boolean;
  /** Grid edit mode: no navigation, no context menu — the tile is dragged instead. */
  editing?: boolean;
  /** Currently dragged in edit mode. */
  dragging?: boolean;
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
  const s = TILE_SIZES[size];

  // The app's own URL (only when openApp is on): browser hostname + first domain/port.
  const appUrl = useSyncExternalStore(
    subscribeNoop,
    () => (openApp ? appUrlFor(group, window.location.hostname) : null),
    () => null,
  );

  const link = (
    <Link
      href={href}
      prefetch={false}
      draggable={false}
      data-testid={`project-tile-${tileTestId(group.key)}`}
      data-status={group.status}
      aria-label={`${group.name}, ${statusText(group)}`}
      aria-busy={pending ? true : undefined}
      aria-disabled={editing ? true : undefined}
      className={cn(TILE, s.tile, editing && "cursor-grab", dragging && "scale-105")}
      onClick={(e) => {
        // A touch long-press opens the menu; the click that follows the release must not navigate.
        // In edit mode tiles are dragged, not opened.
        if (editing || menuOpen.current) {
          e.preventDefault();
          return;
        }
        if (appUrl) {
          e.preventDefault();
          window.open(appUrl, "_blank", "noopener,noreferrer");
        }
      }}
    >
      <span
        className={cn(
          FRAME,
          s.box,
          dragging && "ring-4 ring-white/40",
          editing && "motion-safe:group-active:scale-100",
        )}
      >
        <span className={cn("absolute left-0 top-0 origin-top-left", s.scale, pending && "opacity-60")}>
          <AppIcon group={group} size="xl" dimmed={dimmed} warning={warning} mono={mono} />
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
  );

  // Edit mode: no context menu — the tile is dragged by its <li> wrapper instead.
  if (editing) return link;

  return (
    <ContextMenu
      onOpenChange={(open) => {
        menuOpen.current = open;
      }}
    >
      <ContextMenuTrigger asChild>{link}</ContextMenuTrigger>
      <ContextMenuContent className="min-w-44">
        {appUrl ? (
          <>
            <ContextMenuItem
              onSelect={() => window.open(appUrl, "_blank", "noopener,noreferrer")}
            >
              <External size={16} aria-hidden />
              Open app
            </ContextMenuItem>
            <ContextMenuSeparator />
          </>
        ) : null}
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
export function AddProjectTile({ size = "md" }: { size?: GridIconSize }) {
  const s = TILE_SIZES[size];
  return (
    <Link href="/projects/new" data-testid="home-add-project" className={cn(TILE, s.tile)}>
      <span
        className={cn(
          FRAME,
          s.box,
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
      <span className={cn("block animate-pulse rounded-[22%] bg-white/10", TILE_SIZES.md.box)} />
      <span className="block h-3 w-12 animate-pulse rounded-full bg-white/10" />
    </div>
  );
}
