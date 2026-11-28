/**
 * Global custom context menu (see provider.tsx for the design notes).
 *
 * Registering items from feature code:
 *
 * ```tsx
 * import { useContextMenuItems, ContextMenuTarget } from "@/components/context-menu";
 * import { Copy, Logs, Restart, Trash } from "@/components/icons";
 *
 * // 1) Hook + existing ref
 * const ref = useRef<HTMLDivElement>(null);
 * useContextMenuItems(ref, (ctx) => [
 *   { label: "Restart", icon: Restart, disabled: pending, onSelect: () => onAction("restart") },
 *   { label: "View logs", icon: Logs, onSelect: () => router.push(logsHref) },
 *   { type: "separator" },
 *   canDelete && { label: "Delete…", icon: Trash, variant: "destructive", onSelect: () => setConfirmOpen(true) },
 * ], { label: project.name });
 *
 * // 2) Inside lists, no extra DOM
 * <ContextMenuTarget items={[{ label: "Copy ID", icon: Copy, onSelect: () => copyText(c.id) }]}>
 *   <TableRow>…</TableRow>
 * </ContextMenuTarget>
 *
 * // 3) Server components / plain markup: copy items via data attributes
 * <code data-context-copy={container.id} data-context-copy-label="Copy container ID">{shortId}</code>
 *
 * // 4) Opt a subtree out (e.g. a code editor that wants the browser menu)
 * <div data-context-menu="native">…</div>
 * ```
 *
 * Menu order: text field (Cut/Copy/Paste/Select all) or selection (Copy/Search Home), then
 * registered groups nearest-first, then `data-context-copy` items, then link items, then the
 * global group (Back/Forward/Reload/Copy page link/Search…). Elements using radix ContextMenu
 * (`[data-slot="context-menu-trigger"]`) keep their own menu. Shift + right-click = native menu.
 */
export { ContextMenuProvider } from "./provider";
export { useContextMenuItems, useContextMenuRef, ContextMenuTarget } from "./use-context-menu-items";
export { registerContextMenuItems } from "./registry";
export { writeClipboard as copyText, openCommandMenu } from "./dom";
export { COPY_ATTR, COPY_LABEL_ATTR, NATIVE_ATTR } from "./resolve";
export type {
  ContextMenuActionItem,
  ContextMenuContext,
  ContextMenuEntry,
  ContextMenuEntryInput,
  ContextMenuItemsSource,
  ContextMenuLabelItem,
  ContextMenuRegistrationOptions,
  ContextMenuSeparatorItem,
  ContextMenuSource,
} from "./types";
