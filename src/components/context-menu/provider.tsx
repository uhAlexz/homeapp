"use client";

/**
 * Global custom context menu. The browser's native menu never shows inside Home
 * (Shift + right-click is the escape hatch).
 *
 * Implementation choice: a radix DropdownMenu, controlled-open and non-modal, whose
 * Trigger is an invisible fixed-position box at the pointer (0×0) or around the focused
 * element (keyboard). That reuses radix's menu a11y (role="menu"/"menuitem", roving focus,
 * arrow keys, typeahead, Escape, submenus) and floating-ui collision handling (flip/shift),
 * and lets us own focus return. radix ContextMenu can't be opened programmatically, so it
 * isn't used here; elements that already use it (`[data-slot="context-menu-trigger"]`, e.g.
 * home app tiles) keep their own menu.
 *
 * The content is wrapped in a DismissableLayer *Branch* so a right-click inside an open
 * Dialog/Sheet/Popover doesn't dismiss it when focus or clicks land in this menu (the menu
 * isn't part of their React tree). `@radix-ui/react-dismissable-layer` must resolve to the
 * same single copy radix-ui uses (it's hoisted; pin it in package.json at that version).
 */

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePathname } from "next/navigation";
import { DropdownMenu as Menu } from "radix-ui";
import { DismissableLayerBranch } from "@radix-ui/react-dismissable-layer";
import { toast } from "sonner";
import { ChevronRight } from "@/components/icons";
import { cn } from "@/lib/utils";
import { canReadClipboard, queryClipboardReadPermission } from "./dom";
import {
  NATIVE_ATTR,
  resolveContextMenu,
  textFieldGroup,
  type PasteState,
  type ResolvedContextMenu,
  type ResolvedGroup,
} from "./resolve";
import type { ContextMenuActionItem, ContextMenuContext, ContextMenuEntry, ContextMenuSource } from "./types";

/** Marks our content so a right-click inside it is swallowed instead of reopening. */
const MENU_ATTR = "data-home-context-menu";
/** Window after a ContextMenu/Shift+F10 keydown during which a `contextmenu` event counts as keyboard. */
const KEYBOARD_WINDOW_MS = 600;
/** If the browser fires no `contextmenu` after the key, open ourselves after this delay. */
const KEYBOARD_FALLBACK_MS = 200;

