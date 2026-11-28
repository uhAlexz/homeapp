import { beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type Db } from "@/lib/db/client";
import { getInstanceSettings, updateInstanceSettings } from "@/lib/db/settings";
import type { ContainerPort, ContainerState, ContainerSummary } from "@/lib/docker/types";
import {
  applyGridOrder,
  appUrlFor,
  gridPrefsSchema,
  moveKey,
  parseGridPrefs,
} from "@/lib/grid-prefs";
import { detectImageKind, MAX_UPLOAD_BYTES, saveUploadImage, UploadError } from "@/lib/uploads";

let db: Db;

beforeEach(() => {
  db = createTestDb();
});

const container = (state: ContainerState, ports?: ContainerPort[]): ContainerSummary => ({
  id: "c1",
  name: "app",
  image: "img:latest",
  imageId: "img1",
  state,
  status: state === "running" ? "Up 5 minutes" : "Exited (0) 2 hours ago",
  labels: {},
  createdAt: 0,
  ports,
});

describe("gridPrefsSchema", () => {
  it("accepts each key on its own", () => {
    for (const prefs of [
      { order: ["a", "b"] },
      { tint: "mono" },
      { tint: "color" },
      { iconSize: "sm" },
      { iconSize: "md" },
      { iconSize: "lg" },
      { openApp: true },
      { widgets: ["cpu"] },
      {},
    ]) {
      expect(gridPrefsSchema.safeParse(prefs).success).toBe(true);
    }
  });

  it("rejects unknown keys, bad enums and bad shapes", () => {
    for (const prefs of [
      { jiggle: true },
      { tint: "sepia" },
      { iconSize: "xl" },
      { order: "not-an-array" },
      { order: [""] },
      { openApp: "yes" },
      "nope",
      42,
    ]) {
      expect(gridPrefsSchema.safeParse(prefs).success).toBe(false);
    }
  });

  it("parseGridPrefs falls back to empty defaults on anything unexpected", () => {
    expect(parseGridPrefs(null)).toEqual({});
    expect(parseGridPrefs(undefined)).toEqual({});
    expect(parseGridPrefs("junk")).toEqual({});
    expect(parseGridPrefs({ tint: "sepia" })).toEqual({});
    expect(parseGridPrefs({ tint: "mono", iconSize: "lg" })).toEqual({
      tint: "mono",
      iconSize: "lg",
    });
  });
});

describe("applyGridOrder", () => {
  const group = (key: string) => ({ key });

  it("orders saved keys first, appends new groups at the end", () => {
    const groups = [group("a"), group("b"), group("c"), group("d")];
    expect(applyGridOrder(groups, ["c", "a"]).map((g) => g.key)).toEqual(["c", "a", "b", "d"]);
  });

  it("skips saved keys that no longer exist", () => {
    const groups = [group("a"), group("b")];
    expect(applyGridOrder(groups, ["gone", "b", "a"]).map((g) => g.key)).toEqual(["b", "a"]);
  });

  it("returns the input untouched with no saved order", () => {
    const groups = [group("a"), group("b")];
    expect(applyGridOrder(groups, undefined)).toBe(groups);
    expect(applyGridOrder(groups, [])).toBe(groups);
  });
});

describe("moveKey", () => {
  it("moves an entry within bounds", () => {
    expect(moveKey(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
    expect(moveKey(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
  });

  it("no-ops on equal or out-of-range indexes", () => {
    expect(moveKey(["a", "b"], 0, 0)).toEqual(["a", "b"]);
    expect(moveKey(["a", "b"], -1, 1)).toEqual(["a", "b"]);
    expect(moveKey(["a", "b"], 0, 5)).toEqual(["a", "b"]);
  });
});

describe("appUrlFor", () => {
  it("prefers an active cloudflare/tailscale domain (https)", () => {
    const group = {
      containers: [],
      domains: [
        { provider: "cloudflare" as const, hostname: "app.example.com", hostPort: null, path: null, status: "active" as const },
        { provider: "port" as const, hostname: null, hostPort: 8080, path: null, status: "active" as const },
      ],
    };
    expect(appUrlFor(group, "home.local")).toBe("https://app.example.com");
  });

  it("builds http://host:port for an active host-port domain", () => {
    const group = {
      containers: [],
      domains: [
        { provider: "port" as const, hostname: null, hostPort: 8080, path: "/ui", status: "active" as const },
      ],
    };
    expect(appUrlFor(group, "home.local")).toBe("http://home.local:8080/ui");
  });

  it("skips pending/error domains and falls back to a running container's published tcp port", () => {
    const group = {
      containers: [
        container("exited", [{ privatePort: 80, publicPort: 9999, type: "tcp" }]),
        container("running", [
          { privatePort: 53, publicPort: 5353, type: "udp" },
          { privatePort: 3000, publicPort: 3000, type: "tcp" },
        ]),
      ],
      domains: [
        { provider: "cloudflare" as const, hostname: "soon.example.com", hostPort: null, path: null, status: "pending" as const },
      ],
    };
    expect(appUrlFor(group, "nas")).toBe("http://nas:3000");
  });

  it("returns null when there is no usable address", () => {
    expect(appUrlFor({ containers: [], domains: [] }, "x")).toBeNull();
    expect(appUrlFor({ containers: [container("running")], domains: [] }, "x")).toBeNull();
    expect(
      appUrlFor({ containers: [container("exited", [{ privatePort: 80, publicPort: 80, type: "tcp" }])] }, "x"),
    ).toBeNull();
  });
});

describe("gridPrefs persistence", () => {
  it("merges a patch into the stored object without dropping other keys", async () => {
    await updateInstanceSettings({ gridPrefs: { order: ["p1", "p2"], tint: "mono" } }, db);
    const s = await updateInstanceSettings({ gridPrefs: { iconSize: "lg" } }, db);
    expect(s.gridPrefs).toEqual({ order: ["p1", "p2"], tint: "mono", iconSize: "lg" });
  });

  it("rejects a gridPrefs payload with unknown keys", async () => {
    await expect(
      updateInstanceSettings({ gridPrefs: { evil: true } as never }, db),
    ).rejects.toThrow();
    const s = await getInstanceSettings(db);
    expect(s.gridPrefs ?? null).toBeNull();
  });
});

describe("image upload limit", () => {
  it("allows up to 8 MB", () => {
    expect(MAX_UPLOAD_BYTES).toBe(8 * 1024 * 1024);
  });

  it("rejects files over the limit with a 413 before touching disk", () => {
    const big = Buffer.alloc(MAX_UPLOAD_BYTES + 1, 0x61);
    try {
      saveUploadImage("big.png", big);
      expect.unreachable("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(UploadError);
      expect((e as UploadError).status).toBe(413);
    }
  });

  it("recognises the png/jpeg/webp magic bytes and rejects anything else", () => {
    expect(detectImageKind(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]))).toBe("png");
    expect(detectImageKind(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe("jpeg");
    expect(
      detectImageKind(Buffer.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])),
    ).toBe("webp");
    expect(detectImageKind(Buffer.from("not an image at all"))).toBeNull();
  });
});
