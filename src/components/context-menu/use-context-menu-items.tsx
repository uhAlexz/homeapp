"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type ReactElement,
  type RefObject,
} from "react";
import { Slot } from "radix-ui";
import { registerContextMenuItems } from "./registry";
import type {
  ContextMenuItemsSource,
  ContextMenuRegistration,
  ContextMenuRegistrationOptions,
} from "./types";

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** Keeps a ref pointing at the latest items/options without re-registering. */
function useLatestRegistration(
  items: ContextMenuItemsSource,
  options: ContextMenuRegistrationOptions | undefined,
) {
  const latest = useRef<ContextMenuRegistration>({ items, options });
  useIsomorphicLayoutEffect(() => {
    latest.current = { items, options };
  });
  return latest;
}

/**
 * Attach contextual items to the element behind `ref`. Items (or the factory)
 * are read lazily when the menu opens, so there are no deps to manage.
 *
 * @example
 * const ref = useRef<HTMLDivElement>(null);
 * useContextMenuItems(ref, (ctx) => [
 *   { label: "Restart", icon: Restart, onSelect: () => restart(container.id) },
 *   { label: "View logs", icon: Logs, onSelect: () => router.push(logsHref) },
 *   { type: "separator" },
 *   canRemove && { label: "Remove", icon: Trash, variant: "destructive", onSelect: confirmRemove },
 * ]);
 * return <div ref={ref}>…</div>;
 */
export function useContextMenuItems(
  ref: RefObject<Element | null>,
  items: ContextMenuItemsSource,
  options?: ContextMenuRegistrationOptions,
): void {
  const latest = useLatestRegistration(items, options);
  // No deps on purpose: re-binds if `ref.current` changes between commits (cheap WeakMap set).
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    return registerContextMenuItems(element, () => latest.current);
  });
}

/**
 * Callback-ref flavour of `useContextMenuItems` for when you don't already hold a ref.
 *
 * @example
 * const menuRef = useContextMenuRef([{ label: "Copy ID", icon: Copy, onSelect: () => copy(id) }]);
 * return <tr ref={menuRef}>…</tr>;
 */
export function useContextMenuRef<T extends Element = HTMLElement>(
  items: ContextMenuItemsSource,
  options?: ContextMenuRegistrationOptions,
): (element: T | null) => void {
  const latest = useLatestRegistration(items, options);
  const cleanup = useRef<(() => void) | null>(null);
  return useCallback(
    (element: T | null) => {
      cleanup.current?.();
      cleanup.current = null;
      if (element) cleanup.current = registerContextMenuItems(element, () => latest.current);
    },
    [latest],
  );
}

/**
 * Wraps a single child (via Radix Slot, no extra DOM) and registers items on it.
 * Handy inside `.map()` where hooks per row are awkward.
 *
 * @example
 * {containers.map((c) => (
 *   <ContextMenuTarget key={c.id} label={c.name} items={() => containerItems(c)}>
 *     <TableRow>…</TableRow>
 *   </ContextMenuTarget>
 * ))}
 */
export function ContextMenuTarget({
  items,
  label,
  exclusive,
  disabled,
  children,
}: ContextMenuRegistrationOptions & {
  items: ContextMenuItemsSource;
  children: ReactElement;
}) {
  const ref = useContextMenuRef<HTMLElement>(items, { label, exclusive, disabled });
  return <Slot.Root ref={ref}>{children}</Slot.Root>;
}
