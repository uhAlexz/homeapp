import { modules } from "@/lib/adapters/registry";

/** Single source of truth for management-shell navigation and breadcrumbs. */
export interface NavLink {
  title: string;
  href: string;
}

export const HOME_NAV: readonly NavLink[] = [
  { title: "Home", href: "/" },
  { title: "Projects", href: "/projects" },
  { title: "Debloat", href: "/debloat" },
];

export const SETTINGS_NAV: readonly NavLink[] = [
  { title: "General", href: "/settings" },
  { title: "Appearance", href: "/settings/appearance" },
  { title: "Account", href: "/settings/account" },
  { title: "About", href: "/settings/about" },
];

export const MODULE_NAV: readonly NavLink[] = modules.map((m) => ({
  title: m.name,
  href: `/modules/${m.slug}`,
}));

/** Breadcrumb trail for a pathname, e.g. "/settings/account" → Settings / Account. */
export function breadcrumbsFor(pathname: string): NavLink[] {
  if (pathname.startsWith("/settings")) {
    const page = SETTINGS_NAV.find((l) => l.href === pathname && l.href !== "/settings");
    return page ? [{ title: "Settings", href: "/settings" }, page] : [{ title: "Settings", href: "/settings" }];
  }
  if (pathname.startsWith("/modules/")) {
    const mod = MODULE_NAV.find((l) => l.href === pathname);
    return [{ title: "Modules", href: MODULE_NAV[0]?.href ?? "/" }, ...(mod ? [mod] : [])];
  }
  const top = HOME_NAV.find((l) => l.href !== "/" && pathname.startsWith(l.href));
  return top ? [top] : [];
}

/** Whether a nav link should render as active for the current pathname. */
export function isActive(href: string, pathname: string): boolean {
  if (href === "/" || href === "/settings") return pathname === href;
  return pathname === href || pathname.startsWith(`${href}/`);
}
