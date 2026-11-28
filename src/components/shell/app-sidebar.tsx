"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import {
  Apps,
  ChevronsUpDown,
  Debloat,
  Home,
  Info,
  Logout,
  Palette,
  Plug,
  Projects,
  Settings,
  User,
  type IconComponent,
} from "@/components/icons";
import { Logo } from "@/components/logo";
import { ModuleIcon } from "@/components/module-icon";
import { useSignOut } from "@/components/shell/use-sign-out";
import { HOME_NAV, MODULE_NAV, SETTINGS_NAV, isActive } from "@/lib/nav";
import { modules } from "@/lib/adapters/registry";
import { APP_VERSION } from "@/lib/constants";

export interface ShellBrand {
  title: string;
  accent: string;
  logoType: "preset" | "upload";
  logoPreset: string | null;
}

const NAV_ICONS: Record<string, IconComponent> = {
  "/": Home,
  "/projects": Projects,
  "/templates": Apps,
  "/debloat": Debloat,
  "/settings": Settings,
  "/settings/appearance": Palette,
  "/settings/integrations": Plug,
  "/settings/account": User,
  "/settings/about": Info,
};

function NavItem({
  href,
  title,
  icon,
  pathname,
  onNavigate,
  badge,
}: {
  href: string;
  title: string;
  icon: (active: boolean) => ReactNode;
  pathname: string;
  onNavigate: () => void;
  badge?: string;
}) {
  const active = isActive(href, pathname);
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={active} tooltip={title}>
        <Link href={href} aria-current={active ? "page" : undefined} onClick={onNavigate}>
          {icon(active)}
          <span>{title}</span>
        </Link>
      </SidebarMenuButton>
      {badge ? (
        <SidebarMenuBadge className="border border-sidebar-border text-[11px] font-normal text-muted-foreground">
          {badge}
        </SidebarMenuBadge>
      ) : null}
    </SidebarMenuItem>
  );
}

function iconFor(href: string) {
  const Icon = NAV_ICONS[href] ?? Settings;
  function render(active: boolean) {
    return <Icon weight={active ? "Filled" : "Outline"} aria-hidden="true" />;
  }
  return render;
}

