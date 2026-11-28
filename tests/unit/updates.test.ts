import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type Db } from "@/lib/db/client";
import { notificationEvents, projects, type NotificationKind } from "@/lib/db/schema";
import { createMockDocker, type MockDockerClient } from "@/lib/docker/mock";
import { createStack } from "@/lib/stacks/service";
import { checkAllUpdates, checkStackUpdates, remoteDigest, resetUpdateCheckerForTests } from "@/lib/updates/checker";
import { parseImageRef } from "@/lib/updates/ref";

let db: Db;
let dir: string;
let docker: MockDockerClient;

beforeEach(() => {
  db = createTestDb();
  dir = mkdtempSync(path.join(tmpdir(), "home-updates-"));
  docker = createMockDocker({ dataDir: dir });
  resetUpdateCheckerForTests();
});

async function seedProject(slug: string) {
  const now = new Date();
  const id = `p-${slug}`;
  await db.insert(projects).values({ id, name: slug, slug, kind: "folder", createdAt: now, updatedAt: now });
  return id;
}

async function inlineStack(slug: string, compose: string, env?: string) {
  const projectId = await seedProject(slug);
  return createStack(projectId, { source: "inline", name: slug, compose, env }, { db, dataDir: dir, docker });
}

async function eventsOf(kind: NotificationKind) {
  return db.select().from(notificationEvents).where(eq(notificationEvents.kind, kind));
}

describe("parseImageRef", () => {
  it("normalizes docker.io, named registries and the library namespace", () => {
    expect(parseImageRef("nginx")).toEqual({ registry: "docker.io", repository: "library/nginx", tag: "latest" });
    expect(parseImageRef("nginx:1.27")).toEqual({ registry: "docker.io", repository: "library/nginx", tag: "1.27" });
    expect(parseImageRef("jellyfin/jellyfin:10.9.11")).toEqual({
      registry: "docker.io",
      repository: "jellyfin/jellyfin",
      tag: "10.9.11",
    });
    expect(parseImageRef("docker.io/library/redis:6")).toEqual({ registry: "docker.io", repository: "library/redis", tag: "6" });
    expect(parseImageRef("ghcr.io/immich-app/immich-server:release")).toEqual({
      registry: "ghcr.io",
      repository: "immich-app/immich-server",
      tag: "release",
    });
    expect(parseImageRef("lscr.io/linuxserver/radarr")).toEqual({
      registry: "lscr.io",
      repository: "linuxserver/radarr",
      tag: "latest",
    });
    expect(parseImageRef("registry.example.com:5000/acme/app:1.2.3")).toEqual({
      registry: "registry.example.com:5000",
      repository: "acme/app",
      tag: "1.2.3",
    });
    expect(parseImageRef("localhost:5000/tool/dev")).toEqual({ registry: "localhost:5000", repository: "tool/dev", tag: "latest" });
  });

  it("rejects digest-pinned and empty references", () => {
    expect(parseImageRef("nginx@sha256:abc123")).toBeNull();
    expect(parseImageRef("")).toBeNull();
    expect(parseImageRef("  ")).toBeNull();
  });
});

