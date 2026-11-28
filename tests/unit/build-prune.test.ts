import { describe, expect, it } from "vitest";
import { RealDockerClient } from "@/lib/docker/real";

/**
 * POST /build/prune semantics (Docker Engine API ≥1.39, verified against moby
 * v28.5.0 builder/builder-next/builder.go): `filters` is a JSON
 * map[string][]string, but on the BuildKit-backed daemon each filter key may
 * carry ONE value only — `filters={"id":[a,b,…]}` → 400 "filters expect only
 * one value", while a single `{"id":["a"]}` works. So we try the batch once
 * and fall back to per-id filtered requests on 4xx. An unfiltered prune is
 * never sent — it would delete ALL build cache.
 */

type Dial = (opts: { options?: { filters?: string } }, cb: (err: unknown, data?: unknown) => void) => void;

function clientWithDial(dial: Dial): { client: RealDockerClient; sentFilters: Record<string, string[]>[] } {
  const client = new RealDockerClient("/nonexistent-home-test.sock");
  const sentFilters: Record<string, string[]>[] = [];
  const wrapped: Dial = (opts, cb) => {
    sentFilters.push(opts.options?.filters ? JSON.parse(opts.options.filters) : {});
    dial(opts, cb);
  };
  (client as unknown as { docker: { modem: { dial: Dial } } }).docker = { modem: { dial: wrapped } };
  return { client, sentFilters };
}

function httpError(status: number, message: string): Error {
  return Object.assign(new Error(`(HTTP code ${status}) daemon - ${message}`), {
    statusCode: status,
    reason: "daemon",
    json: { message },
  });
}

describe("RealDockerClient.pruneBuildCache", () => {
  it("sends one id-filtered request when the daemon accepts multi-id filters", async () => {
    const { client, sentFilters } = clientWithDial((_o, cb) => cb(null, { SpaceReclaimed: 42 }));
    const res = await client.pruneBuildCache(["a", "b", "b", "c"]);
    expect(sentFilters).toEqual([{ id: ["a", "b", "c"] }]);
    expect(res).toEqual({
      reclaimedBytes: 42,
      results: [
        { id: "a", ok: true },
        { id: "b", ok: true },
        { id: "c", ok: true },
      ],
    });
  });

  it("falls back to one filtered request per id when the batch gets a 400", async () => {
    const { client, sentFilters } = clientWithDial((opts, cb) => {
      const f = JSON.parse(opts.options!.filters!);
      if (f.id.length > 1) return cb(httpError(400, "filters expect only one value"));
      cb(null, { SpaceReclaimed: 10 });
    });
    const res = await client.pruneBuildCache(["a", "b", "c"]);
    expect(sentFilters).toEqual([{ id: ["a", "b", "c"] }, { id: ["a"] }, { id: ["b"] }, { id: ["c"] }]);
    expect(res.reclaimedBytes).toBe(30);
    expect(res.results.map((r) => r.ok)).toEqual([true, true, true]);
  });

  it("collects per-id failures and keeps reclaiming the rest", async () => {
    const { client, sentFilters } = clientWithDial((opts, cb) => {
      const f = JSON.parse(opts.options!.filters!);
      if (f.id.length > 1) return cb(httpError(400, "filters expect only one value"));
      if (f.id[0] === "bad") return cb(httpError(400, "invalid filter value"));
      cb(null, { SpaceReclaimed: 5 });
    });
    const res = await client.pruneBuildCache(["a", "bad", "c"]);
    expect(res.results.map((r) => [r.id, r.ok])).toEqual([
      ["a", true],
      ["bad", false],
      ["c", true],
    ]);
    expect(res.results[1].error).toContain("invalid filter value");
    expect(res.reclaimedBytes).toBe(10);
    // Every request stayed `id`-filtered — no unfiltered prune, ever.
    expect(sentFilters.every((f) => Array.isArray(f.id))).toBe(true);
  });

  it("marks every entry failed (never unfiltered) when the daemon rejects id filtering outright", async () => {
    const { client, sentFilters } = clientWithDial((_o, cb) => cb(httpError(400, "id is not a valid filter")));
    const res = await client.pruneBuildCache(["a", "b"]);
    expect(res.results.every((r) => !r.ok)).toBe(true);
    expect(res.results[0].error).toContain("id is not a valid filter");
    expect(res.reclaimedBytes).toBe(0);
    expect(sentFilters.every((f) => Array.isArray(f.id))).toBe(true);
  });

  it("propagates non-4xx batch failures as a whole-operation error", async () => {
    const { client } = clientWithDial((_o, cb) => cb(httpError(500, "server exploded")));
    await expect(client.pruneBuildCache(["a"])).rejects.toThrow(/server exploded/);
  });

  it("returns an empty result for no ids", async () => {
    const { client, sentFilters } = clientWithDial((_o, cb) => cb(null, { SpaceReclaimed: 0 }));
    expect(await client.pruneBuildCache([])).toEqual({ reclaimedBytes: 0, results: [] });
    expect(sentFilters).toEqual([]);
  });
});
