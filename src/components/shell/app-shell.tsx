"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  House,
  FolderKanban,
  Eraser,
  Settings,
  LogOut,
  ChevronUp,
  CircleUserRound,
  type LucideIcon,
} from "lucide-react";
import { modules, type ModuleDefinition } from "@/lib/adapters/registry";
import { cn } from "@/lib/utils";
import { Logo } from "@/components/logo";
import { ModuleIcon } from "@/components/module-icon";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

export interface ShellBrand {
  title: string;
  accent: string;
  logoType: "preset" | "upload";
  logoPreset: string | null;
}

const MAIN_NAV: { href: string; label: string; icon: LucideIcon }[] = [
  { href: "/", label: "Home", icon: House },
  { href: "/projects", label: "Projects", icon: FolderKanban },
  { href: "/debloat", label: "Debloat", icon: Eraser },
  { href: "/settings", label: "Settings", icon: Settings },
];

function isActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

function BrandMark({ brand, size = "md" }: { brand: ShellBrand; size?: "md" | "lg" }) {
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <Logo
        logoType={brand.logoType}
        logoPreset={brand.logoPreset}
        accent={brand.accent}
        size={size}
      />
      <span className="truncate font-display text-base font-semibold text-foreground">
        {brand.title}
      </span>
    </span>
  );
}

function NavLink({
  href,
  label,
  icon: Icon,
  active,
  dimmed,
  onNavigate,
}: {
  href: string;
  label: string;
  icon: LucideIcon | null;
  active: boolean;
  dimmed?: boolean;
  onNavigate?: () => void;
}) {
  return (
    <Link
      href={href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm transition-colors duration-150 md:min-h-9",
        active
          ? "bg-primary/10 font-medium text-foreground"
          : "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
        dimmed && !active && "opacity-60 hover:opacity-90",
      )}
    >
      {Icon ? (
        <Icon
          className={cn(
            "size-4 shrink-0",
            active ? "text-primary" : "text-muted-foreground",
          )}
        />
      ) : null}
      <span className="truncate">{label}</span>
    </Link>
  );
}

function ModuleNavLink({
  mod,
  active,
  onNavigate,
}: {
  mod: ModuleDefinition;
  active: boolean;
  onNavigate?: () => void;
}) {
  return (
    <Link
      href={`/modules/${mod.slug}`}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm transition-colors duration-150 md:min-h-9",
        active
          ? "bg-primary/10 font-medium text-foreground"
          : "text-muted-foreground/70 hover:bg-sidebar-accent hover:text-foreground",
      )}
    >
      <ModuleIcon icon={mod.icon} className="size-4 shrink-0" />
      <span className="truncate">{mod.name}</span>
    </Link>
  );
}

function useSignOut() {
  const router = useRouter();
  return async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      router.push("/login");
      router.refresh();
    }
  };
}

export function AppShell({
  username,
  brand,
  children,
}: {
  username: string;
  brand: ShellBrand;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const [moreOpen, setMoreOpen] = useState(false);
  const signOut = useSignOut();

  return (
    <div className="min-h-dvh">
      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-60 flex-col border-r border-sidebar-border bg-sidebar md:flex">
        <div className="flex h-16 shrink-0 items-center px-4">
          <Link href="/" aria-label="Home">
            <BrandMark brand={brand} />
          </Link>
        </div>
        <nav className="flex-1 space-y-6 overflow-y-auto px-3 pb-4" aria-label="Main">
          <div className="space-y-1">
            {MAIN_NAV.map((item) => (
              <NavLink
                key={item.href}
                href={item.href}
                label={item.label}
                icon={item.icon}
                active={isActive(pathname, item.href)}
              />
            ))}
          </div>
          <div className="space-y-1">
            <p className="px-3 pb-1 text-xs text-muted-foreground/70">Coming soon</p>
            {modules.map((mod) => (
              <ModuleNavLink
                key={mod.slug}
                mod={mod}
                active={pathname === `/modules/${mod.slug}`}
              />
            ))}
          </div>
        </nav>
        <div className="shrink-0 border-t border-sidebar-border p-3">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button className="flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2 text-left transition-colors hover:bg-sidebar-accent">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent text-sm font-medium text-accent-foreground">
                  {username.charAt(0).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-foreground">{username}</span>
                  <span className="block text-xs text-muted-foreground">Signed in</span>
                </span>
                <ChevronUp className="size-4 shrink-0 text-muted-foreground" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="start" className="w-56">
              <DropdownMenuLabel className="font-normal">
                <span className="block text-sm text-foreground">{username}</span>
                <span className="block text-xs text-muted-foreground">Administrator</span>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => void signOut()}>
                <LogOut className="size-4" />
                Sign out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </aside>

      {/* Mobile top bar */}
      <header className="fixed inset-x-0 top-0 z-40 border-b border-border bg-background/90 pt-[env(safe-area-inset-top)] backdrop-blur md:hidden">
        <div className="flex h-14 items-center px-4">
          <Link href="/" aria-label="Home" className="flex min-w-0 items-center">
            <BrandMark brand={brand} />
          </Link>
        </div>
      </header>

      {/* Content */}
      <main className="md:pl-60">
        <div className="mx-auto w-full max-w-[1200px] px-4 pb-28 pt-[calc(3.5rem+env(safe-area-inset-top))] sm:px-6 md:px-8 md:pb-12 md:pt-10">
          {children}
        </div>
      </main>

      {/* Mobile bottom nav */}
      <nav
        className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background/90 backdrop-blur md:hidden"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
        aria-label="Main"
      >
        <div className="grid grid-cols-5">
          {MAIN_NAV.map((item) => {
            const active = isActive(pathname, item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px] transition-colors",
                  active ? "text-primary" : "text-muted-foreground",
                )}
              >
                <item.icon className="size-5" />
                {item.label}
              </Link>
            );
          })}
          <button
            type="button"
            onClick={() => setMoreOpen(true)}
            className="flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px] text-muted-foreground transition-colors"
          >
            <CircleUserRound className="size-5" />
            More
          </button>
        </div>
      </nav>

      {/* Mobile "More" sheet */}
      <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
        <SheetContent side="bottom" className="max-h-[80dvh] rounded-t-2xl">
          <SheetHeader>
            <SheetTitle>More</SheetTitle>
          </SheetHeader>
          <div className="space-y-6 overflow-y-auto px-4 pb-6">
            <div>
              <p className="px-1 pb-2 text-xs text-muted-foreground">Coming soon</p>
              <div className="space-y-1">
                {modules.map((mod) => (
                  <ModuleNavLink
                    key={mod.slug}
                    mod={mod}
                    active={pathname === `/modules/${mod.slug}`}
                    onNavigate={() => setMoreOpen(false)}
                  />
                ))}
              </div>
            </div>
            <Button
              variant="outline"
              className="w-full"
              onClick={() => {
                setMoreOpen(false);
                void signOut();
              }}
            >
              <LogOut className="size-4" />
              Sign out
            </Button>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