export function AppSidebar({
  brand,
  username,
  demoMode,
}: {
  brand: ShellBrand;
  username: string;
  demoMode: boolean;
}) {
  const pathname = usePathname();
  const { isMobile, setOpenMobile } = useSidebar();
  const { signOut, pending: signingOut } = useSignOut();
  const closeMobile = () => {
    if (isMobile) setOpenMobile(false);
  };
  const initial = username.trim().charAt(0).toUpperCase() || "?";

  return (
    <Sidebar
      variant="inset"
      collapsible="icon"
      className="*:data-[slot=sidebar-inner]:rounded-xl *:data-[slot=sidebar-inner]:border *:data-[slot=sidebar-inner]:border-sidebar-border"
    >
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild tooltip={brand.title}>
              <Link href="/" onClick={closeMobile} data-testid="sidebar-instance">
                <Logo
                  logoType={brand.logoType}
                  logoPreset={brand.logoPreset}
                  accent={brand.accent}
                  size="sm"
                  className="size-8 rounded-lg"
                />
                <span className="grid min-w-0 flex-1 text-left leading-tight">
                  <span className="truncate text-sm font-medium">{brand.title}</span>
                  <span className="truncate text-xs text-muted-foreground">Homelab</span>
                </span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <nav aria-label="Main" className="flex min-h-0 flex-1 flex-col">
        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupLabel>Home</SidebarGroupLabel>
            <SidebarMenu>
              {HOME_NAV.map((link) => (
                <NavItem
                  key={link.href}
                  href={link.href}
                  title={link.title}
                  icon={iconFor(link.href)}
                  pathname={pathname}
                  onNavigate={closeMobile}
                />
              ))}
            </SidebarMenu>
          </SidebarGroup>

          <SidebarGroup>
            <SidebarGroupLabel>Modules</SidebarGroupLabel>
            <SidebarMenu>
              {MODULE_NAV.map((link, i) => {
                const mod = modules[i];
                return (
                  <NavItem
                    key={link.href}
                    href={link.href}
                    title={link.title}
                    icon={(active) =>
                      mod ? <ModuleIcon icon={mod.icon} weight={active ? "Filled" : "Outline"} /> : null
                    }
                    pathname={pathname}
                    onNavigate={closeMobile}
                    badge={link.status === "coming-soon" ? "Soon" : undefined}
                  />
                );
              })}
            </SidebarMenu>
          </SidebarGroup>

          <SidebarGroup>
            <SidebarGroupLabel>Settings</SidebarGroupLabel>
            <SidebarMenu>
              {SETTINGS_NAV.map((link) => (
                <NavItem
                  key={link.href}
                  href={link.href}
                  title={link.title}
                  icon={iconFor(link.href)}
                  pathname={pathname}
                  onNavigate={closeMobile}
                />
              ))}
            </SidebarMenu>
          </SidebarGroup>
        </SidebarContent>
      </nav>

      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <SidebarMenuButton
                  size="lg"
                  data-testid="account-menu"
                  className="data-open:bg-sidebar-accent data-open:text-sidebar-accent-foreground"
                >
                  <Avatar className="size-8 rounded-lg after:rounded-lg">
                    <AvatarFallback className="rounded-lg bg-muted text-sm text-foreground">
                      {initial}
                    </AvatarFallback>
                  </Avatar>
                  <span className="grid min-w-0 flex-1 text-left leading-tight">
                    <span className="truncate text-sm font-medium">{username}</span>
                    <span className="truncate text-xs text-muted-foreground">Administrator</span>
                  </span>
                  <ChevronsUpDown aria-hidden="true" className="ml-auto size-4 text-muted-foreground" />
                </SidebarMenuButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                side={isMobile ? "top" : "right"}
                align="end"
                sideOffset={8}
                className="w-(--radix-dropdown-menu-trigger-width) min-w-56"
              >
                <DropdownMenuLabel className="p-0 font-normal">
                  <span className="flex items-center gap-2 px-1.5 py-1.5 text-left">
                    <Avatar className="size-8 rounded-lg after:rounded-lg">
                      <AvatarFallback className="rounded-lg bg-muted text-sm text-foreground">
                        {initial}
                      </AvatarFallback>
                    </Avatar>
                    <span className="grid min-w-0 flex-1 leading-tight">
                      <span className="truncate text-sm font-medium text-foreground">{username}</span>
                      <span className="truncate text-xs text-muted-foreground">Administrator</span>
                    </span>
                  </span>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuItem asChild>
                    <Link href="/settings" onClick={closeMobile}>
                      <Settings aria-hidden="true" />
                      Settings
                    </Link>
                  </DropdownMenuItem>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={(event) => {
                    // Keep the menu open so the pending state stays visible.
                    event.preventDefault();
                    void signOut();
                  }}
                  disabled={signingOut}
                  aria-busy={signingOut || undefined}
                  data-testid="sign-out"
                >
                  <Logout aria-hidden="true" />
                  {signingOut ? "Signing out…" : "Sign out"}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarMenuItem>
        </SidebarMenu>
        <div
          className="flex items-center justify-center gap-2 pb-1 text-xs text-muted-foreground group-data-[collapsible=icon]:hidden"
          data-testid="sidebar-version"
        >
          <span className="tabular-nums">Version v{APP_VERSION}</span>
          {demoMode ? (
            <Badge
              variant="outline"
              className="h-4.5 px-1.5 text-[11px] font-normal text-muted-foreground"
              data-testid="demo-indicator"
              title="Demo mode: sample containers, nothing touches Docker"
            >
              Demo
            </Badge>
          ) : null}
        </div>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