describe("remoteDigest", () => {
  it("docker.io: token flow, then HEAD manifest → Docker-Content-Digest", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const impl: typeof fetch = async (input, init) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.startsWith("https://auth.docker.io/token")) {
        expect(url).toContain("service=registry.docker.io");
        expect(url).toContain("scope=repository%3Alibrary%2Fredis%3Apull");
        return new Response(JSON.stringify({ token: "tok123" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "https://registry-1.docker.io/v2/library/redis/manifests/latest") {
        expect(init?.method).toBe("HEAD");
        expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer tok123");
        return new Response(null, { status: 200, headers: { "Docker-Content-Digest": "sha256:deadbeef" } });
      }
      return new Response("unexpected", { status: 404 });
    };
    const digest = await remoteDigest({ registry: "docker.io", repository: "library/redis", tag: "latest" }, { fetch: impl });
    expect(digest).toBe("sha256:deadbeef");
    expect(calls).toHaveLength(2);
  });

  it("ghcr.io: answers a 401 bearer challenge, then HEADs with the token", async () => {
    const urls: string[] = [];
    const impl: typeof fetch = async (input, init) => {
      const url = String(input);
      urls.push(url);
      const manifest = "https://ghcr.io/v2/immich-app/immich-server/manifests/release";
      if (url === manifest && !new Headers(init?.headers).get("Authorization")) {
        return new Response(null, {
          status: 401,
          headers: {
            "www-authenticate":
              'Bearer realm="https://ghcr.io/token",service="ghcr.io",scope="repository:immich-app/immich-server:pull"',
          },
        });
      }
      if (url.startsWith("https://ghcr.io/token")) {
        expect(url).toContain("service=ghcr.io");
        expect(url).toContain("scope=repository%3Aimmich-app%2Fimmich-server%3Apull");
        return new Response(JSON.stringify({ token: "ghc456" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === manifest) {
        expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer ghc456");
        return new Response(null, { status: 200, headers: { "Docker-Content-Digest": "sha256:cafe" } });
      }
      return new Response("unexpected", { status: 404 });
    };
    const digest = await remoteDigest(
      { registry: "ghcr.io", repository: "immich-app/immich-server", tag: "release" },
      { fetch: impl },
    );
    expect(digest).toBe("sha256:cafe");
    expect(urls.filter((u) => u.includes("/v2/")).length).toBe(2); // two HEADs: challenge + authorized
  });

  it("404 → a 'not found' error", async () => {
    const impl: typeof fetch = async () => new Response("gone", { status: 404 });
    await expect(
      remoteDigest({ registry: "ghcr.io", repository: "x/y", tag: "missing" }, { fetch: impl }),
    ).rejects.toThrow(/not found/i);
  });

  it("falls back to GET (and hashes the manifest) when HEAD has no digest header", async () => {
    const impl: typeof fetch = async (_input, init) => {
      const url = String(_input);
      if (url.startsWith("https://auth.docker.io/token"))
        return new Response(JSON.stringify({ token: "t" }), { status: 200, headers: { "content-type": "application/json" } });
      if (init?.method === "HEAD") return new Response(null, { status: 200 });
      // GET: still no digest header → hash the body.
      return new Response("{}", { status: 200 });
    };
    const digest = await remoteDigest({ registry: "docker.io", repository: "library/x", tag: "1" }, { fetch: impl });
    expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/);
  });
});

describe("checkStackUpdates", () => {
  it("demo fixture: jellyfin reports a moved digest; the rest stay up to date", async () => {
    const stack = await inlineStack(
      "media",
      "services:\n  jellyfin:\n    image: jellyfin/jellyfin:10.9.11\n  redis:\n    image: redis:6.2-alpine\n",
    );
    const check = await checkStackUpdates(stack.id, { db, docker });
    expect(check.outdated).toBe(1);
    const jellyfin = check.images.find((i) => i.image.includes("jellyfin"))!;
    expect(jellyfin.outdated).toBe(true);
    expect(jellyfin.current).toMatch(/^sha256:/);
    expect(jellyfin.latest).toMatch(/^sha256:/);
    expect(jellyfin.current).not.toBe(jellyfin.latest);
    expect(check.images.find((i) => i.image.includes("redis"))!.outdated).toBe(false);

    const events = await eventsOf("update.available");
    expect(events).toHaveLength(1);
    expect(events[0].title).toContain(stack.name);
    expect(events[0].body).toContain("jellyfin/jellyfin:10.9.11");
    expect(events[0].href).toBe("/projects/media/containers");
  });

  it("does not notify twice for the same digest", async () => {
    const stack = await inlineStack("media", "services:\n  j:\n    image: jellyfin/jellyfin:10.9.11\n");
    await checkStackUpdates(stack.id, { db, docker });
    await checkStackUpdates(stack.id, { db, docker, force: true });
    expect(await eventsOf("update.available")).toHaveLength(1);
  });

  it("compares remote vs local RepoDigests when not in demo mode", async () => {
    const stack = await inlineStack("web", "services:\n  cache:\n    image: redis:6.2-alpine\n");
    const local = "sha256:" + "a".repeat(64);
    const remote = "sha256:" + "b".repeat(64);
    // The mock engine records redis:6.2-alpine at a deterministic digest; the
    // registry answer decides whether the image is outdated.
    const impl = (digest: string): typeof fetch => async (input, init) => {
      const url = String(input);
      if (url.startsWith("https://auth.docker.io/token"))
        return new Response(JSON.stringify({ token: "t" }), { status: 200, headers: { "content-type": "application/json" } });
      expect(init?.method).toBe("HEAD");
      return new Response(null, { status: 200, headers: { "Docker-Content-Digest": digest } });
    };

    const same = await checkStackUpdates(stack.id, { db, docker, demo: false, fetch: impl(local), force: true });
    // Not the local digest → outdated. (The mock's seeded digest differs.)
    expect(same.images[0].current).toMatch(/^sha256:/);
    expect(same.images[0].latest).toBe(local);
    expect(same.images[0].outdated).toBe(true);

    const upToDate = await checkStackUpdates(stack.id, {
      db,
      docker,
      demo: false,
      fetch: impl(same.images[0].current!),
      force: true,
    });
    expect(upToDate.images[0].outdated).toBe(false);
    expect(upToDate.outdated).toBe(0);

    const moved = await checkStackUpdates(stack.id, { db, docker, demo: false, fetch: impl(remote), force: true });
    expect(moved.images[0].outdated).toBe(true);
  });

  it("env interpolation resolves ${VAR} image tags", async () => {
    const stack = await inlineStack(
      "media",
      "services:\n  j:\n    image: jellyfin/jellyfin:${JF_VERSION}\n",
      "JF_VERSION=10.9.11\n",
    );
    const check = await checkStackUpdates(stack.id, { db, docker });
    expect(check.error).toBeUndefined();
    expect(check.images[0].image).toBe("jellyfin/jellyfin:10.9.11");
    expect(check.images[0].outdated).toBe(true);
  });

  it("per-image registry failures land as errors without failing the stack", async () => {
    const stack = await inlineStack("web", "services:\n  cache:\n    image: redis:6.2-alpine\n");
    const impl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.startsWith("https://auth.docker.io/token")) return new Response("down", { status: 503 });
      return new Response("down", { status: 503 });
    };
    const check = await checkStackUpdates(stack.id, { db, docker, demo: false, fetch: impl, notifyEvents: false });
    expect(check.outdated).toBe(0);
    expect(check.images[0].error).toBeTruthy();
    expect(check.error).toBeUndefined();
  });

  it("serves repeat checks from the 6h cache", async () => {
    const stack = await inlineStack("web", "services:\n  cache:\n    image: redis:6.2-alpine\n");
    let heads = 0;
    const impl: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.startsWith("https://auth.docker.io/token"))
        return new Response(JSON.stringify({ token: "t" }), { status: 200, headers: { "content-type": "application/json" } });
      if (init?.method === "HEAD") heads++;
      return new Response(null, { status: 200, headers: { "Docker-Content-Digest": "sha256:x" } });
    };
    await checkStackUpdates(stack.id, { db, docker, demo: false, fetch: impl });
    await checkStackUpdates(stack.id, { db, docker, demo: false, fetch: impl });
    expect(heads).toBe(1); // second call was cached
    await checkStackUpdates(stack.id, { db, docker, demo: false, fetch: impl, force: true });
    expect(heads).toBe(2);
  });

  it("checkAllUpdates covers every registered stack", async () => {
    await inlineStack("media", "services:\n  j:\n    image: jellyfin/jellyfin:10.9.11\n");
    await inlineStack("web", "services:\n  cache:\n    image: redis:6.2-alpine\n");
    const checks = await checkAllUpdates({ db, docker });
    expect(checks).toHaveLength(2);
    expect(checks.map((c) => c.stackName).sort()).toEqual(["media", "web"]);
    expect(checks.find((c) => c.stackName === "media")!.outdated).toBe(1);
  });

  it("checkAllUpdates dedupes images shared by several stacks into one registry check", async () => {
    await inlineStack("one", "services:\n  a:\n    image: registry.example.com/app/web:1\n");
    await inlineStack("two", "services:\n  b:\n    image: registry.example.com/app/web:1\n");
    const manifests = new Set<string>();
    const impl: typeof fetch = async (_input, init) => {
      if (init?.method === "HEAD") manifests.add(String(_input));
      return new Response(null, { status: 200, headers: { "Docker-Content-Digest": "sha256:" + "c".repeat(64) } });
    };
    const checks = await checkAllUpdates({ db, docker, demo: false, fetch: impl, notifyEvents: false });
    expect(checks).toHaveLength(2);
    expect(manifests.size).toBe(1); // one HEAD for the shared image
    expect(checks.every((c) => c.images[0]?.latest?.startsWith("sha256:"))).toBe(true);
  });

  it("checkAllUpdates checks unique images in parallel, bounded at 6 in flight", async () => {
    const services = Array.from({ length: 10 }, (_, i) => `  s${i}:\n    image: registry.example.com/img${i}:1\n`).join("");
    await inlineStack("many", `services:\n${services}`);
    let inflight = 0;
    let max = 0;
    const impl: typeof fetch = async (_input, init) => {
      if (init?.method === "HEAD") {
        inflight++;
        max = Math.max(max, inflight);
        await new Promise((r) => setTimeout(r, 5));
        inflight--;
      }
      return new Response(null, { status: 200, headers: { "Docker-Content-Digest": "sha256:" + "d".repeat(64) } });
    };
    const checks = await checkAllUpdates({ db, docker, demo: false, fetch: impl, notifyEvents: false });
    expect(checks[0].images).toHaveLength(10);
    expect(max).toBe(6); // actually parallel, but capped
  });

  it("checkAllUpdates keeps per-image errors on the image without failing the stack", async () => {
    await inlineStack("web", "services:\n  cache:\n    image: registry.example.com/app/cache:1\n");
    const impl: typeof fetch = async () => new Response("down", { status: 503 });
    const checks = await checkAllUpdates({ db, docker, demo: false, fetch: impl, notifyEvents: false });
    expect(checks).toHaveLength(1);
    expect(checks[0].error).toBeUndefined();
    expect(checks[0].images[0].error).toBeTruthy();
    expect(checks[0].images[0].latest).toBeNull();
  });
});
