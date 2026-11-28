"use client";

import { useCallback, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { apiFetch } from "@/lib/api-client";
import type { GridPrefs } from "@/lib/grid-prefs";

/** Mobile targets are ≥44px; desktop stays Dokploy-compact. */
export const TOUCH = "h-11 md:h-8";

const subscribeNoop = () => () => {};

/**
 * False during SSR and the hydration pass, true afterwards. Save buttons stay disabled until
 * then, so a click can never fall through to a native form submit (full reload) before React
 * owns the form.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribeNoop,
    () => true,
    () => false,
  );
}

/** The instance settings fields the settings UI reads back from the API. */
export interface SettingsSnapshot {
  title: string;
  slogan: string;
  accent: string;
  logoType: "preset" | "upload";
  logoPreset: string | null;
  logoFile: string | null;
  loginBackground: string;
  loginMessage: string;
  gridPrefs: GridPrefs | null;
}

export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export const IMAGE_ACCEPT = IMAGE_TYPES.join(",");
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export function isImageFile(file: File): boolean {
  return (IMAGE_TYPES as readonly string[]).includes(file.type);
}

/** Client-side checks before an upload; returns an error message or null. */
export function checkImageFile(file: File): string | null {
  if (!isImageFile(file)) return "That file isn't a PNG, JPEG or WebP image. Pick one of those instead.";
  if (file.size > MAX_IMAGE_BYTES) return "That image is larger than 8 MB. Pick a smaller one or resize it.";
  return null;
}

function uploadErrorMessage(status: number, fallback: string): string {
  if (status === 413) return "That image is larger than 8 MB. Pick a smaller one or resize it.";
  if (status === 415) return "That file isn't a PNG, JPEG or WebP image. Pick one of those instead.";
  return fallback || "Upload failed. Try again.";
}

export type UploadResult =
  | { ok: true; settings: SettingsSnapshot | null }
  | { ok: false; error: string };

/**
 * POSTs a file as multipart form data. On success the routes return the updated settings,
 * so callers can update the UI without another request.
 */
export async function uploadFile(url: string, file: File): Promise<UploadResult> {
  const form = new FormData();
  form.append("file", file);
  const res = await apiFetch<{ ok: true; settings?: SettingsSnapshot }>(url, { method: "POST", body: form });
  if (!res.ok) return { ok: false, error: uploadErrorMessage(res.status, res.error) };
  return { ok: true, settings: res.data?.settings ?? null };
}

/** DELETE an uploaded image (logo or wallpaper). Returns the updated settings, or null on failure (toasted). */
export async function removeUpload(url: string): Promise<SettingsSnapshot | null> {
  const res = await apiFetch<{ ok: true; settings: SettingsSnapshot }>(url, { method: "DELETE" });
  if (!res.ok) {
    if (res.status !== 401) toast.error(res.error || "Couldn't remove the image. Try again.");
    return null;
  }
  return res.data.settings;
}

/**
 * PATCH /api/settings with a toast and a router refresh. Resolves with the saved settings
 * (the caller's new baseline) or null on failure.
 */
export function usePatchSettings() {
  const router = useRouter();
  return useCallback(
    async (patch: Record<string, unknown>): Promise<SettingsSnapshot | null> => {
      const res = await apiFetch<{ ok: true; settings: SettingsSnapshot }>("/api/settings", {
        method: "PATCH",
        json: patch,
      });
      if (!res.ok) {
        // 401 already redirected to /login with its own toast.
        if (res.status !== 401) toast.error(res.error || "Settings didn't save. Try again.");
        return null;
      }
      toast.success("Settings saved");
      router.refresh();
      return res.data.settings;
    },
    [router],
  );
}
