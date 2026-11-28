import type { ContextMenuRegistration } from "./types";

/**
 * Element → registration getter. A WeakMap (not React context) so registrations
 * work across portals and from any component, and never leak detached nodes.
 * The getter always returns the latest items from the registering component.
 */
const registry = new WeakMap<Element, () => ContextMenuRegistration>();

/** Marker attribute so registered elements are discoverable in devtools/e2e (`[data-context]`). */
export const CONTEXT_ATTR = "data-context";

/**
 * Register context-menu items on an element. Returns an unregister function.
 * Prefer `useContextMenuItems` / `<ContextMenuTarget>` in React code.
 */
export function registerContextMenuItems(
  element: Element,
  get: () => ContextMenuRegistration,
): () => void {
  registry.set(element, get);
  if (!element.hasAttribute(CONTEXT_ATTR)) element.setAttribute(CONTEXT_ATTR, "");
  return () => {
    if (registry.get(element) === get) {
      registry.delete(element);
      element.removeAttribute(CONTEXT_ATTR);
    }
  };
}

export function getContextMenuRegistration(element: Element): ContextMenuRegistration | null {
  return registry.get(element)?.() ?? null;
}