interface Anchor {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface MenuState {
  key: number;
  open: boolean;
  path: string;
  anchor: Anchor;
  source: ContextMenuSource;
  resolved: ResolvedContextMenu;
}

// Classes mirror src/components/ui/dropdown-menu.tsx (content/item/label/separator/shortcut/sub).
const CONTENT_CLASS =
  "z-50 max-h-(--radix-dropdown-menu-content-available-height) min-w-48 max-w-80 origin-(--radix-dropdown-menu-content-transform-origin) overflow-x-hidden overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-[state=closed]:overflow-hidden data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95";
const ITEM_CLASS =
  "group/dropdown-menu-item relative flex cursor-default items-center gap-1.5 rounded-md px-1.5 py-1 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-[variant=destructive]:text-destructive data-[variant=destructive]:focus:bg-destructive/10 data-[variant=destructive]:focus:text-destructive dark:data-[variant=destructive]:focus:bg-destructive/20 data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 data-[variant=destructive]:*:[svg]:text-destructive";
const SUB_TRIGGER_CLASS =
  "flex cursor-default items-center gap-1.5 rounded-md px-1.5 py-1 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-open:bg-accent data-open:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4";
const SUB_CONTENT_CLASS =
  "z-50 min-w-[96px] origin-(--radix-dropdown-menu-content-transform-origin) overflow-hidden rounded-lg bg-popover p-1 text-popover-foreground shadow-lg ring-1 ring-foreground/10 duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95";
const LABEL_CLASS = "px-1.5 py-1 text-xs font-medium text-muted-foreground";
const SEPARATOR_CLASS = "-mx-1 my-1 h-px bg-border";
const SHORTCUT_CLASS =
  "ml-auto pl-4 text-xs tracking-widest text-muted-foreground group-focus/dropdown-menu-item:text-accent-foreground";

const pointAnchor = (x: number, y: number): Anchor => ({ left: x, top: y, width: 0, height: 0 });

function elementAnchor(el: Element): Anchor {
  const rect = el.getBoundingClientRect();
  // Clamp so a partly scrolled-out element still anchors inside the viewport.
  const top = Math.min(Math.max(rect.top, 0), window.innerHeight);
  const left = Math.min(Math.max(rect.left, 0), window.innerWidth);
  return { left, top, width: Math.max(0, Math.min(rect.width, window.innerWidth - left)), height: Math.max(0, Math.min(rect.height, window.innerHeight - top)) };
}

function eventElement(event: Event): Element | null {
  const target = event.target;
  if (target instanceof Element) return target;
  if (target instanceof Node) return target.parentElement;
  return null;
}

const isSearchAvailable = (path: string) => !path.startsWith("/login") && !path.startsWith("/onboarding");

function reportError(err: unknown) {
  toast.error(err instanceof Error && err.message ? err.message : "That didn't work. Try again.");
}

function runItem(item: ContextMenuActionItem, ctx: ContextMenuContext) {
  try {
    const result: unknown = item.onSelect?.(ctx);
    if (result instanceof Promise) result.catch(reportError);
  } catch (err) {
    reportError(err);
  }
}

function hasIcons(entries: ContextMenuEntry[]): boolean {
  return entries.some((e) => (e.type === undefined || e.type === "item") && (Boolean(e.icon) || (e.items ? hasIcons(e.items) : false)));
}

function Entries({ entries, ctx, iconColumn }: { entries: ContextMenuEntry[]; ctx: ContextMenuContext; iconColumn: boolean }) {
  return entries.map((entry, index) => {
    if (entry.type === "separator") return <Menu.Separator key={`sep-${index}`} className={SEPARATOR_CLASS} />;
    if (entry.type === "label") {
      return (
        <Menu.Label key={`label-${index}`} className={cn(LABEL_CLASS, iconColumn && "pl-7")}>
          {entry.label}
        </Menu.Label>
      );
    }
    const key = entry.id ?? `${entry.label}-${index}`;
    const Icon = entry.icon;
    const glyph = Icon ? <Icon size={16} aria-hidden /> : iconColumn ? <span aria-hidden className="size-4 shrink-0" /> : null;
    const body = (
      <>
        {glyph}
        <span className="flex min-w-0 flex-col">
          <span className="truncate">{entry.label}</span>
          {entry.hint ? <span className="text-xs text-muted-foreground">{entry.hint}</span> : null}
        </span>
        {entry.shortcut ? <span className={SHORTCUT_CLASS}>{entry.shortcut}</span> : null}
      </>
    );
    if (entry.items && entry.items.length > 0) {
      return (
        <Menu.Sub key={key}>
          <Menu.SubTrigger className={SUB_TRIGGER_CLASS} disabled={entry.disabled} textValue={entry.label}>
            {body}
            <ChevronRight size={16} aria-hidden className="ml-auto" />
          </Menu.SubTrigger>
          {/* Not portaled: stays inside the DismissableLayer branch. */}
          <Menu.SubContent className={SUB_CONTENT_CLASS} sideOffset={2} alignOffset={-4} collisionPadding={8}>
            <Entries entries={entry.items} ctx={ctx} iconColumn={hasIcons(entry.items)} />
          </Menu.SubContent>
        </Menu.Sub>
      );
    }
    return (
      <Menu.Item
        key={key}
        className={ITEM_CLASS}
        data-variant={entry.variant ?? "default"}
        disabled={entry.disabled}
        textValue={entry.label}
        onSelect={() => runItem(entry, ctx)}
      >
        {body}
      </Menu.Item>
    );
  });
}

/**
 * Mount once in the root layout around the app. Feature code attaches items with
 * `useContextMenuItems`, `useContextMenuRef`, `<ContextMenuTarget>` or `data-context-copy`.
 */
export function ContextMenuProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? "/";
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [paste, setPaste] = useState<{ key: number; state: PasteState } | null>(null);

  const keyRef = useRef(0);
  const previousFocus = useRef<HTMLElement | null>(null);
  const interactedOutside = useRef(false);
  const lastPointerType = useRef<string>("mouse");
  const keyboard = useRef<{ at: number; consumed: boolean; timer: number | null }>({ at: -Infinity, consumed: true, timer: null });
  const contentRef = useRef<HTMLDivElement>(null);

  const close = useCallback(() => setMenu((m) => (m && m.open ? { ...m, open: false } : m)), []);

