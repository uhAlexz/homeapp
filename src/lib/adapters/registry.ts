export type ModuleStatus = "available" | "coming-soon";

export type ModuleIcon = "cloud" | "network" | "git-branch" | "download" | "box" | "plug";

export interface ModuleDefinition {
  slug: string;
  name: string;
  description: string;
  icon: ModuleIcon;
  status: ModuleStatus;
  adapter: string;
}

export const modules: readonly ModuleDefinition[] = [
  {
    slug: "cloudflare",
    name: "Cloudflare",
    description: "Manage DNS records and expose projects through one-click tunnels.",
    icon: "cloud",
    status: "available",
    adapter: "CloudflareAdapter",
  },
  {
    slug: "tailscale",
    name: "Tailscale",
    description: "See your tailnet devices and share projects privately.",
    icon: "network",
    status: "available",
    adapter: "TailscaleAdapter",
  },
  {
    slug: "git",
    name: "Git",
    description: "Deploy from GitHub, Gitea, GitLab or GitBucket repositories.",
    icon: "git-branch",
    status: "available",
    adapter: "GitProviderAdapter",
  },
  {
    slug: "importers",
    name: "Importers",
    description: "Bring over apps and projects from Dokploy or Umbrel.",
    icon: "download",
    status: "available",
    adapter: "ImporterAdapter",
  },
  {
    slug: "minecraft",
    name: "Minecraft",
    description: "Run game servers, manage players and send console commands.",
    icon: "box",
    status: "available",
    adapter: "MinecraftAdapter",
  },
  {
    slug: "mcp",
    name: "MCP tools",
    description: "Let AI assistants operate your homelab through typed tools.",
    icon: "plug",
    status: "available",
    adapter: "McpToolRegistry",
  },
];

export function getModule(slug: string): ModuleDefinition | undefined {
  return modules.find((m) => m.slug === slug);
}
