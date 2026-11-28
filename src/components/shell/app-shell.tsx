"use client";

import type { ReactNode } from "react";
import { SidebarProvider } from "@/components/ui/sidebar";
import { Dock } from "@/components/dock/dock";
import { AppSidebar, type ShellBrand } from "@/components/shell/app-sidebar";
import { AppTopbar } from "@/components/shell/app-topbar";
import { SkipLink } from "@/components/shell/skip-link";
import { cn } from "@/lib/utils";

export type { ShellBrand };

/**
 * Same classes as shadcn's SidebarInset, but a <div>: SidebarInset renders <main>, and the
 * page's only <main> landmark is the scroll region below (so the skip link lands on content,
 * not on the top bar).
 */
const INSET =
  "relative flex w-full flex-1 flex-col bg-background md:peer-data-[variant=inset]:m-2 md:peer-data-[variant=inset]:ml-0 md:peer-data-[variant=inset]:rounded-xl md:peer-data-[variant=inset]:shadow-sm md:peer-data-[variant=inset]:peer-data-[state=collapsed]:ml-2";

/**
 * Management shell (Dokploy layout): inset sidebar, breadcrumb top bar and a framed
 * panel that scrolls on desktop. On mobile the sidebar is a sheet, the top bar sticks
 * and the glass dock is the primary nav. Pages manage their own width.
 */
export function AppShell({
  username,
  brand,
  demoMode,
  defaultOpen = true,
  children,
}: {
  username: string;
  brand: ShellBrand;
  demoMode: boolean;
  /** Initial desktop sidebar state (from the `sidebar_state` cookie). */
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  return (
    <>
      <SkipLink />
      <SidebarProvider defaultOpen={defaultOpen} className="md:h-svh md:overflow-hidden">
        <AppSidebar brand={brand} username={username} demoMode={demoMode} />
        <div
          data-slot="sidebar-inset"
          className={cn(
            INSET,
            "min-w-0 bg-background md:min-h-0 md:overflow-hidden md:bg-transparent md:peer-data-[variant=inset]:shadow-none",
          )}
        >
          <AppTopbar />
          <div
            data-slot="app-panel"
            className="flex min-h-0 flex-1 flex-col md:overflow-hidden md:rounded-xl md:border md:border-border md:bg-background"
          >
            <main
              id="main-content"
              tabIndex={-1}
              data-testid="app-content"
              className="min-h-0 flex-1 pb-[calc(var(--dock-height)+max(var(--dock-offset),env(safe-area-inset-bottom))+1.5rem)] outline-none md:overflow-y-auto md:pb-0"
            >
              {children}
            </main>
          </div>
        </div>
      </SidebarProvider>
      <Dock variant="app" />
    </>
  );
}
