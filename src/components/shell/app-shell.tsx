"use client";

import type { ReactNode } from "react";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { Dock } from "@/components/dock/dock";
import { AppSidebar, type ShellBrand } from "@/components/shell/app-sidebar";
import { AppTopbar } from "@/components/shell/app-topbar";

export type { ShellBrand };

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
      <SidebarProvider defaultOpen={defaultOpen} className="md:h-svh md:overflow-hidden">
        <AppSidebar brand={brand} username={username} demoMode={demoMode} />
        <SidebarInset className="min-w-0 bg-background md:min-h-0 md:overflow-hidden md:bg-transparent md:peer-data-[variant=inset]:shadow-none">
          <AppTopbar />
          <div
            data-slot="app-panel"
            className="flex min-h-0 flex-1 flex-col md:overflow-hidden md:rounded-xl md:border md:border-border md:bg-background"
          >
            <div
              data-testid="app-content"
              className="min-h-0 flex-1 pb-[calc(var(--dock-height)+max(var(--dock-offset),env(safe-area-inset-bottom))+1.5rem)] md:overflow-y-auto md:pb-0"
            >
              {children}
            </div>
          </div>
        </SidebarInset>
      </SidebarProvider>
      <Dock variant="app" />
    </>
  );
}
