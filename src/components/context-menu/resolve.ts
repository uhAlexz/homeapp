import { toast } from "sonner";
import { ChevronLeft, ChevronRight, Copy, External, Link, Restart, Search } from "@/components/icons";
import {
  closestLink,
  copyFromField,
  currentSelectionText,
  cutFromField,
  historyAbilities,
  isMac,
  modKey,
  openCommandMenu,
  pasteIntoField,
  restoreFieldSelection,
  selectAllInField,
  writeClipboard,
  findTextField,
  type TextFieldInfo,
} from "./dom";
import { getContextMenuRegistration } from "./registry";
import type {
  ContextMenuContext,
  ContextMenuEntry,
  ContextMenuEntryInput,
  ContextMenuGroup,
  ContextMenuSource,
} from "./types";

/** Opt-out attribute: `data-context-menu="native"` lets the browser menu through inside that subtree. */
export const NATIVE_ATTR = "data-context-menu";
/** `data-context-copy="value"` (+ optional `data-context-copy-label`) adds a "Copy …" item. */
export const COPY_ATTR = "data-context-copy";
export const COPY_LABEL_ATTR = "data-context-copy-label";

export interface ResolvedGroup extends ContextMenuGroup {
  ctx: ContextMenuContext;
}

export interface ResolvedContextMenu {
  base: Omit<ContextMenuContext, "element">;
  /** Text field under the pointer; its group is built at render time (paste permission is async). */
  textField: TextFieldInfo | null;
  /** Contextual groups (selection, registered, data-context-copy, link), most specific first. */
  groups: ResolvedGroup[];
  global: ResolvedGroup;
}

export type PasteState = "available" | "blocked";

const truncate = (text: string, max = 24) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

function normalize(entries: readonly ContextMenuEntryInput[] | null | undefined): ContextMenuEntry[] {
  if (!entries) return [];
  const out: ContextMenuEntry[] = [];
  for (const entry of entries) {
    if (!entry) continue;
    if (entry.type === "separator" && (out.length === 0 || out[out.length - 1].type === "separator")) continue;
    out.push(entry.type === undefined || entry.type === "item" ? { ...entry, items: entry.items && normalize(entry.items) } : entry);
  }
  while (out.length && out[out.length - 1].type === "separator") out.pop();
  return out;
}

async function copyWithToast(text: string, success: string, failure: string) {
  if (await writeClipboard(text)) toast.success(success);
  else toast.error(failure);
}

function selectionGroup(ctx: ContextMenuContext, searchAvailable: boolean): ResolvedGroup {
  const text = ctx.selectionText;
  const mod = modKey();
  return {
    id: "selection",
    ctx,
    items: normalize([
      {
        id: "selection-copy",
        label: "Copy",
        icon: Copy,
        shortcut: `${mod}C`,
        // The text was captured when the menu opened (clicking the item may clear the live selection).
        onSelect: () =>
          void writeClipboard(text).then((ok) => {
            if (!ok) toast.error(`Couldn't copy. Press ${mod}C instead.`);
          }),
      },
      searchAvailable && {
        id: "selection-search",
        label: `Search Home for “${truncate(text)}”`,
        icon: Search,
        onSelect: () => openCommandMenu(text),
      },
    ]),
  };
}

function linkGroup(link: HTMLAnchorElement, ctx: ContextMenuContext): ResolvedGroup {
  const href = link.href;
  return {
    id: "link",
    ctx,
    items: [
      // Clicking the anchor keeps Next <Link> client navigation, target and download semantics.
      { id: "link-open", label: "Open link", icon: Link, onSelect: () => link.click() },
      {
        id: "link-open-tab",
        label: "Open in new tab",
        icon: External,
        onSelect: () => {
          window.open(href, "_blank", "noopener,noreferrer");
        },
      },
      {
        id: "link-copy",
        label: "Copy link",
        icon: Copy,
        onSelect: () => void copyWithToast(href, "Link copied", "Couldn't copy the link. Open it and copy it from the address bar."),
      },
    ],
  };
}

