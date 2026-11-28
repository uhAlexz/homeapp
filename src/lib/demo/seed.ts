import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { dataDir, getDb, type Db } from "@/lib/db/client";
import { projectContainers, projects, stacks } from "@/lib/db/schema";
import { isDemoMode } from "@/lib/docker";

/**
 * Demo seed: writes compose files under ${HOME_DATA_DIR}/demo/<project>/ and
 * registers the demo projects once per data dir. Only runs in demo mode.
 */

const SEED_FLAG = ".seeded";

interface DemoStack {
  project: string;
  name: string;
  slug: string;
  icon: string;
  compose: string;
  env: string;
}

const STACKS: DemoStack[] = [
  {
    project: "media",
    name: "Media",
    slug: "media",
    icon: "flame",
    compose: `name: media
services:
  jellyfin:
    image: jellyfin/jellyfin:10.9.11
    container_name: jellyfin
    restart: unless-stopped
    environment:
      TZ: \${TZ}
      JELLYFIN_PublishedServerUrl: \${JELLYFIN_PublishedServerUrl}
    volumes:
      - jellyfin_config:/config
      - /media:/media:ro
  sonarr:
    image: lscr.io/linuxserver/sonarr:latest
    container_name: sonarr
    restart: unless-stopped
    environment:
      TZ: \${TZ}
      PUID: \${PUID}
      PGID: \${PGID}
    volumes:
      - sonarr_config:/config
  radarr:
    image: lscr.io/linuxserver/radarr:latest
    container_name: radarr
    restart: unless-stopped
    environment:
      TZ: \${TZ}
      PUID: \${PUID}
      PGID: \${PGID}
    volumes:
      - radarr_config:/config
  prowlarr:
    image: lscr.io/linuxserver/prowlarr:latest
    container_name: prowlarr
    restart: unless-stopped
    environment:
      TZ: \${TZ}
      PUID: \${PUID}
      PGID: \${PGID}
    volumes:
      - prowlarr_config:/config
volumes:
  jellyfin_config:
  sonarr_config:
  radarr_config:
  prowlarr_config:
`,
    env: `# Media stack
TZ=Europe/Berlin
PUID=1000
PGID=1000
JELLYFIN_PublishedServerUrl=https://jellyfin.example.com
`,
  },
  {
    project: "immich",
    name: "Immich",
    slug: "immich",
    icon: "cloud",
    compose: `name: immich
services:
  immich-server:
    image: ghcr.io/immich-app/immich-server:release
    container_name: immich-server
    restart: unless-stopped
    environment:
      DB_PASSWORD: \${DB_PASSWORD}
      UPLOAD_LOCATION: /data
    volumes:
      - immich_upload:/data
  immich-machine-learning:
    image: ghcr.io/immich-app/immich-machine-learning:release
    container_name: immich-machine-learning
    restart: unless-stopped
  immich-postgres:
    image: tensorchord/pgvecto-rs:pg14-v0.2.0
    container_name: immich-postgres
    restart: unless-stopped
    environment:
      POSTGRES_PASSWORD: \${DB_PASSWORD}
    volumes:
      - immich_pgdata:/var/lib/postgresql/data
  immich-redis:
    image: redis:6.2-alpine
    container_name: immich-redis
    restart: unless-stopped
volumes:
  immich_upload:
  immich_pgdata:
`,
    env: `# Immich stack
TZ=Europe/Berlin
DB_PASSWORD=changeme
`,
  },
  {
    project: "home-assistant",
    name: "Home Assistant",
    slug: "home-assistant",
    icon: "house",
    compose: `name: home-assistant
services:
  homeassistant:
    image: ghcr.io/home-assistant/home-assistant:stable
    container_name: homeassistant
    restart: unless-stopped
    environment:
      TZ: \${TZ}
    volumes:
      - home-assistant_config:/config
  mosquitto:
    image: eclipse-mosquitto:2
    container_name: mosquitto
    restart: unless-stopped
    volumes:
      - home-assistant_mosquitto_data:/mosquitto/data
volumes:
  home-assistant_config:
  home-assistant_mosquitto_data:
`,
    env: `# Home Assistant stack
TZ=Europe/Berlin
`,
  },
  {
    project: "monitoring",
    name: "Monitoring",
    slug: "monitoring",
    icon: "server",
    compose: `name: monitoring
services:
  grafana:
    image: grafana/grafana:11.2.0
    container_name: grafana
    restart: unless-stopped
    environment:
      TZ: \${TZ}
    volumes:
      - grafana_data:/var/lib/grafana
  prometheus:
    image: prom/prometheus:v2.54.1
    container_name: prometheus
    restart: unless-stopped
    volumes:
      - prometheus_data:/prometheus
  node-exporter:
    image: prom/node-exporter:v1.8.2
    container_name: node-exporter
    restart: unless-stopped
volumes:
  grafana_data:
  prometheus_data:
`,
    env: `# Monitoring stack
TZ=Europe/Berlin
`,
  },
  {
    project: "old-nextcloud",
    name: "Old Nextcloud",
    slug: "old-nextcloud",
    icon: "hard-drive",
    compose: `name: old-nextcloud
services:
  nextcloud:
    image: nextcloud:28-apache
    container_name: nextcloud
    restart: unless-stopped
    environment:
      MYSQL_PASSWORD: \${DB_PASSWORD}
      NEXTCLOUD_ADMIN_PASSWORD: \${NEXTCLOUD_ADMIN_PASSWORD}
    volumes:
      - nextcloud_html:/var/www/html
  nextcloud-db:
    image: mariadb:10.11
    container_name: nextcloud-db
    restart: unless-stopped
    environment:
      MYSQL_ROOT_PASSWORD: \${DB_PASSWORD}
    volumes:
      - nextcloud_db:/var/lib/mysql
volumes:
  nextcloud_html:
  nextcloud_db:
`,
    env: `# Old Nextcloud stack (kept for reference)
TZ=Europe/Berlin
DB_PASSWORD=changeme
NEXTCLOUD_ADMIN_PASSWORD=changeme
`,
  },
];

