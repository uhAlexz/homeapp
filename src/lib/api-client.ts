"use client";

import { useEffect } from "react";
import { toast } from "sonner";

/**
 * Shared client-side fetch helpers. Every browser → API call goes through `apiFetch`
 * so session expiry, offline and server errors are handled the same way everywhere.
 */

export type ApiResult<T> =
  | { ok: true; data: T; status: number }
  | {
      ok: false;
      error: string;
      status: number;
      data?: unknown;
      /** Server error details (`{ error, code?, hint?, field? }`) when present. */
      code?: string;
      hint?: string;
      field?: string;
    };

export const OFFLINE_MESSAGE = "Couldn't reach Home. Check your connection and try again.";
export const SESSION_EXPIRED_MESSAGE = "Your session expired. Sign in again to continue.";

let redirecting = false;

/** Send the user to /login, remembering where they were. Safe to call repeatedly. */
export function redirectToLogin(reason: "expired" | "signed-out" = "expired") {
  if (typeof window === "undefined" || redirecting) return;
  redirecting = true;
  const next = window.location.pathname + window.location.search;
  const params = new URLSearchParams({ next });
  if (reason === "expired") params.set("expired", "1");
  if (reason === "expired") toast.error(SESSION_EXPIRED_MESSAGE, { id: "session-expired" });
  // A hard navigation on purpose: drops all in-memory client state from the expired session.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.assign(`/login?${params.toString()}`);
}

function errorFrom(data: unknown, status: number): string {
  if (data && typeof data === "object" && "error" in data && typeof data.error === "string") {
    return data.error;
  }
  if (status === 429) return "Too many requests. Wait a moment and try again.";
  if (status >= 500) return `Home ran into a problem (${status}). Try again in a moment.`;
  return `Request failed (${status}).`;
}

function detailsFrom(data: unknown): { code?: string; hint?: string; field?: string } {
  if (!data || typeof data !== "object") return {};
  const d = data as Record<string, unknown>;
  return {
    ...(typeof d.code === "string" ? { code: d.code } : {}),
    ...(typeof d.hint === "string" ? { hint: d.hint } : {}),
    ...(typeof d.field === "string" ? { field: d.field } : {}),
  };
}

/**
 * JSON fetch that never throws.
 * - 401 → redirects to /login?next=…&expired=1 (unless `{ redirectOn401: false }`).
 * - Network failure → `{ ok: false, status: 0, error: OFFLINE_MESSAGE }`.
 * - Non-2xx → `{ ok: false, error }` using the server's `{ error }` message when present.
 */
export async function apiFetch<T>(
  url: string,
  init?: RequestInit & { redirectOn401?: boolean; json?: unknown },
): Promise<ApiResult<T>> {
  const { redirectOn401 = true, json, ...rest } = init ?? {};
  const requestInit: RequestInit = { cache: "no-store", ...rest };
  if (json !== undefined) {
    requestInit.body = JSON.stringify(json);
    requestInit.headers = { "Content-Type": "application/json", ...(rest.headers ?? {}) };
    requestInit.method ??= "POST";
  }
  let res: Response;
  try {
    res = await fetch(url, requestInit);
  } catch {
    return { ok: false, status: 0, error: OFFLINE_MESSAGE };
  }
  const data: unknown = await res.json().catch(() => null);
  if (res.status === 401 && redirectOn401) {
    redirectToLogin("expired");
    return { ok: false, status: 401, error: SESSION_EXPIRED_MESSAGE, data };
  }
  if (!res.ok) return { ok: false, status: res.status, error: errorFrom(data, res.status), data, ...detailsFrom(data) };
  return { ok: true, status: res.status, data: data as T };
}

/** Only allow same-origin relative paths as post-login destinations. */
export function safeNextPath(next: string | null | undefined): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return "/";
  if (next.startsWith("/login") || next.startsWith("/onboarding")) return "/";
  return next;
}

/** Warn before closing/reloading the tab while `active` (unsaved edits, running cleanup…). */
export function useBeforeUnload(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      // A session-expiry redirect must not be blocked by a "Leave site?" prompt.
      if (redirecting) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [active]);
}
