#!/usr/bin/env node
// Vendors app logos from homarr-labs/dashboard-icons (Apache-2.0) into public/app-icons/<slug>.svg
// and writes src/lib/app-icons.generated.ts with the list of available slugs.
//
//   node scripts/fetch-app-icons.mjs
//
// Each entry is our slug plus upstream candidates tried in order (first 200 + real SVG wins).
// Logos are trademarks of their respective owners; see public/app-icons/NOTICE.md.
import { mkdir, writeFile, readdir, unlink } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = path.join(ROOT, "public", "app-icons");
const GENERATED = path.join(ROOT, "src", "lib", "app-icons.generated.ts");
const BASE = "https://raw.githubusercontent.com/homarr-labs/dashboard-icons/main/svg";

/**
 * [our slug, ...upstream slug candidates]; when no candidates are given the slug itself is used.
 * Logos that are black by default list their light (dark-background) variant first — the UI is black.
 */
export const APPS = [
  // Demo mock images
  ["jellyfin"],
  ["sonarr"],
  ["radarr"],
  ["prowlarr"],
  ["immich"],
  ["postgres", "postgres", "postgresql"],
  ["redis"],
  ["home-assistant", "home-assistant", "home-assistant-alt"],
  ["mosquitto", "mosquitto", "eclipse-mosquitto"],
  ["grafana"],
  ["prometheus"],
  ["node-exporter", "node-exporter", "prometheus-node-exporter"],
  ["nextcloud"],
  ["mariadb"],
  ["uptime-kuma"],
  ["portainer", "portainer-dark", "portainer"],
  ["traefik"],
  ["docker", "docker-light", "docker"],
  // Common homelab apps
  ["plex"],
  ["pihole", "pi-hole", "pihole"],
  ["adguard-home", "adguard-home", "adguard"],
  ["vaultwarden", "vaultwarden-light", "vaultwarden"],
  ["syncthing"],
  ["gitea"],
  ["forgejo"],
  ["qbittorrent"],
  ["transmission"],
  ["overseerr"],
  ["jellyseerr"],
  ["bazarr"],
  ["lidarr"],
  ["readarr"],
  ["tautulli"],
  ["paperless-ngx", "paperless-ngx", "paperless"],
  // homepage (gethomepage) has no SVG upstream (PNG only) — monogram fallback.
  ["n8n"],
  ["ollama", "ollama-dark", "ollama"],
  ["open-webui", "open-webui", "openwebui"],
  ["minecraft"],
  ["cloudflare"],
  ["tailscale", "tailscale-light", "tailscale"],
  ["mysql"],
  ["mongodb"],
  ["frigate", "frigate-light", "frigate"],
  ["zigbee2mqtt"],
  ["node-red", "node-red", "nodered"],
  ["code-server", "visual-studio-code", "vscode"],
  ["filebrowser", "filebrowser", "file-browser"],
  ["photoprism"],
  ["audiobookshelf"],
  ["navidrome"],
  ["calibre-web", "calibre-web", "calibre"],
  ["nginx"],
  ["nginx-proxy-manager"],
  ["caddy"],
  ["authentik"],
  ["dozzle"],
  ["watchtower"],
  ["duplicati"],
  // More popular self-hosted apps
  ["jackett", "jackett-light", "jackett"],
  ["sabnzbd"],
  ["wireguard"],
  ["homarr"],
  ["heimdall", "heimdall-light", "heimdall"],
  ["glances"],
  ["netdata"],
  ["influxdb"],
  ["unifi"],
  ["kavita"],
  ["komga"],
  ["emby"],
  ["minio", "minio-light", "minio"],
  ["mealie"],
  ["actual-budget"],
  ["stirling-pdf"],
  ["gotify"],
  ["ntfy"],
  ["bookstack"],
  ["wikijs"],
  ["searxng"],
  ["esphome"],
  ["flaresolverr"],
  ["unbound"],
  ["tdarr"],
  ["adminer"],
  ["pgadmin"],
  ["phpmyadmin"],
  ["rabbitmq"],
  ["elasticsearch"],
  ["loki"],
  ["keycloak"],
  ["authelia"],
  ["gitlab"],
  ["jenkins"],
  ["crowdsec"],
  ["rustdesk"],
  ["guacamole", "guacamole-light", "guacamole"],
  ["umami", "umami-light", "umami"],
  ["firefly-iii"],
  ["linkding"],
  ["changedetection"],
  ["it-tools"],
  ["vikunja"],
  ["apache"],
  ["haproxy"],
  ["pterodactyl"],
];

async function fetchSvg(slug) {
  const res = await fetch(`${BASE}/${slug}.svg`);
  if (!res.ok) return { ok: false, reason: `HTTP ${res.status}` };
  const text = await res.text();
  if (!/<svg[\s>]/i.test(text.slice(0, 2000))) return { ok: false, reason: "not an SVG" };
  if (/<script[\s>]/i.test(text) || /\son[a-z]+\s*=/i.test(text)) return { ok: false, reason: "contains script" };
  return { ok: true, text };
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  const ok = [];
  const failed = [];
  for (const [slug, ...cands] of APPS) {
    const candidates = cands.length ? cands : [slug];
    let done = false;
    const reasons = [];
    for (const c of candidates) {
      const r = await fetchSvg(c);
      if (r.ok) {
        await writeFile(path.join(OUT_DIR, `${slug}.svg`), r.text);
        ok.push({ slug, source: c });
        done = true;
        break;
      }
      reasons.push(`${c}: ${r.reason}`);
    }
    if (!done) failed.push({ slug, reasons });
    console.log(done ? `ok    ${slug}${ok.at(-1).source !== slug ? ` (from ${ok.at(-1).source})` : ""}` : `FAIL  ${slug} — ${reasons.join("; ")}`);
  }

  // Drop stale icons that are no longer in the list.
  const keep = new Set(ok.map((o) => `${o.slug}.svg`));
  for (const f of await readdir(OUT_DIR)) {
    if (f.endsWith(".svg") && !keep.has(f)) await unlink(path.join(OUT_DIR, f));
  }

  const slugs = ok.map((o) => o.slug).sort();
  await writeFile(
    GENERATED,
    `// Generated by scripts/fetch-app-icons.mjs — do not edit.\n` +
      `// Vendored logos in public/app-icons/<slug>.svg (homarr-labs/dashboard-icons, Apache-2.0).\n` +
      `export const APP_ICON_SLUGS = [\n${slugs.map((s) => `  ${JSON.stringify(s)},`).join("\n")}\n] as const;\n\n` +
      `export type AppIconSlug = (typeof APP_ICON_SLUGS)[number];\n`,
  );
  console.log(`\n${ok.length} icons saved, ${failed.length} failed.`);
  if (failed.length) process.exitCode = 1;
}

await main();
