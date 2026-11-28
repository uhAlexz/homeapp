"use client";

import { Fragment } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Separator } from "@/components/ui/separator";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Search } from "@/components/icons";
import { NotificationsBell } from "@/components/shell/notifications-bell";
import { useCommandMenu } from "@/components/command-menu";
import { useModKey } from "@/components/shell/use-mod-key";
import { useBreadcrumbOverride } from "@/components/shell/breadcrumbs";
import { breadcrumbsFor } from "@/lib/nav";

/**
 * Dokploy-style top bar: sidebar toggle, breadcrumb trail, search. Pages can replace the
 * URL-derived trail with data-backed titles via `useBreadcrumbs()` (shell/breadcrumbs.tsx).
 */
export function AppTopbar() {
  const pathname = usePathname();
  const override = useBreadcrumbOverride(pathname);
  const crumbs = override ?? breadcrumbsFor(pathname);
  const commandMenu = useCommandMenu();
  const shortcut = useModKey();

  return (
    <header
      data-testid="topbar"
      className="sticky top-0 z-30 flex shrink-0 items-center gap-2 border-b border-border bg-background/90 px-3 pt-[env(safe-area-inset-top)] backdrop-blur md:static md:border-0 md:bg-transparent md:px-1 md:pt-0 md:backdrop-blur-none"
    >
      <div className="flex h-12 min-w-0 flex-1 items-center gap-2">
        <SidebarTrigger className="-ml-1 md:ml-0" />
        <Separator orientation="vertical" className="mr-1 data-vertical:h-4 data-vertical:self-center" />
        <Breadcrumb className="min-w-0">
          <BreadcrumbList className="flex-nowrap">
            {crumbs.map((crumb, i) => {
              const last = i === crumbs.length - 1;
              return (
                <Fragment key={`${crumb.href}-${i}`}>
                  {i > 0 ? <BreadcrumbSeparator className="hidden sm:block" /> : null}
                  <BreadcrumbItem className={last ? "min-w-0" : "hidden sm:inline-flex"}>
                    {last ? (
                      <BreadcrumbPage className="truncate">{crumb.title}</BreadcrumbPage>
                    ) : (
                      <BreadcrumbLink asChild>
                        <Link href={crumb.href}>{crumb.title}</Link>
                      </BreadcrumbLink>
                    )}
                  </BreadcrumbItem>
                </Fragment>
              );
            })}
          </BreadcrumbList>
        </Breadcrumb>
      </div>
      <NotificationsBell />
      <Button
        variant="outline"
        size="sm"
        onClick={commandMenu.open}
        aria-label="Search"
        aria-haspopup="dialog"
        data-testid="topbar-search"
        aria-keyshortcuts={shortcut.ariaKeyShortcuts}
        className="h-8 gap-2 px-2 text-muted-foreground sm:pr-1.5 sm:pl-2.5 sm:pointer-coarse:pr-2.5 hover:text-foreground"
      >
        <Search aria-hidden="true" className="size-4" />
        <span className="hidden sm:inline">Search</span>
        {/* Keyboard hint only for fine pointers (CSS, so it's hydration-safe). */}
        <Kbd className="hidden sm:inline-flex sm:pointer-coarse:hidden">{shortcut.label}</Kbd>
      </Button>
    </header>
  );
}
