import { modules, type ModuleStatus } from "@/lib/adapters/registry";

/** Single source of truth for management-shell navigation and breadcrumbs. */
export interface NavLink {
  title: string;
  href: string;
  /** Module registry status; only set on MODULE_NAV entries. */
  status?: ModuleStatus;
}

export const HOME_NAV: readonly NavLink[] = [
  { title: "Home", href: "/" },
  { title: "Projects", href: "/projects" },
  { title: "Templates", href: "/templates" },
  { title: "Debloat", href: "/debloat" },
];

export const SETTINGS_NAV: readonly NavLink[] = [
  { title: "General", href: "/settings" },
  { title: "Appearance", href: "/settings/appearance" },
  { title: "Integrations", href: "/settings/integrations" },
  { title: "Notifications", href: "/settings/notifications" },
  { title: "Account", href: "/settings/account" },
  { title: "About", href: "/settings/about" },
];

export const MODULE_NAV: readonly NavLink[] = modules.map((m) => ({
  title: m.name,
  href: `/modules/${m.slug}`,
  status: m.status,
}));

/**
 * Project page tab titles by URL segment. Mirrors PROJECT_TABS in
 * src/components/project/project-context.tsx (a client module, so it can't be imported here).
 */
export const PROJECT_TAB_TITLES: Readonly<Record<string, string>> = {
  containers: "Containers",
  domains: "Domains",
  environment: "Environment",
  storage: "Storage",
  deployments: "Deployments",
  backups: "Backups",
  schedules: "Schedules",
  logs: "Logs",
  advanced: "Advanced",
};

/**
 * "/projects/<slug>/<tab>" → Projects / <Slug as title> / <Tab>. The project page replaces the
 * slug crumb with the real project name via `useBreadcrumbs` (src/components/shell/breadcrumbs.tsx).
 */
function projectCrumbs(pathname: string): NavLink[] | null {
  const parts = pathname.split("/").filter(Boolean);
  if (parts[0] !== "projects" || parts.length < 2) return null;
  const root: NavLink = { title: "Projects", href: "/projects" };
  if (parts[1] === "new") return [root, { title: "New project", href: "/projects/new" }];
  const base = `/projects/${parts[1]}`;
  const trail: NavLink[] = [root, { title: titleFromSegment(parts[1]), href: base }];
  const tab = parts[2];
  if (tab && PROJECT_TAB_TITLES[tab]) trail.push({ title: PROJECT_TAB_TITLES[tab], href: `${base}/${tab}` });
  return trail;
}

/** "/templates/<id>[/deploy]" → Templates / <Id as title> [/ Deploy]. Template pages may override the title. */
function templateCrumbs(pathname: string): NavLink[] | null {
  const parts = pathname.split("/").filter(Boolean);
  if (parts[0] !== "templates" || parts.length < 2) return null;
  const base = `/templates/${parts[1]}`;
  const trail: NavLink[] = [
    { title: "Templates", href: "/templates" },
    { title: titleFromSegment(parts[1]), href: base },
  ];
  if (parts[2] === "deploy") trail.push({ title: "Deploy", href: `${base}/deploy` });
  return trail;
}

/** Breadcrumb trail for a pathname, e.g. "/settings/account" → Settings / Account. */
export function breadcrumbsFor(pathname: string): NavLink[] {
  const project = projectCrumbs(pathname);
  if (project) return project;
  const template = templateCrumbs(pathname);
  if (template) return template;
  if (pathname.startsWith("/settings")) {
    const page = SETTINGS_NAV.find((l) => l.href === pathname && l.href !== "/settings");
    return page ? [{ title: "Settings", href: "/settings" }, page] : [{ title: "Settings", href: "/settings" }];
  }
  if (pathname.startsWith("/modules/")) {
    const mod = MODULE_NAV.find((l) => l.href === pathname);
    return [{ title: "Modules", href: MODULE_NAV[0]?.href ?? "/" }, ...(mod ? [mod] : [])];
  }
  const top = HOME_NAV.find((l) => l.href !== "/" && pathname.startsWith(l.href));
  if (top) return [top];
  // Unknown top-level route: title-case its first segment ("/system-logs/x" → "System logs").
  const segment = pathname.split("/").find(Boolean);
  if (!segment) return [];
  return [{ title: titleFromSegment(segment), href: `/${segment}` }];
}

function titleFromSegment(segment: string): string {
  let text = segment;
  try {
    text = decodeURIComponent(segment);
  } catch {
    // Malformed escape: show it as is.
  }
  const words = text.replace(/[-_]+/g, " ").trim();
  if (!words) return segment;
  // Sentence case, per the copy rules.
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Whether a nav link should render as active for the current pathname. */
export function isActive(href: string, pathname: string): boolean {
  if (href === "/" || href === "/settings") return pathname === href;
  return pathname === href || pathname.startsWith(`${href}/`);
}