function globalGroup(ctx: ContextMenuContext, searchAvailable: boolean): ResolvedGroup {
  const history = historyAbilities();
  const mac = isMac();
  return {
    id: "global",
    ctx,
    items: normalize([
      { id: "back", label: "Back", icon: ChevronLeft, disabled: history.back === false, onSelect: () => window.history.back() },
      {
        id: "forward",
        label: "Forward",
        icon: ChevronRight,
        disabled: history.forward === false,
        onSelect: () => window.history.forward(),
      },
      { id: "reload", label: "Reload", icon: Restart, onSelect: () => window.location.reload() },
      {
        id: "copy-page-link",
        label: "Copy page link",
        icon: Link,
        onSelect: () =>
          void copyWithToast(window.location.href, "Page link copied", "Couldn't copy the link. Copy it from the address bar."),
      },
      searchAvailable && {
        id: "search",
        label: "Search…",
        icon: Search,
        shortcut: mac ? "⌘K" : "Ctrl K",
        onSelect: () => openCommandMenu(),
      },
    ]),
  };
}

/** Cut / Copy / Paste / Select all for the text field under the pointer. */
export function textFieldGroup(info: TextFieldInfo, paste: PasteState, ctx: ContextMenuContext): ResolvedGroup {
  const mod = modKey();
  const pasteHint = isMac() ? "Use ⌘V" : "Use Ctrl+V";
  const editable = !info.readOnly;
  // null = the browser can't tell (email/number inputs): let execCommand decide.
  const hasSelection = info.hasSelection !== false;
  const value =
    info.kind === "input"
      ? (info.element as HTMLInputElement | HTMLTextAreaElement).value
      : (info.element.textContent ?? "");
  return {
    id: "text-field",
    ctx,
    items: [
      {
        id: "cut",
        label: "Cut",
        shortcut: `${mod}X`,
        disabled: !editable || !hasSelection || info.isPassword,
        onSelect: () => cutFromField(info),
      },
      {
        id: "copy",
        label: "Copy",
        icon: Copy,
        shortcut: `${mod}C`,
        disabled: !hasSelection || info.isPassword,
        onSelect: () => copyFromField(info),
      },
      {
        id: "paste",
        label: "Paste",
        shortcut: paste === "blocked" ? undefined : `${mod}V`,
        hint: paste === "blocked" ? pasteHint : undefined,
        disabled: !editable || paste === "blocked",
        onSelect: () => {
          void pasteIntoField(info).then((ok) => {
            if (ok) return;
            restoreFieldSelection(info);
            toast.message(`The browser blocked pasting from the menu. ${pasteHint} instead.`);
          });
        },
      },
      {
        id: "select-all",
        label: "Select all",
        shortcut: `${mod}A`,
        disabled: value.length === 0,
        onSelect: () => selectAllInField(info),
      },
    ],
  };
}

/**
 * Builds every group for a right-click on `target`, walking up the DOM:
 * selection → registered items (nearest first) → data-context-copy → link → global.
 */
export function resolveContextMenu({
  target,
  x,
  y,
  source,
  searchAvailable,
}: {
  target: Element;
  x: number;
  y: number;
  source: ContextMenuSource;
  searchAvailable: boolean;
}): ResolvedContextMenu {
  const textField = findTextField(target);
  const selectionText = textField ? textField.selectedText : currentSelectionText();
  const base = { target, x, y, selectionText, source };
  const rootCtx: ContextMenuContext = { ...base, element: target };
  const groups: ResolvedGroup[] = [];

  if (!textField && selectionText) groups.push(selectionGroup(rootCtx, searchAvailable));

  const copies: ContextMenuEntry[] = [];
  for (let el: Element | null = target; el; el = el.parentElement) {
    const registration = getContextMenuRegistration(el);
    if (registration && !registration.options?.disabled) {
      const ctx: ContextMenuContext = { ...base, element: el };
      let items: ContextMenuEntry[] = [];
      try {
        const factory = registration.items;
        items = normalize(typeof factory === "function" ? factory(ctx) : factory);
      } catch {
        // A broken factory must not take the whole menu down; its group is skipped.
        items = [];
      }
      if (items.length) groups.push({ id: `registered-${groups.length}`, label: registration.options?.label, ctx, items });
    }
    const copyValue = el.getAttribute(COPY_ATTR);
    if (copyValue) {
      const label = el.getAttribute(COPY_LABEL_ATTR) || `Copy “${truncate(copyValue)}”`;
      copies.push({
        id: `copy-${copies.length}`,
        label,
        icon: Copy,
        onSelect: () => void copyWithToast(copyValue, "Copied", "Couldn't copy. Select the text and copy it manually."),
      });
    }
    if (registration?.options?.exclusive && !registration.options.disabled) break;
  }
  if (copies.length) groups.push({ id: "copy", ctx: rootCtx, items: copies });

  const link = textField ? null : closestLink(target);
  if (link) groups.push(linkGroup(link, rootCtx));

  return { base, textField, groups, global: globalGroup(rootCtx, searchAvailable) };
}
