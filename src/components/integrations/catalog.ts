/**
 * Server-only: turns the backend integration constants into a serialisable catalog for
 * client components (verify.ts imports node:http, so the browser can't import it).
 * Import this from server components / pages only.
 */
import { INTEGRATION_KINDS, type IntegrationKind } from "@/lib/db/schema";
import { CLOUDFLARE_PERMISSIONS, REQUIRED_SCOPES, TOKEN_PAGES } from "@/lib/integrations/verify";
import {
  BASE_PLACEHOLDER,
  type ProviderCatalog,
  type ProviderCatalogEntry,
  type ProviderPermission,
} from "./providers";

const SCOPE_NOTES: Record<string, string> = {
  repo: "Read your repositories",
  "admin:repo_hook": "Create deploy webhooks",
  "read:user": "Show your account",
  api: "Read repositories and create webhooks",
  read_user: "Show your account",
};

const CLOUDFLARE_NOTES = [
  "Create and run tunnels",
  "Find your account",
  "List your domains",
  "Point hostnames at tunnels",
];

/** Scopes pre-filled in a token page URL (`?scopes=a,b`). */
function scopesFromUrl(url: string): string[] {
  try {
    return new URL(url).searchParams.get("scopes")?.split(",").filter(Boolean) ?? [];
  } catch {
    return [];
  }
}

function permissionsFor(kind: IntegrationKind, tokenPage: string): ProviderPermission[] {
  const required = new Set(REQUIRED_SCOPES[kind] ?? []);
  switch (kind) {
    case "github":
    case "gitlab": {
      const scopes = scopesFromUrl(tokenPage);
      const list = scopes.length > 0 ? scopes : [...required];
      return list.map((name) => ({ name, note: SCOPE_NOTES[name], required: required.has(name) || required.size === 0 }));
    }
    case "gitea":
      // Gitea/Forgejo group permissions by area; these match the verify hint.
      return [
        { name: "repository: Read and write", note: "Read code and add deploy webhooks", required: true },
        { name: "user: Read", note: "Show your account", required: true },
        { name: "issue: Read and write", note: "Needed for webhooks on older Gitea versions", required: false },
      ];
    case "gitbucket":
      return [{ name: "Personal access token", note: "GitBucket tokens always have full access", required: true }];
    case "cloudflare":
      return CLOUDFLARE_PERMISSIONS.map((name, i) => ({ name, note: CLOUDFLARE_NOTES[i], required: true }));
    case "tailscale":
      return [
        { name: "API access token", note: "Lists the devices on your tailnet", required: true },
        { name: "devices:core:read", note: "Only if you use an OAuth client instead", required: false },
      ];
  }
}

export function getProviderCatalog(): ProviderCatalog {
  const out = {} as ProviderCatalog;
  for (const kind of INTEGRATION_KINDS) {
    const tokenPage = TOKEN_PAGES[kind]();
    const templated = TOKEN_PAGES[kind](BASE_PLACEHOLDER);
    const entry: ProviderCatalogEntry = {
      kind,
      tokenPage,
      tokenPageTemplate: templated.includes(BASE_PLACEHOLDER) ? templated : null,
      permissions: permissionsFor(kind, tokenPage || templated),
      prefilled: kind === "github" || kind === "gitlab",
      copyable: kind === "cloudflare",
    };
    out[kind] = entry;
  }
  return out;
}
