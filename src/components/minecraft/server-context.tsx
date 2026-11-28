"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { apiFetch } from "@/lib/api-client";
import type { MinecraftServer } from "@/lib/adapters/minecraft";

/**
 * Shared state for the Minecraft server page (`/modules/minecraft/<id>/*`):
 * the server view plus a 5 s poll so status/players stay live across tabs.
 * A 404 on refresh means the server was deleted — the user is sent back to
 * the module index.
 */

export const MINECRAFT_TABS = [
  { id: "console", title: "Console", href: "" },
  { id: "files", title: "Files", href: "/files" },
  { id: "mods", title: "Mods", href: "/mods" },
  { id: "backups", title: "Backups", href: "/backups" },
  { id: "settings", title: "Settings", href: "/settings" },
] as const;

export type MinecraftTabId = (typeof MINECRAFT_TABS)[number]["id"];

interface MinecraftServerContextValue {
  server: MinecraftServer;
  /** True when the last poll failed — the page shows last-known data. */
  stale: boolean;
  /** Refetch the server; resolves false when it failed or the server is gone. */
  refresh: () => Promise<boolean>;
}

const Ctx = createContext<MinecraftServerContextValue | null>(null);

const POLL_MS = 5_000;

export function MinecraftServerProvider({ initial, children }: { initial: MinecraftServer; children: ReactNode }) {
  const [server, setServer] = useState(initial);
  const [stale, setStale] = useState(false);
  const seqRef = useRef(0);
  const appliedRef = useRef(0);
  const router = useRouter();

  const refresh = useCallback(async (): Promise<boolean> => {
    const seq = ++seqRef.current;
    const out = await apiFetch<{ server: MinecraftServer }>(`/api/minecraft/servers/${initial.id}`, {
      redirectOn401: true,
    });
    if (seq < appliedRef.current) return out.ok;
    appliedRef.current = seq;
    if (out.ok) {
      setServer(out.data.server);
      setStale(false);
      return true;
    }
    if (out.status === 404) {
      router.replace("/modules/minecraft");
      return false;
    }
    setStale(true);
    return false;
  }, [initial.id, router]);

  useEffect(() => {
    const t = window.setInterval(() => {
      if (!document.hidden) void Promise.resolve().then(refresh);
    }, POLL_MS);
    const onVisible = () => {
      if (!document.hidden) void Promise.resolve().then(refresh);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  return <Ctx.Provider value={{ server, stale, refresh }}>{children}</Ctx.Provider>;
}

export function useMinecraftServer(): MinecraftServerContextValue {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useMinecraftServer must be used inside MinecraftServerProvider");
  return ctx;
}
