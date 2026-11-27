"use client";

import { useCallback } from "react";
import { useRouter } from "next/navigation";

/** Ends the session and returns to the login screen (sidebar footer, Home account menu, command menu). */
export function useSignOut(): () => Promise<void> {
  const router = useRouter();
  return useCallback(async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      router.push("/login");
      router.refresh();
    }
  }, [router]);
}
