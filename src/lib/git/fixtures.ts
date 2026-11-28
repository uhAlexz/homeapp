/**
 * Demo git repositories used by DemoGitProvider (token "demo_*" or
 * HOME_DEMO_MODE). Files materialise into the stack's src/ checkout; every
 * branch head has a deterministic fake sha so deploys show a commit.
 */

export interface DemoBranchFixture {
  name: string;
  sha: string;
  message: string;
  author: string;
  date: string;
}

export interface DemoRepoFixture {
  fullName: string;
  description: string;
  private: boolean;
  defaultBranch: string;
  updatedAt: string;
  webUrl: string;
  cloneUrl: string;
  branches: DemoBranchFixture[];
  /** path (repo root relative, posix) → file content. */
  files: Record<string, string>;
}

const sha = (seed: string) => {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h.toString(16).padStart(8, "0").repeat(5).slice(0, 40);
};

const repo = (
  fullName: string,
  description: string,
  files: Record<string, string>,
  branches: Partial<DemoBranchFixture>[] = [{ name: "main" }, { name: "dev" }],
): DemoRepoFixture => ({
  fullName,
  description,
  private: false,
  defaultBranch: "main",
  updatedAt: "2025-01-12T10:00:00Z",
  webUrl: `https://git.demo/${fullName}`,
  cloneUrl: `https://git.demo/${fullName}.git`,
  branches: branches.map((b, i) => ({
    name: b.name ?? "main",
    sha: b.sha ?? sha(`${fullName}@${b.name ?? "main"}`),
    message: b.message ?? (i === 0 ? "Update compose stack" : "Work in progress"),
    author: b.author ?? "Demo User",
    date: b.date ?? (i === 0 ? "2025-01-12T10:00:00Z" : "2025-01-10T09:00:00Z"),
  })),
  files,
});

export const DEMO_REPOS: DemoRepoFixture[] = [
  repo("demo/homelab-stack", "Whoami + nginx demo stack", {
    "compose.yaml": `services:
  whoami:
    image: traefik/whoami:latest
    restart: unless-stopped
  web:
    image: nginx:1.27-alpine
    restart: unless-stopped
    ports:
      - "8086:80"
`,
    "README.md": "# Homelab stack\n\nDemo deploy from Git.\n",
    "stacks/extra.yaml": "services:\n  extra:\n    image: nginx:alpine\n",
  }),
  repo("demo/media-server", "Jellyfin media server", {
    "docker-compose.yml": `services:
  jellyfin:
    image: jellyfin/jellyfin:10.9.11
    restart: unless-stopped
    environment:
      TZ: \${TZ:-Europe/Berlin}
    volumes:
      - jellyfin_config:/config
volumes:
  jellyfin_config:
`,
    "README.md": "# Media server\n",
  }),
  repo("demo/blog", "Ghost blog + MariaDB", {
    "compose.yaml": `services:
  ghost:
    image: ghost:5-alpine
    restart: unless-stopped
    environment:
      database__client: mysql
      database__connection__host: db
      database__connection__user: ghost
      database__connection__password: \${DB_PASSWORD}
      database__connection__database: ghost
    volumes:
      - ghost_content:/var/lib/ghost/content
  db:
    image: mariadb:10.11
    restart: unless-stopped
    environment:
      MYSQL_DATABASE: ghost
      MYSQL_USER: ghost
      MYSQL_PASSWORD: \${DB_PASSWORD}
      MYSQL_ROOT_PASSWORD: \${DB_ROOT_PASSWORD}
    volumes:
      - blog_db:/var/lib/mysql
volumes:
  ghost_content:
  blog_db:
`,
    "README.md": "# Blog\n",
  }),
  repo("demo/notes", "Plain docs repo (no compose file)", {
    "README.md": "# Notes\n\nNothing deployable here.\n",
    "docs/SETUP.md": "# Setup\n",
  }),
];

export function findDemoRepo(fullName: string): DemoRepoFixture | undefined {
  return DEMO_REPOS.find((r) => r.fullName === fullName);
}

export function demoBranch(r: DemoRepoFixture, branch: string): DemoBranchFixture | undefined {
  return r.branches.find((b) => b.name === branch);
}
