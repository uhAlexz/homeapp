import type { IconComponent } from "@/components/icons";

/** Where the menu was opened from. */
export type ContextMenuSource = "pointer" | "keyboard";

/** Passed to item factories and `onSelect` handlers. */
export interface ContextMenuContext {
  /** The element the user right-clicked (or the focused element for keyboard opens). */
  target: Element;
  /** The element the items were registered on (nearest registered ancestor of `target`). */
  element: Element;
  /** Viewport coordinates of the pointer (element's bottom-left corner for keyboard opens). */
  x: number;
  y: number;
  /** Text selected in the page when the menu opened ("" when none). */
  selectionText: string;
  source: ContextMenuSource;
}

export interface ContextMenuActionItem {
  type?: "item";
  /** Stable key; defaults to the label. */
  id?: string;
  label: string;
  icon?: IconComponent;
  /** Display-only shortcut hint, e.g. "⌘K" or "Ctrl C". */
  shortcut?: string;
  /** Muted secondary text under the label, e.g. "Use Ctrl+V". */
  hint?: string;
  disabled?: boolean;
  variant?: "default" | "destructive";
  /**
   * Runs synchronously when the item is chosen (still inside the user gesture, so clipboard
   * and window.open work), then the menu closes. Focus returns to the previously focused
   * element unless the handler moved it (e.g. opened a dialog). Rejections show a toast.
   */
  onSelect?: (ctx: ContextMenuContext) => void | Promise<void>;
  /** Optional submenu. When set, `onSelect` is ignored. */
  items?: ContextMenuEntry[];
}

export interface ContextMenuSeparatorItem {
  type: "separator";
}

export interface ContextMenuLabelItem {
  type: "label";
  label: string;
}

export type ContextMenuEntry = ContextMenuActionItem | ContextMenuSeparatorItem | ContextMenuLabelItem;

/** Falsy entries are dropped, so `[canStop && { label: "Stop", … }]` works. */
export type ContextMenuEntryInput = ContextMenuEntry | false | null | undefined;

/** Items, or a factory evaluated lazily every time the menu opens. */
export type ContextMenuItemsSource =
  | readonly ContextMenuEntryInput[]
  | ((ctx: ContextMenuContext) => readonly ContextMenuEntryInput[] | null | undefined);

export interface ContextMenuRegistrationOptions {
  /** Optional muted heading shown above this group. */
  label?: string;
  /**
   * Stop the walk at this element: registered ancestors (and `data-context-copy`
   * ancestors) don't contribute. Built-in text-field/selection/link and global
   * groups still apply.
   */
  exclusive?: boolean;
  /** Temporarily disable this registration without unmounting. */
  disabled?: boolean;
}

export interface ContextMenuRegistration {
  items: ContextMenuItemsSource;
  options?: ContextMenuRegistrationOptions;
}

/** A resolved group of entries rendered between separators. */
export interface ContextMenuGroup {
  id: string;
  label?: string;
  items: ContextMenuEntry[];
}
