/**
 * Client-safe integration metadata: labels, copy, icons and small pure helpers.
 *
 * The backend constants (TOKEN_PAGES, CLOUDFLARE_PERMISSIONS, REQUIRED_SCOPES) live in
 * src/lib/integrations/verify.ts, which imports node:http and can't be bundled for the
 * browser. Server pages turn them into a serialisable `ProviderCatalog` with
 * `getProviderCatalog()` (./catalog.ts) and pass it down as a prop.
 */
import type { IntegrationKind } from "@/lib/db/schema";
import type { IntegrationView } from "@/lib/integrations/service";
import type { VerifiedAccount } from "@/lib/integrations/verify";

export type { IntegrationKind, IntegrationView, VerifiedAccount };

/** Stand-in base URL used to build token page templates on the server. */
export const BASE_PLACEHOLDER = "https://home-base-url.invalid";

export const PROVIDER_KINDS = ["github", "gitea", "gitlab", "gitbucket", "cloudflare", "tailscale"] as const satisfies readonly IntegrationKind[];

export function isProviderKind(value: unknown): value is IntegrationKind {
  return typeof value === "string" && (PROVIDER_KINDS as readonly string[]).includes(value);
}

export type ProviderGroup = "code" | "networking";

export interface ProviderMeta {
  kind: IntegrationKind;
  /** Short name used in sentences ("Connected GitHub as alex"). */
  label: string;
  /** Card title (e.g. "Gitea / Forgejo"). */
  title: string;
  group: ProviderGroup;
  /** What connecting it enables, shown under the title. */
  enables: string;
  /** One sentence for the not-connected state. */
  blurb: string;
  /** Vendored logo in public/app-icons (null → drawn mark or glyph). */
  iconSlug: string | null;
  /** Whether a server URL is needed: never, optionally (GitHub Enterprise / self-managed GitLab) or always. */
  baseUrl: "none" | "optional" | "required";
  baseUrlPlaceholder: string;
  /** Label for the "Self-hosted?" disclosure on optional base URLs. */
  selfHostedLabel?: string;
  tokenLabel: string;
  tokenPlaceholder: string;
  /** Where to click once the token page is open, in one short sentence. */
  tokenSteps: string;
  /** What stops working on disconnect. */
  dependents: string;
}

