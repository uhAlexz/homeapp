import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  APP_ICON_SLUGS,
  appIconUrl,
  imageRepositoryPath,
  resolveGroupIcon,
  resolveImageIcon,
} from "@/lib/app-icons";
import { createMockDocker } from "@/lib/docker/mock";

describe("resolveImageIcon", () => {
  const cases: [string, string | null][] = [
    ["ghcr.io/immich-app/immich-machine-learning:release", "immich"],
    ["ghcr.io/immich-app/immich-server:release", "immich"],
    ["lscr.io/linuxserver/sonarr:latest", "sonarr"],
    ["lscr.io/linuxserver/radarr:latest", "radarr"],
    ["lscr.io/linuxserver/prowlarr:latest", "prowlarr"],
    ["homeassistant/home-assistant:stable", "home-assistant"],
    ["ghcr.io/home-assistant/home-assistant:stable", "home-assistant"],
    ["eclipse-mosquitto", "mosquitto"],
    ["eclipse-mosquitto:2", "mosquitto"],
    ["prom/prometheus", "prometheus"],
    ["prom/prometheus:v2.54.1", "prometheus"],
    ["prom/node-exporter:v1.8.2", "node-exporter"],
    ["louislam/uptime-kuma:1", "uptime-kuma"],
    ["portainer/portainer-ce:2.21.0", "portainer"],
    ["postgres", "postgres"],
    ["postgres:16-alpine", "postgres"],
    ["pgvector/pgvector:pg16", "postgres"],
    ["tensorchord/pgvecto-rs:pg14-v0.2.0", "postgres"],
    ["mariadb:10.11", "mariadb"],
    ["redis:6.2-alpine", "redis"],
    ["nextcloud:28-apache", "nextcloud"],
    ["grafana/grafana:11.2.0", "grafana"],
    ["jellyfin/jellyfin:10.9.11", "jellyfin"],
    ["traefik/whoami:latest", "traefik"],
    ["traefik:v3", "traefik"],
    ["hello-world", "docker"],
    ["hello-world:latest", "docker"],
    ["docker.io/library/nginx:1.27", "nginx"],
    ["nginx@sha256:0123456789abcdef", "nginx"],
    ["localhost:5000/team/vaultwarden:1", "vaultwarden"],
    ["vaultwarden/server:latest", "vaultwarden"],
    ["pihole/pihole:latest", "pihole"],
    ["itzg/minecraft-server", "minecraft"],
    ["cloudflare/cloudflared:latest", "cloudflare"],
    ["mongo:7", "mongodb"],
    ["acme/totally-unknown:1.0", null],
    ["", null],
  ];
  for (const [image, slug] of cases) {
    it(`${image || "(empty)"} → ${slug}`, () => {
      expect(resolveImageIcon(image)).toBe(slug);
    });
  }

  it("strips registry, tag and digest", () => {
    expect(imageRepositoryPath("ghcr.io/immich-app/immich-server:release")).toEqual([
      "immich-app",
      "immich-server",
    ]);
    expect(imageRepositoryPath("registry:5000/a/b:tag@sha256:x")).toEqual(["a", "b"]);
    expect(imageRepositoryPath("library/redis:7")).toEqual(["redis"]);
  });

  it("resolves every demo mock image", async () => {
    const docker = createMockDocker();
    const containers = await docker.listContainers();
    for (const c of containers) {
      expect(resolveImageIcon(c.image), c.image).not.toBeNull();
    }
  });
});

describe("app icon assets", () => {
  it("has an SVG file for every generated slug", () => {
    expect(APP_ICON_SLUGS.length).toBeGreaterThanOrEqual(50);
    for (const slug of APP_ICON_SLUGS) {
      expect(existsSync(path.join("public", "app-icons", `${slug}.svg`)), slug).toBe(true);
    }
  });

  it("builds public URLs", () => {
    expect(appIconUrl("sonarr")).toBe("/app-icons/sonarr.svg");
  });
});

describe("resolveGroupIcon", () => {
  const media = [
    { name: "jellyfin", image: "jellyfin/jellyfin:10.9.11" },
    { name: "sonarr", image: "lscr.io/linuxserver/sonarr:latest" },
  ];

  it("prefers an explicit app:<slug> icon", () => {
    expect(resolveGroupIcon({ name: "Media", icon: "app:plex", containers: media })).toEqual({
      kind: "image",
      src: "/app-icons/plex.svg",
      slug: "plex",
    });
  });

  it("ignores unknown app slugs and falls through", () => {
    const r = resolveGroupIcon({ name: "Media", icon: "app:nope", containers: media });
    expect(r).toMatchObject({ kind: "image", slug: "jellyfin" });
  });

  it("matches the group name to a slug", () => {
    expect(resolveGroupIcon({ name: "Home Assistant", icon: null, containers: [] })).toMatchObject({
      kind: "image",
      slug: "home-assistant",
    });
    expect(resolveGroupIcon({ name: "immich", icon: "box", containers: [] })).toMatchObject({
      slug: "immich",
    });
  });

  it("uses the container named like the project before others", () => {
    const r = resolveGroupIcon({
      name: "monitoring",
      icon: null,
      containers: [
        { name: "grafana", image: "grafana/grafana:11" },
        { name: "monitoring", image: "prom/prometheus:v2" },
      ],
    });
    expect(r).toMatchObject({ kind: "image", slug: "prometheus" });
  });

  it("falls back to the first container whose image resolves", () => {
    const r = resolveGroupIcon({
      name: "Media",
      icon: null,
      containers: [{ name: "x", image: "acme/custom:1" }, ...media],
    });
    expect(r).toMatchObject({ kind: "image", slug: "jellyfin" });
  });

  it("then a container name, then a preset icon, then a monogram", () => {
    expect(
      resolveGroupIcon({ name: "Stuff", icon: null, containers: [{ name: "grafana", image: "acme/x" }] }),
    ).toMatchObject({ kind: "image", slug: "grafana" });
    expect(
      resolveGroupIcon({ name: "Stuff", icon: "flame", containers: [{ name: "a", image: "acme/x" }] }),
    ).toEqual({ kind: "preset", icon: "flame" });
    expect(resolveGroupIcon({ name: "stuff", icon: null, containers: [] })).toEqual({
      kind: "monogram",
      letter: "S",
    });
    expect(resolveGroupIcon({ name: "  ", icon: null, containers: [] })).toEqual({
      kind: "monogram",
      letter: "?",
    });
  });

  it("gives the catch-all Ungrouped bucket a neutral glyph instead of a container logo", () => {
    expect(
      resolveGroupIcon({
        name: "Ungrouped",
        kind: "ungrouped",
        icon: null,
        containers: [{ name: "old-nextcloud", image: "nextcloud:28" }, ...media],
      }),
    ).toEqual({ kind: "glyph", glyph: "apps" });
    // Other kinds still resolve normally.
    expect(
      resolveGroupIcon({ name: "Stuff", kind: "auto", icon: null, containers: media }),
    ).toMatchObject({ kind: "image" });
  });
});