  // Plain functions (not effect events): only ever called from the listeners below, which
  // are effect events and therefore always see this render's closures.
  const openMenu = (target: Element, anchor: Anchor, source: ContextMenuSource) => {
    const active = document.activeElement;
    // Re-opening while the previous menu still has focus keeps the original focus target.
    if (!(active instanceof Element && active.closest(`[${MENU_ATTR}]`))) {
      previousFocus.current = active instanceof HTMLElement && active !== document.body ? active : null;
    }
    interactedOutside.current = false;
    const key = ++keyRef.current;
    const resolved = resolveContextMenu({
      target,
      x: anchor.left,
      y: anchor.top + anchor.height,
      source,
      searchAvailable: isSearchAvailable(pathname),
    });
    setMenu({ key, open: true, path: pathname, anchor, source, resolved });
    if (resolved.textField) {
      if (!canReadClipboard()) {
        setPaste({ key, state: "blocked" });
      } else {
        setPaste({ key, state: "available" });
        void queryClipboardReadPermission().then((state) => {
          if (state === "denied" && keyRef.current === key) setPaste({ key, state: "blocked" });
        });
      }
    }
  };

  const pointerTypeOf = (event: MouseEvent): string => {
    const own = (event as PointerEvent).pointerType;
    return typeof own === "string" && own ? own : lastPointerType.current;
  };