const REGISTERED_COMPOSE = new Set(["media", "immich"]);
const UTILITIES_CONTAINERS = ["uptime-kuma", "portainer"];

async function writeStackFiles(dir: string, stack: DemoStack): Promise<string> {
  const stackDir = path.join(dir, "demo", stack.project);
  await fs.mkdir(stackDir, { recursive: true });
  const composePath = path.join(stackDir, "compose.yaml");
  await fs.writeFile(composePath, stack.compose, "utf8");
  await fs.writeFile(path.join(stackDir, ".env"), stack.env, "utf8");
  return composePath;
}

async function projectExists(db: Db, column: "slug" | "composeProject", value: string): Promise<boolean> {
  if (column === "composeProject") {
    const rows = await db.select({ id: stacks.id }).from(stacks).where(eq(stacks.composeProject, value)).limit(1);
    return rows.length > 0;
  }
  const rows = await db.select({ id: projects.id }).from(projects).where(eq(projects.slug, value)).limit(1);
  return rows.length > 0;
}

/**
 * Idempotently seed demo compose files + projects. Runs once per data dir,
 * only in demo mode, and never throws (callers may invoke it lazily).
 */
export async function ensureDemoSeed(db: Db = getDb()): Promise<boolean> {
  if (!isDemoMode()) return false;
  const dir = dataDir();
  const demoDir = path.join(dir, "demo");
  const flag = path.join(demoDir, SEED_FLAG);
  try {
    if (await fs.stat(flag).then((s) => s.isFile()).catch(() => false)) return false;

    const composePaths = new Map<string, string>();
    for (const stack of STACKS) {
      composePaths.set(stack.project, await writeStackFiles(dir, stack));
    }

    const now = new Date();
    for (const stack of STACKS) {
      if (!REGISTERED_COMPOSE.has(stack.project)) continue;
      if (await projectExists(db, "composeProject", stack.project)) continue;
      if (await projectExists(db, "slug", stack.slug)) continue;
      const projectId = randomUUID();
      await db.insert(projects).values({
        id: projectId,
        name: stack.name,
        slug: stack.slug,
        kind: "compose",
        composePath: composePaths.get(stack.project)!,
        composeProject: stack.project,
        description: null,
        icon: stack.icon,
        createdAt: now,
        updatedAt: now,
      });
      await db.insert(stacks).values({
        id: randomUUID(),
        projectId,
        name: stack.name,
        slug: stack.slug,
        composeProject: stack.project,
        source: "local",
        composePath: composePaths.get(stack.project)!,
        managed: false,
        templateId: null,
        git: null,
        createdAt: now,
        updatedAt: now,
      });
    }

    // Folder project grouping the loose utility containers.
    if (!(await projectExists(db, "slug", "utilities"))) {
      const folderId = randomUUID();
      await db.insert(projects).values({
        id: folderId,
        name: "Utilities",
        slug: "utilities",
        kind: "folder",
        composePath: null,
        composeProject: null,
        description: null,
        icon: "server",
        createdAt: now,
        updatedAt: now,
      });
      for (const containerName of UTILITIES_CONTAINERS) {
        await db
          .insert(projectContainers)
          .values({ projectId: folderId, containerName })
          .onConflictDoNothing();
      }
    }

    await fs.writeFile(flag, new Date().toISOString(), "utf8");
    return true;
  } catch (err) {
    console.error("demo seed failed", err);
    return false;
  }
}
