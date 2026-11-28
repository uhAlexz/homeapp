import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  DOKPLOY_META_URL,
  getTemplate,
  listTemplates,
  mergeCatalog,
  snapshotTemplateIds,
  type DokployMetaEntry,
} from "@/lib/templates/catalog";
import { evaluateHelper, resolveTemplate } from "@/lib/templates/variables";

const fixedRandom = {
  bytes: (n: number) => Buffer.alloc(n, 7),
  int: () => 31337,
  uuid: () => "00000000-0000-4000-8000-000000000000",
};
const ctx = { random: fixedRandom, now: () => new Date("2026-01-02T03:04:05Z"), domain: "app.example.com" };

describe("template variables", () => {
  it("evaluates every Dokploy helper", () => {
    expect(evaluateHelper("domain", ctx)?.value).toBe("app.example.com");
    expect(evaluateHelper("domain", { templateId: "n8n" })?.value).toBe("n8n.localhost");
    expect(evaluateHelper("password", ctx)?.value).toHaveLength(16);
    expect(evaluateHelper("password:32", ctx)).toMatchObject({ generated: true, value: expect.stringMatching(/^[A-Za-z0-9]{32}$/) });
    expect(evaluateHelper("base64:12", ctx)?.value).toBe(Buffer.alloc(12, 7).toString("base64"));
    expect(evaluateHelper("hash:10", ctx)?.value).toBe("0707070707");
    expect(evaluateHelper("uuid", ctx)?.value).toBe("00000000-0000-4000-8000-000000000000");
    expect(evaluateHelper("randomPort", ctx)?.value).toBe("31337");
    expect(evaluateHelper("email", ctx)?.value).toBe("admin@example.com");
    expect(evaluateHelper("username", { username: "alex" })?.value).toBe("alex");
    expect(evaluateHelper("timestamp", ctx)?.value).toBe(String(Date.parse("2026-01-02T03:04:05Z")));
    expect(evaluateHelper("jwt:24", ctx)?.value).toHaveLength(24);
    const jwt = evaluateHelper('jwt:secret:{"role":"anon"}', ctx, { secret: "s3cr3t" })!.value;
    const [, body] = jwt.split(".");
    expect(JSON.parse(Buffer.from(body, "base64url").toString())).toMatchObject({ role: "anon", iat: 1767323045 });
    expect(evaluateHelper("unknown_thing", ctx)).toBeNull();
  });

  it("resolves variables, env, domains, mounts and services into a setup schema", () => {
    const setup = resolveTemplate(
      {
        id: "demo",
        compose: `services:
  app:
    image: ghcr.io/acme/app:\${APP_TAG}
    ports: ["\${APP_PORT}:3000"]
    volumes:
      - data:/data
      - ../files/config/app.toml:/etc/app.toml:ro
volumes:
  data:
`,
        templateToml: `[variables]
main_domain = "\${domain}"
db_password = "\${password:24}"
derived = "postgres://app:\${db_password}@db/app"

[config]
env = [
  "APP_TAG=1.2.3",
  "APP_PORT=\${randomPort}",
  "DATABASE_URL=\${derived}",
  "DB_PASSWORD=\${db_password}",
  "PUBLIC_URL=https://\${main_domain}",
  "KEEP=\${NOT_A_VAR}",
]

[[config.domains]]
serviceName = "app"
port = 3_000
host = "\${main_domain}"

[[config.mounts]]
filePath = "/config/app.toml"
content = "domain = \\"\${main_domain}\\"\\nshell = \\"$HOME\\""
`,
      },
      ctx,
    );
    const env = Object.fromEntries(setup.env.map((e) => [e.key, e]));
    expect(env.APP_TAG).toEqual({ key: "APP_TAG", value: "1.2.3", generated: false, secret: false });
    expect(env.APP_PORT).toMatchObject({ value: "31337", generated: true });
    expect(env.DB_PASSWORD).toMatchObject({ generated: true, secret: true, value: expect.stringMatching(/^[A-Za-z0-9]{24}$/) });
    expect(env.DATABASE_URL.value).toBe(`postgres://app:${env.DB_PASSWORD.value}@db/app`);
    expect(env.DATABASE_URL.generated).toBe(true);
    expect(env.PUBLIC_URL.value).toBe("https://app.example.com");
    expect(env.KEEP.value).toBe("${NOT_A_VAR}");
    expect(setup.domains).toEqual([{ service: "app", port: 3000, host: "app.example.com" }]);
    expect(setup.mounts).toEqual([{ filePath: "files/config/app.toml", content: 'domain = "app.example.com"\nshell = "$HOME"' }]);
    expect(setup.compose).toContain("./files/config/app.toml:/etc/app.toml:ro");
    expect(setup.services).toEqual([
      {
        name: "app",
        image: "ghcr.io/acme/app:1.2.3",
        ports: [{ target: 3000, published: 31337, protocol: "tcp" }],
        volumes: [
          { type: "volume", source: "data", target: "/data", readOnly: false },
          { type: "bind", source: "./files/config/app.toml", target: "/etc/app.toml", readOnly: true },
        ],
      },
    ]);
    expect(setup.warnings).toEqual([]);
  });

  it("supports table-style env and reports bad domains", () => {
    const setup = resolveTemplate(
      { id: "x", compose: "services:\n  web:\n    image: nginx\n", templateToml: '[config.env]\nSECRET_KEY = "${base64:8}"\n[[config.domains]]\nserviceName = "nope"\nport = 80\n' },
      ctx,
    );
    expect(setup.env).toEqual([{ key: "SECRET_KEY", value: Buffer.alloc(8, 7).toString("base64"), generated: true, secret: true }]);
    expect(setup.warnings[0]).toMatch(/"nope"/);
    expect(() => resolveTemplate({ id: "x", compose: "", templateToml: "[[[" }, ctx)).toThrow(/template.toml is invalid/);
  });

  it("resolves every bundled snapshot template", async () => {
    const ids = snapshotTemplateIds();
    expect(ids).toHaveLength(12);
    for (const id of ids) {
      const t = await getTemplate(id, { resolve: ctx }, { offline: true });
      expect(t.setup.services.length, id).toBeGreaterThan(0);
      expect(t.setup.warnings.filter((w) => w.includes("could not be parsed")), id).toEqual([]);
    }
    const immich = await getTemplate("immich", { resolve: ctx }, { offline: true });
    expect(immich.setup.domains[0]).toEqual({ service: "immich-server", port: 2283, host: "app.example.com" });
    expect(immich.setup.env.find((e) => e.key === "DB_PASSWORD")).toMatchObject({ generated: true, secret: true });
    const plausible = await getTemplate("plausible", {}, { offline: true });
    expect(plausible.setup.mounts.map((m) => m.filePath)).toEqual(["files/clickhouse/clickhouse-config.xml", "files/clickhouse/clickhouse-user-config.xml"]);
  });
});

