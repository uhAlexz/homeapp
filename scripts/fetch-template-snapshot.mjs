#!/usr/bin/env node
// Refreshes the bundled template snapshot used offline, in demo mode and in tests.
//
//   node scripts/fetch-template-snapshot.mjs            # fetch from the network
//   node scripts/fetch-template-snapshot.mjs --offline  # rebuild snapshot.json from committed blueprint files
//
// Sources: Dokploy templates (MIT) https://github.com/Dokploy/templates and the selfh.st
// directory (https://selfh.st) for descriptions, stars, tags and icons.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SNAP = path.join(ROOT, "src", "lib", "templates", "snapshot");
const OFFLINE = process.argv.includes("--offline");

export const SNAPSHOT_IDS = [
  "jellyfin",
  "immich",
  "vaultwarden",
  "uptime-kuma",
  "nextcloud-aio",
  "gitea-sqlite",
  "n8n",
  "adguardhome",
  "homepage",
  "grafana",
  "plausible",
  "paperless-ngx",
];

const META_URL = "https://templates.dokploy.com/meta.json";
const BLUEPRINT = (id, file) => `https://raw.githubusercontent.com/Dokploy/templates/main/blueprints/${id}/${file}`;
const SELFHST_SOFTWARE = "https://cdn.jsdelivr.net/gh/selfhst/cdn@main/directory/software.json";
const SELFHST_TAGS = "https://cdn.jsdelivr.net/gh/selfhst/cdn@main/directory/tags.json";

async function get(url, kind = "text") {
  const res = await fetch(url, { headers: { "user-agent": "home-template-snapshot" } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return kind === "json" ? res.json() : res.text();
}

const normRepo = (u) =>
  String(u ?? "")
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\.git$/, "")
    .replace(/\/+$/, "");
const slugify = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

async function main() {
  let meta;
  let software;
  let tags;
  const blueprints = {};
  if (OFFLINE) {
    const prev = JSON.parse(await readFile(path.join(SNAP, "snapshot.json"), "utf8"));
    meta = prev.meta;
    software = prev.selfhst.software;
    tags = prev.selfhst.tags;
  } else {
    const all = await get(META_URL, "json");
    meta = SNAPSHOT_IDS.map((id) => {
      const m = all.find((x) => x.id === id);
      if (!m) throw new Error(`template ${id} not in Dokploy index`);
      return m;
    });
    software = await get(SELFHST_SOFTWARE, "json");
    tags = await get(SELFHST_TAGS, "json");
  }

  for (const id of SNAPSHOT_IDS) {
    const dir = path.join(SNAP, "blueprints", id);
    await mkdir(dir, { recursive: true });
    for (const file of ["docker-compose.yml", "template.toml"]) {
      const p = path.join(dir, file);
      if (!OFFLINE) await writeFile(p, await get(BLUEPRINT(id, file)), "utf8");
    }
    blueprints[id] = {
      compose: await readFile(path.join(dir, "docker-compose.yml"), "utf8"),
      template: await readFile(path.join(dir, "template.toml"), "utf8"),
    };
  }

  // Keep only the selfh.st rows/tags our snapshot templates match.
  const bySlug = new Map(software.map((r) => [r[2], r]));
  const byRepo = new Map(software.map((r) => [normRepo(r[4]), r]));
  const rows = [];
  for (const m of meta) {
    const hit =
      byRepo.get(normRepo(m.links?.github)) ??
      bySlug.get(m.id) ??
      bySlug.get(m.id.replace(/-(sqlite|postgres|mysql|aio|ce)$/, "")) ??
      bySlug.get(slugify(m.name));
    if (hit && !rows.includes(hit)) rows.push(hit);
  }
  const tagIds = new Set(rows.flatMap((r) => (Array.isArray(r[17]) ? r[17] : [])));
  const usedTags = tags.filter((t) => tagIds.has(t[0]));

  const snapshot = {
    fetchedAt: OFFLINE ? JSON.parse(await readFile(path.join(SNAP, "snapshot.json"), "utf8")).fetchedAt : new Date().toISOString(),
    meta,
    blueprints,
    selfhst: { software: rows, tags: usedTags },
  };
  await writeFile(path.join(SNAP, "snapshot.json"), JSON.stringify(snapshot, null, 1) + "\n", "utf8");
  console.log(`snapshot: ${meta.length} templates, ${rows.length} selfh.st matches, ${usedTags.length} tags`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
