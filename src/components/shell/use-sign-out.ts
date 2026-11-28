"use client";

import { useCallback, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { apiFetch } from "@/lib/api-client";

export interface SignOutApi {
  signOut: () => Promise<void>;
  /** True while the logout request is in flight (show "Signing out…", disable the item). */
  pending: boolean;
}

/**
 * Ends the session and returns to the login screen (sidebar footer, Home account menu, command menu).
 * A 401 means the session is already gone, so it counts as signed out. Network or server
 * failures keep the user where they are with an error toast.
 */
export function useSignOut(): SignOutApi {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const busy = useRef(false);

  const signOut = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    const out = await apiFetch<unknown>("/api/auth/logout", { method: "POST", redirectOn401: false });
    if (out.ok || out.status === 401) {
      router.push("/login");
      router.refresh();
      // Stay "pending" until the navigation replaces this page.
      return;
    }
    busy.current = false;
    setPending(false);
    toast.error("Couldn't sign out. Try again.", { description: out.error, duration: 10_000 });
  }, [router]);

  return { signOut, pending };
}
