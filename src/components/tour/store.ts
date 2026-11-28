"use client";

import { useCallback, useSyncExternalStore } from "react";

/**
 * Tiny localStorage-backed store for first-run guidance on Home: whether the "Get started"
 * card was dismissed, which manual steps were ticked and whether the spotlight tour ran.
 * Reads go through useSyncExternalStore (server snapshot = null), so nothing renders from
 * storage during SSR/hydration and there's no mismatch.
 */

export const GETTING_STARTED_KEY = "home.gettingStarted.v1";
const EVENT = "home:getting-started";

export interface GettingStartedState {
  dismissed: boolean;
  tourDone: boolean;
  /** Items the user ticked by hand (when Home can't detect them). */
  manual: Record<string, boolean>;
}

const EMPTY: GettingStartedState = { dismissed: false, tourDone: false, manual: {} };

function read(): string | null {
  try {
    return window.localStorage.getItem(GETTING_STARTED_KEY);
  } catch {
    return null;
  }
}

export function parseGettingStarted(raw: string | null): GettingStartedState {
  if (!raw) return EMPTY;
  try {
    const v = JSON.parse(raw) as Partial<GettingStartedState>;
    return {
      dismissed: v.dismissed === true,
      tourDone: v.tourDone === true,
      manual: v.manual && typeof v.manual === "object" ? (v.manual as Record<string, boolean>) : {},
    };
  } catch {
    return EMPTY;
  }
}

export function writeGettingStarted(next: GettingStartedState | null): void {
  try {
    if (next) window.localStorage.setItem(GETTING_STARTED_KEY, JSON.stringify(next));
    else window.localStorage.removeItem(GETTING_STARTED_KEY);
  } catch {
    // Private mode / storage full: the card just won't remember.
  }
  window.dispatchEvent(new Event(EVENT));
}

/** Called when onboarding finishes: show the card again on Home. */
export function resetGettingStarted(): void {
  writeGettingStarted(null);
}

function subscribe(onChange: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === GETTING_STARTED_KEY) onChange();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(EVENT, onChange);
  };
}

/** `null` until hydrated; then the parsed state plus an updater. */
export function useGettingStarted(): [GettingStartedState | null, (patch: (s: GettingStartedState) => GettingStartedState) => void] {
  // Snapshot is the raw string (stable between reads), parsed per render.
  const raw = useSyncExternalStore<string | null>(
    subscribe,
    () => read() ?? "",
    () => null,
  );
  const state = raw === null ? null : parseGettingStarted(raw || null);
  const update = useCallback((patch: (s: GettingStartedState) => GettingStartedState) => {
    writeGettingStarted(patch(parseGettingStarted(read())));
  }, []);
  return [state, update];
}