describe("template catalog", () => {
  const meta: DokployMetaEntry[] = [
    { id: "gitea-sqlite", name: "Gitea (SQLite)", version: "1.22", description: "Git hosting. Self-host it on your own server with Dokploy, which deploys it fast.", logo: "gitea.svg", links: { github: "https://github.com/go-gitea/gitea" }, tags: ["git"] },
    { id: "adguardhome", name: "AdGuard Home", description: "Ad blocker.", tags: ["dns"] },
    { id: "obscure", name: "Obscure", description: "No match." },
    { id: "../evil", name: "Evil" },
  ];
  const software = [
    ["79", "Gitea", "gitea", "gitea.com", "github.com/go-gitea/gitea", "Forge software development package", "GitHub", "", "", "", "", "", "", "57956", "", "2026-09-11", "G", [40], []],
    ["336", "AdGuard Home", "adguard-home", "adguard.com", "github.com/AdguardTeam/AdGuardHome", "Network-wide ad blocking", "GitHub", "", "", "", "", "", "", "36842", "", "2026-09-11", "G", [63], []],
  ];
  const tags = [[40, "Development"], [63, "Ad Block"]];

  it("merges Dokploy meta with selfh.st by repo, id and name", () => {
    const out = mergeCatalog(meta, software, tags);
    expect(out.map((t) => t.id)).toEqual(["gitea-sqlite", "adguardhome", "obscure"]); // stars desc, invalid id dropped
    expect(out[0]).toMatchObject({
      description: "Git hosting.",
      tagline: "Forge software development package",
      stars: 57956,
      selfhstSlug: "gitea",
      iconUrl: "https://cdn.jsdelivr.net/gh/selfhst/icons/svg/gitea.svg",
      logoUrl: "https://raw.githubusercontent.com/Dokploy/templates/main/blueprints/gitea-sqlite/gitea.svg",
      tags: ["git", "Development"],
      links: { github: "https://github.com/go-gitea/gitea", website: "https://gitea.com" },
    });
    expect(out[1]).toMatchObject({ selfhstSlug: "adguard-home", tags: ["dns", "Ad Block"] });
    expect(out[2]).toMatchObject({ selfhstSlug: null, stars: null, iconUrl: null });
  });

  it("uses only the snapshot offline and never calls the network", async () => {
    const f = vi.fn();
    const res = await listTemplates({}, { offline: true, fetch: f as unknown as typeof fetch });
    expect(f).not.toHaveBeenCalled();
    expect(res.source).toBe("snapshot");
    expect(res.templates).toHaveLength(12);
    const q = await listTemplates({ query: "photo" }, { offline: true });
    expect(q.templates.map((t) => t.id)).toContain("immich");
    // Without explicit deps, tests (VITEST) default to offline.
    expect((await listTemplates()).source).toBe("snapshot");
    await expect(getTemplate("not-a-template", {}, { offline: true })).rejects.toMatchObject({ status: 404 });
    await expect(getTemplate("../etc", {}, { offline: true })).rejects.toMatchObject({ status: 400 });
  });

  it("fetches live data once and serves the 24h cache afterwards, falling back on failure", async () => {
    const cacheDir = mkdtempSync(path.join(tmpdir(), "home-tpl-"));
    let now = 1_000_000;
    const f = vi.fn(async (url: string) => {
      const body = url === DOKPLOY_META_URL ? meta : url.includes("software") ? software : url.includes("tags") ? tags : url.endsWith(".toml") ? "[variables]\n" : "services:\n  gitea:\n    image: gitea/gitea\n";
      return new Response(typeof body === "string" ? body : JSON.stringify(body), { status: 200 });
    });
    const deps = { fetch: f as unknown as typeof fetch, cacheDir, now: () => now };
    const live = await listTemplates({}, deps);
    expect(live.source).toBe("live");
    expect(live.templates.map((t) => t.id)).toEqual(["gitea-sqlite", "adguardhome", "obscure"]);
    expect(f).toHaveBeenCalledTimes(3);

    const cached = await listTemplates({}, deps);
    expect(cached.source).toBe("cache");
    expect(f).toHaveBeenCalledTimes(3);

    const detail = await getTemplate("gitea-sqlite", {}, deps);
    expect(detail.setup.services.map((s) => s.name)).toEqual(["gitea"]);

    // Expired + network down → stale cache.
    now += 25 * 60 * 60 * 1000;
    const down = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    const stale = await listTemplates({}, { ...deps, fetch: down as unknown as typeof fetch });
    expect(stale.source).toBe("cache");
    // No cache + network down → snapshot.
    const empty = await listTemplates({}, { fetch: down as unknown as typeof fetch, cacheDir: mkdtempSync(path.join(tmpdir(), "home-tpl2-")) });
    expect(empty.source).toBe("snapshot");
  });
});
