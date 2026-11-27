"use client";

import { useCallback, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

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

export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export const IMAGE_ACCEPT = IMAGE_TYPES.join(",");
export const MAX_IMAGE_BYTES = 1024 * 1024;

export function isImageFile(file: File): boolean {
  return (IMAGE_TYPES as readonly string[]).includes(file.type);
}

/** Client-side checks before an upload; returns an error message or null. */
export function checkImageFile(file: File): string | null {
  if (!isImageFile(file)) return "Only PNG, JPEG and WebP images are allowed";
  if (file.size > MAX_IMAGE_BYTES) return "Image must be 1 MB or smaller";
  return null;
}

/** POSTs a file as multipart form data. Returns an error message, or null on success. */
export async function uploadFile(url: string, file: File): Promise<string | null> {
  const form = new FormData();
  form.append("file", file);
  try {
    const res = await fetch(url, { method: "POST", body: form });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) return data.error ?? "Upload failed";
    return null;
  } catch {
    return "Upload failed. Check your connection and try again.";
  }
}

/** PATCH /api/settings with a toast and a router refresh. Resolves true on success. */
export function usePatchSettings() {
  const router = useRouter();
  return useCallback(
    async (patch: Record<string, unknown>): Promise<boolean> => {
      try {
        const res = await fetch("/api/settings", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        });
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) {
          toast.error(data.error ?? "Could not save settings");
          return false;
        }
        toast.success("Settings saved");
        router.refresh();
        return true;
      } catch {
        toast.error("Could not save settings. Check your connection and try again.");
        return false;
      }
    },
    [router],
  );
}