  const onPointerDown = useEffectEvent((event: PointerEvent) => {
    lastPointerType.current = event.pointerType || "mouse";
  });

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const isMenuKey = event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);
    if (!isMenuKey) return;
    const state = keyboard.current;
    state.at = performance.now();
    state.consumed = false;
    if (state.timer !== null) window.clearTimeout(state.timer);
    // Some platforms fire no `contextmenu` for the key; open at the focused element ourselves.
    state.timer = window.setTimeout(() => {
      state.timer = null;
      if (state.consumed) return;
      state.consumed = true;
      const el = document.activeElement;
      if (!el || el === document.body || el.closest(`[${MENU_ATTR}], [role="menu"], [${NATIVE_ATTR}="native"]`)) return;
      if (el.closest('[data-slot="context-menu-trigger"]')) return;
      openMenu(el, elementAnchor(el), "keyboard");
    }, KEYBOARD_FALLBACK_MS);
  });

  /** Classifies a contextmenu event; null = let it be (native or owned by someone else). */
  const classify = (event: MouseEvent): { target: Element; source: ContextMenuSource } | null => {
    const target = eventElement(event);
    if (!target) return null;
    const fromKeyboard = performance.now() - keyboard.current.at < KEYBOARD_WINDOW_MS && !keyboard.current.consumed;
    if (fromKeyboard) {
      keyboard.current.consumed = true;
      if (keyboard.current.timer !== null) window.clearTimeout(keyboard.current.timer);
      keyboard.current.timer = null;
    } else {
      if (event.shiftKey) return null; // escape hatch: browser menu
      // Only intercept mouse: touch/pen long-press keeps native text selection & callouts.
      const type = pointerTypeOf(event);
      if (type === "touch" || type === "pen") return null;
    }
    if (target.closest(`[${NATIVE_ATTR}="native"]`)) return null;
    return { target, source: fromKeyboard ? "keyboard" : "pointer" };
  };

  const open = (event: MouseEvent, target: Element, source: ContextMenuSource) => {
    event.preventDefault();
    // Right-click inside an open menu/listbox (ours or radix): swallow, don't stack menus.
    if (target.closest(`[${MENU_ATTR}], [role="menu"], [role="listbox"]`)) return;
    if (source === "keyboard") {
      const el = document.activeElement && document.activeElement !== document.body ? document.activeElement : target;
      openMenu(el, elementAnchor(el), "keyboard");
    } else {
      openMenu(target, pointAnchor(event.clientX, event.clientY), "pointer");
    }
  };

  const onContextMenuCapture = useEffectEvent((event: MouseEvent) => {
    const hit = classify(event);
    if (!hit) return;
    // radix ContextMenu triggers own their menu (they preventDefault in their React handler,
    // which a capture-phase preventDefault here would cancel). The window fallback below
    // catches triggers that didn't handle it (e.g. disabled).
    if (hit.target.closest('[data-slot="context-menu-trigger"]')) return;
    open(event, hit.target, hit.source);
  });

  const onContextMenuFallback = useEffectEvent((event: MouseEvent) => {
    if (event.defaultPrevented) return;
    const target = eventElement(event);
    if (!target?.closest('[data-slot="context-menu-trigger"]')) return;
    if (event.shiftKey || target.closest(`[${NATIVE_ATTR}="native"]`)) return;
    const type = pointerTypeOf(event);
    if (type === "touch" || type === "pen") return;
    open(event, target, "pointer");
  });

  useEffect(() => {
    const onPointer = (e: PointerEvent) => onPointerDown(e);
    const onKey = (e: KeyboardEvent) => onKeyDown(e);
    const onCapture = (e: MouseEvent) => onContextMenuCapture(e);
    const onFallback = (e: MouseEvent) => onContextMenuFallback(e);
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("contextmenu", onCapture, true);
    window.addEventListener("contextmenu", onFallback);
    const keyboardState = keyboard.current;
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("contextmenu", onCapture, true);
      window.removeEventListener("contextmenu", onFallback);
      if (keyboardState.timer !== null) window.clearTimeout(keyboardState.timer);
    };
  }, []);

  const isOpen = Boolean(menu?.open && menu.path === pathname);

  // Close when the user scrolls outside the menu, on resize and on window blur, like native
  // menus. Listens to `wheel`/`touchmove` rather than `scroll` so programmatic scrolling
  // (e.g. the log viewer following new lines) doesn't snap the menu shut.
  useEffect(() => {
    if (!isOpen) return;
    const onUserScroll = (event: Event) => {
      const t = event.target;
      if (t instanceof Node && contentRef.current?.contains(t)) return;
      close();
    };
    window.addEventListener("wheel", onUserScroll, { capture: true, passive: true });
    window.addEventListener("touchmove", onUserScroll, { capture: true, passive: true });
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("wheel", onUserScroll, { capture: true });
      window.removeEventListener("touchmove", onUserScroll, { capture: true });
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, [isOpen, close]);

  const onCloseAutoFocus = (event: Event, key: number) => {
    event.preventDefault();
    if (key !== keyRef.current) return; // a newer menu is open; don't steal its focus
    const outside = interactedOutside.current;
    interactedOutside.current = false;
    const target = previousFocus.current;
    previousFocus.current = null;
    if (outside || !target || !target.isConnected) return;
    const active = document.activeElement;
    // Respect handlers that moved focus (opened a dialog, focused a field).
    if (active && active !== document.body && !active.closest(`[${MENU_ATTR}]`)) return;
    target.focus({ preventScroll: true });
  };

  let groups: ResolvedGroup[] = [];
  if (menu) {
    const { resolved } = menu;
    const pasteState: PasteState = paste?.key === menu.key ? paste.state : canReadClipboard() ? "available" : "blocked";
    const textGroup = resolved.textField
      ? textFieldGroup(resolved.textField, pasteState, { ...resolved.base, element: resolved.textField.element })
      : null;
    groups = [...(textGroup ? [textGroup] : []), ...resolved.groups, resolved.global].filter((g) => g.items.length > 0);
  }
  const iconColumn = groups.some((g) => hasIcons(g.items));

  return (
    <>
      {children}
      {menu ? (
        <Menu.Root key={menu.key} open={isOpen} onOpenChange={(next) => (next ? undefined : close())} modal={false}>
          <Menu.Trigger asChild>
            <span
              aria-hidden="true"
              tabIndex={-1}
              data-home-context-menu-anchor=""
              style={{
                position: "fixed",
                left: menu.anchor.left,
                top: menu.anchor.top,
                width: menu.anchor.width,
                height: menu.anchor.height,
                pointerEvents: "none",
              }}
            >
              <span className="sr-only">Context menu</span>
            </span>
          </Menu.Trigger>
          <Menu.Portal>
            {/* Branch via asChild → the content element itself is the branch, and the portal's
                Presence still sees the content node, so the exit animation is kept. */}
            <DismissableLayerBranch asChild>
              <Menu.Content
                ref={contentRef}
                data-home-context-menu=""
                data-slot="dropdown-menu-content"
                data-testid="context-menu"
                side="bottom"
                align="start"
                sideOffset={2}
                collisionPadding={8}
                loop
                className={CONTENT_CLASS}
                onCloseAutoFocus={(event) => onCloseAutoFocus(event, menu.key)}
                onInteractOutside={() => {
                  interactedOutside.current = true;
                }}
                onContextMenu={(event) => event.preventDefault()}
              >
                {groups.map((group, index) => (
                  <Menu.Group key={group.id}>
                    {index > 0 ? <Menu.Separator className={SEPARATOR_CLASS} /> : null}
                    {group.label ? (
                      <Menu.Label className={cn(LABEL_CLASS, "truncate", iconColumn && "pl-7")}>{group.label}</Menu.Label>
                    ) : null}
                    <Entries entries={group.items} ctx={group.ctx} iconColumn={iconColumn} />
                  </Menu.Group>
                ))}
                {menu.source === "pointer" ? (
                  <div role="none" className="mt-1 border-t px-1.5 pt-1.5 pb-0.5 text-[11px] leading-tight text-muted-foreground">
                    Shift + right-click for the browser menu
                  </div>
                ) : null}
              </Menu.Content>
            </DismissableLayerBranch>
          </Menu.Portal>
        </Menu.Root>
      ) : null}
    </>
  );
}