export const PROVIDERS: Record<IntegrationKind, ProviderMeta> = {
  github: {
    kind: "github",
    label: "GitHub",
    title: "GitHub",
    group: "code",
    enables: "Deploy from repositories",
    blurb: "Deploy stacks straight from your GitHub repositories and redeploy on every push.",
    iconSlug: null,
    baseUrl: "optional",
    baseUrlPlaceholder: "https://github.example.com",
    selfHostedLabel: "Using GitHub Enterprise Server?",
    tokenLabel: "Personal access token (classic)",
    tokenPlaceholder: "ghp_…",
    tokenSteps: "The scopes are already ticked. Scroll down, click Generate token and copy it.",
    dependents: "Stacks deployed from GitHub stop pulling new commits and their webhooks stop working until you connect again.",
  },
  gitea: {
    kind: "gitea",
    label: "Gitea",
    title: "Gitea / Forgejo",
    group: "code",
    enables: "Deploy from repositories",
    blurb: "Deploy from repositories on your own Gitea or Forgejo server.",
    iconSlug: "gitea",
    baseUrl: "required",
    baseUrlPlaceholder: "https://git.example.com",
    tokenLabel: "Access token",
    tokenPlaceholder: "Paste the token",
    tokenSteps: "Under Generate new token, name it Home, set the permissions below and click Generate token.",
    dependents: "Stacks deployed from this server stop pulling new commits and their webhooks stop working until you connect again.",
  },
  gitlab: {
    kind: "gitlab",
    label: "GitLab",
    title: "GitLab",
    group: "code",
    enables: "Deploy from repositories",
    blurb: "Deploy from GitLab.com or a self-managed GitLab and redeploy on every push.",
    iconSlug: "gitlab",
    baseUrl: "optional",
    baseUrlPlaceholder: "https://gitlab.example.com",
    selfHostedLabel: "Using a self-managed GitLab?",
    tokenLabel: "Personal access token",
    tokenPlaceholder: "glpat-…",
    tokenSteps: "The name and scopes are filled in. Pick an expiry date, click Create token and copy it.",
    dependents: "Stacks deployed from GitLab stop pulling new commits and their webhooks stop working until you connect again.",
  },
  gitbucket: {
    kind: "gitbucket",
    label: "GitBucket",
    title: "GitBucket",
    group: "code",
    enables: "Deploy from repositories",
    blurb: "Deploy from repositories on your GitBucket server.",
    iconSlug: null,
    baseUrl: "required",
    baseUrlPlaceholder: "https://gitbucket.example.com",
    tokenLabel: "Access token",
    tokenPlaceholder: "Paste the token",
    tokenSteps: "Under Personal access tokens, enter Home as the note, click Generate token and copy it.",
    dependents: "Stacks deployed from GitBucket stop pulling new commits until you connect again.",
  },
  cloudflare: {
    kind: "cloudflare",
    label: "Cloudflare",
    title: "Cloudflare",
    group: "networking",
    enables: "Domains and tunnels",
    blurb: "Give apps a public address on your domain through a Cloudflare Tunnel, no open ports.",
    iconSlug: "cloudflare",
    baseUrl: "none",
    baseUrlPlaceholder: "",
    tokenLabel: "API token",
    tokenPlaceholder: "Paste the API token",
    tokenSteps: "Click Create Token, then Create Custom Token. Add the four permissions below, include your account and zones, then Continue to summary and Create Token.",
    dependents: "Domains served through Cloudflare stop updating and new tunnels can't be created until you connect again.",
  },
  tailscale: {
    kind: "tailscale",
    label: "Tailscale",
    title: "Tailscale",
    group: "networking",
    enables: "Private access",
    blurb: "Reach your apps from any of your devices over your tailnet, without exposing them to the internet.",
    iconSlug: "tailscale",
    baseUrl: "none",
    baseUrlPlaceholder: "",
    tokenLabel: "API access token",
    tokenPlaceholder: "tskey-api-…",
    tokenSteps: "Click Generate access token, add Home as the description, then Generate and copy it.",
    dependents: "Apps shared over Tailscale stop being reachable on your tailnet until you connect again.",
  },
};

export const PROVIDER_GROUPS: { id: ProviderGroup; title: string; description: string; kinds: IntegrationKind[] }[] = [
  {
    id: "code",
    title: "Code",
    description: "Git providers Home can deploy from.",
    kinds: ["github", "gitea", "gitlab", "gitbucket"],
  },
  {
    id: "networking",
    title: "Networking",
    description: "Reach your apps on a domain or over your private network.",
    kinds: ["cloudflare", "tailscale"],
  },
];

// ---------------------------------------------------------------------------
// Catalog (built on the server from the backend constants)
// ---------------------------------------------------------------------------

export interface ProviderPermission {
  /** Exact name as the provider shows it (scope id or Cloudflare permission path). */
  name: string;
  /** Short explanation shown next to it. */
  note?: string;
  /** Verification fails without it. */
  required: boolean;
}

export interface ProviderCatalogEntry {
  kind: IntegrationKind;
  /** Token page for the default (cloud) server; "" when a server URL is needed first. */
  tokenPage: string;
  /** Token page with BASE_PLACEHOLDER standing in for the server URL; null when it doesn't depend on it. */
  tokenPageTemplate: string | null;
  permissions: ProviderPermission[];
  /** The token page pre-selects the permissions (GitHub, GitLab). */
  prefilled: boolean;
  /** Offer copy buttons for each permission (Cloudflare). */
  copyable: boolean;
}

export type ProviderCatalog = Record<IntegrationKind, ProviderCatalogEntry>;

