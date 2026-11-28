import { describe, expect, it } from "vitest";
import {
  diffHunks,
  displayName,
  lineDiff,
  matchesQuery,
  matchesTag,
  nameTaken,
  parseSort,
  popularTags,
  regenerateLike,
  replaceSecretEverywhere,
  sortTemplates,
  suggestFreeName,
  withProject,
  type TemplateSummary,
} from "@/components/templates/shared";
import { vendoredTemplateIcon } from "@/components/templates/logo-source";

const base: TemplateSummary = {
  id: "x",
  name: "X",
  version: null,
  description: "",
  tagline: null,
  tags: [],
  iconUrl: null,
  logoUrl: null,
  links: {},
  stars: null,
  lastActivity: null,
  selfhstSlug: null,
};
const tpl = (over: Partial<TemplateSummary>): TemplateSummary => ({ ...base, ...over });

describe("catalog helpers", () => {
  const list = [
    tpl({ id: "b", name: "Beta", stars: 10, tags: ["Media"], lastActivity: "2024-01-01" }),
    tpl({ id: "a", name: "alpha", stars: 500, tags: ["media", "Photos"], lastActivity: "2025-06-01" }),
    tpl({ id: "c", name: "Gamma", stars: null, tags: ["Photos"], description: "Photo backup" }),
  ];

  it("sorts by stars, name and recent activity", () => {
    expect(sortTemplates(list, "popular").map((t) => t.id)).toEqual(["a", "b", "c"]);
    expect(sortTemplates(list, "name").map((t) => t.id)).toEqual(["a", "b", "c"]);
    expect(sortTemplates(list, "updated").map((t) => t.id)).toEqual(["a", "b", "c"]);
    expect(parseSort("nope")).toBe("popular");
    expect(parseSort("updated")).toBe("updated");
  });

  it("filters by query and tag case-insensitively", () => {
    expect(list.filter((t) => matchesQuery(t, "PHOTO")).map((t) => t.id)).toEqual(["a", "c"]);
    expect(list.filter((t) => matchesTag(t, "MEDIA")).map((t) => t.id)).toEqual(["b", "a"]);
    expect(popularTags(list, 1)).toEqual(["Media"]);
  });

  it("formats names and links", () => {
    expect(displayName({ name: "jellyfin" })).toBe("Jellyfin");
    expect(displayName({ name: "AdGuard Home" })).toBe("AdGuard Home");
    expect(withProject("/templates/x/deploy", "media lab")).toBe("/templates/x/deploy?project=media%20lab");
    expect(withProject("/templates?q=a", null)).toBe("/templates?q=a");
  });

  it("prefers vendored logos", () => {
    expect(vendoredTemplateIcon({ id: "jellyfin", name: "jellyfin", selfhstSlug: null })).toBe("jellyfin");
    expect(vendoredTemplateIcon({ id: "gitea-sqlite", name: "Gitea", selfhstSlug: null })).toBe("gitea");
    expect(vendoredTemplateIcon({ id: "zz-unknown-app", name: "Zz unknown", selfhstSlug: null })).toBeNull();
  });
});

describe("names", () => {
  it("detects taken names by name or slug and suggests a free one", () => {
    const existing = ["Jellyfin", "media-lab", "Jellyfin 2"];
    expect(nameTaken("jellyfin", existing)).toBe(true);
    expect(nameTaken("Media Lab", existing)).toBe(true);
    expect(nameTaken("Immich", existing)).toBe(false);
    expect(suggestFreeName("Jellyfin", existing)).toBe("Jellyfin 3");
    expect(suggestFreeName("Immich", existing)).toBe("Immich");
  });
});

describe("secrets", () => {
  it("regenerates values of the same shape", () => {
    const alnum = regenerateLike("Ab3dEf6hIj9kLm1n");
    expect(alnum).toMatch(/^[A-Za-z0-9]{16}$/);
    expect(alnum).not.toBe("Ab3dEf6hIj9kLm1n");
    expect(regenerateLike("0f3a9c2b")).toMatch(/^[0-9a-f]{8}$/);
    expect(regenerateLike("3b241101-e2bb-4255-8caf-4136c566a962")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    const b64 = regenerateLike("q2l8m3Xz+Q9vY0aP1bC2dE3fG4hI5jK6lM7nO8pQ9rS=");
    expect(b64).toMatch(/^[A-Za-z0-9+/]+=*$/);
    expect(b64!.length).toBe(44);
    expect(regenerateLike("eyJhbGciOiJIUzI1NiJ9.eyJpYXQiOjF9.c2ln")).toBeNull();
    expect(regenerateLike("8096")).toBeNull();
    expect(regenerateLike("")).toBeNull();
    expect(regenerateLike("has spaces")).toBeNull();
  });

  it("replaces a regenerated secret wherever it was used", () => {
    const old = "S3cretValue1234";
    const env = [
      { key: "DB_PASSWORD", value: old },
      { key: "POSTGRES_PASSWORD", value: old },
      { key: "DATABASE_URL", value: `postgres://u:${old}@db/app` },
      { key: "OTHER", value: "keep" },
    ];
    const mounts = [{ filePath: "files/a.conf", content: `password=${old}\n` }, { filePath: "files/b", content: "x" }];
    const res = replaceSecretEverywhere(env, mounts, "DB_PASSWORD", old, "NEW");
    expect(res.env.map((e) => e.value)).toEqual(["NEW", "NEW", "postgres://u:NEW@db/app", "keep"]);
    expect(res.mounts[0].content).toBe("password=NEW\n");
    expect(res.mounts[1]).toBe(mounts[1]);
    expect(res.others).toBe(3);
  });

  it("doesn't touch other values for short secrets", () => {
    const env = [
      { key: "A", value: "abc" },
      { key: "B", value: "xabcx" },
    ];
    const res = replaceSecretEverywhere(env, [], "A", "abc", "zzz");
    expect(res.env.map((e) => e.value)).toEqual(["zzz", "xabcx"]);
    expect(res.others).toBe(0);
  });
});

describe("lineDiff", () => {
  it("marks added and removed lines", () => {
    const before = "services:\n  web:\n    image: nginx\n";
    const after = 'services:\n  web:\n    image: nginx\n    ports:\n      - "8080:80"\n';
    const d = lineDiff(before, after);
    expect(d.filter((l) => l.kind === "add").map((l) => l.text)).toEqual(["    ports:", '      - "8080:80"']);
    expect(d.filter((l) => l.kind === "del")).toEqual([]);
    expect(lineDiff("a\nb\n", "a\nc\n").map((l) => l.kind)).toEqual(["same", "del", "add"]);
  });

  it("collapses unchanged runs into gaps", () => {
    const before = Array.from({ length: 20 }, (_, i) => `l${i}`).join("\n");
    const after = before.replace("l10", "L10");
    const hunks = diffHunks(lineDiff(before, after), 1);
    expect(hunks[0]).toBeNull();
    expect(hunks.filter(Boolean).map((l) => l!.text)).toEqual(["l9", "l10", "L10", "l11"]);
    expect(hunks.at(-1)).toBeNull();
  });
});