/** Same rules as the server's normalizeBaseUrl (src/lib/integrations/verify.ts). */
export function normalizeBaseUrl(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  let s = raw.trim();
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    if (u.username || u.password) return null;
    // Client-only extra: wait for something that looks like a host ("git" alone is still being typed).
    if (!u.host || !/[.:]|^localhost$/i.test(u.host)) return null;
    return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

const CLOUD_HOSTS: Partial<Record<IntegrationKind, RegExp>> = {
  github: /^https:\/\/(www\.)?github\.com$/i,
  gitlab: /^https:\/\/(www\.)?gitlab\.com$/i,
};

/** Token page for a provider and (optional) server URL; null when the URL is still needed. */
export function tokenPageFor(entry: ProviderCatalogEntry | undefined, baseUrl: string | null | undefined): string | null {
  if (!entry) return null;
  const base = normalizeBaseUrl(baseUrl);
  if (!base || CLOUD_HOSTS[entry.kind]?.test(base) || !entry.tokenPageTemplate) {
    return entry.tokenPage || null;
  }
  return entry.tokenPageTemplate.replace(BASE_PLACEHOLDER, base);
}

// ---------------------------------------------------------------------------
// Display helpers
// ---------------------------------------------------------------------------

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);

/** Who/what this connection is, e.g. "alex", "Acme (Cloudflare account)", "demo.ts.net". */
export function accountName(kind: IntegrationKind, account: VerifiedAccount | Record<string, unknown> | null | undefined): string | null {
  if (!account) return null;
  const a = account as Record<string, unknown>;
  if (kind === "cloudflare") return str(a.name) ?? str(a.accountId) ?? null;
  if (kind === "tailscale") {
    const tailnet = str(a.tailnet);
    return tailnet && tailnet !== "-" ? tailnet : str(a.hostname) ?? "your tailnet";
  }
  return str(a.login) ?? str(a.name) ?? str(a.email) ?? null;
}

/** Secondary facts about an account ("2 zones", "Device home, 4 devices"). */
export function accountDetails(kind: IntegrationKind, account: VerifiedAccount | Record<string, unknown> | null | undefined): string[] {
  if (!account) return [];
  const a = account as Record<string, unknown>;
  const out: string[] = [];
  if (kind === "cloudflare") {
    if (typeof a.zones === "number") out.push(`${a.zones} ${a.zones === 1 ? "zone" : "zones"}`);
    const accounts = Array.isArray(a.accounts) ? a.accounts.length : 0;
    if (accounts > 1) out.push(`${accounts} accounts`);
  } else if (kind === "tailscale") {
    const host = str(a.dnsName) ?? str(a.hostname);
    if (host) out.push(`This server is ${host}`);
    if (typeof a.devices === "number") out.push(`${a.devices} ${a.devices === 1 ? "device" : "devices"}`);
  } else {
    const name = str(a.name);
    const login = str(a.login);
    if (name && name !== login) out.push(name);
  }
  return out;
}

export function avatarUrl(account: VerifiedAccount | Record<string, unknown> | null | undefined): string | null {
  const v = (account as Record<string, unknown> | null | undefined)?.avatarUrl;
  return typeof v === "string" && /^https?:\/\//.test(v) ? v : null;
}

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export function timeAgo(iso: string | null | undefined, now: number = Date.now()): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d} ${d === 1 ? "day" : "days"} ago`;
  return new Date(t).toLocaleDateString();
}

/** Toast copy after connecting: "Connected GitHub as alex". */
export function connectedMessage(view: Pick<IntegrationView, "kind" | "account">): string {
  const who = accountName(view.kind, view.account);
  return who ? `Connected ${PROVIDERS[view.kind].label} as ${who}` : `Connected ${PROVIDERS[view.kind].label}`;
}

/** Integrations hub deep link that opens the connect flow, e.g. for other pages. */
export function connectHref(kind: IntegrationKind): string {
  return `/settings/integrations?connect=${kind}`;
}
