import { gunzipSync, gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { buildTar, parseTarEntries } from "@/lib/backups/tar";

describe("buildTar / parseTarEntries", () => {
  it("round-trips files and auto-emitted directories", () => {
    const tar = buildTar([
      { name: "manifest.json", data: '{"format":"home-backup/1"}\n' },
      { name: "volumes/pg_data/demo-data.txt", data: "hello\n" },
      { name: "files/compose.yaml", data: Buffer.from("services: {}\n") },
      { name: "empty-dir", dir: true },
    ]);
    const entries = parseTarEntries(tar);
    const names = entries.map((e) => e.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "manifest.json",
        "volumes/",
        "volumes/pg_data/",
        "volumes/pg_data/demo-data.txt",
        "files/",
        "files/compose.yaml",
        "empty-dir/",
      ]),
    );
    const file = entries.find((e) => e.name === "volumes/pg_data/demo-data.txt")!;
    expect(file.typeflag).toBe("0");
    expect(file.mode).toBe(0o644);
    expect(file.data.toString("utf8")).toBe("hello\n");
    const dir = entries.find((e) => e.name === "empty-dir/")!;
    expect(dir.typeflag).toBe("5");
    expect(dir.mode).toBe(0o755);
  });

  it("splits names longer than 100 bytes into ustar prefix/name", () => {
    const name = `volumes/${"a".repeat(90)}/${"b".repeat(40)}.txt`;
    const tar = buildTar([{ name, data: "x" }]);
    const entries = parseTarEntries(tar);
    expect(entries.map((e) => e.name)).toContain(name);
    expect(entries.find((e) => e.name === name)!.data.toString("utf8")).toBe("x");
  });

  it("pads data to 512-byte blocks and survives gzip", () => {
    const tar = buildTar([{ name: "big.bin", data: Buffer.alloc(1000, 0x41) }]);
    expect(tar.length % 512).toBe(0);
    const round = parseTarEntries(gunzipSync(gzipSync(tar)));
    expect(round.find((e) => e.name === "big.bin")!.data.length).toBe(1000);
  });

  it("rejects traversal names and unsplittable long names", () => {
    expect(() => buildTar([{ name: "../escape.txt", data: "x" }])).toThrow(/\.\./);
    expect(() => buildTar([{ name: "a/../b.txt", data: "x" }])).toThrow(/\.\./);
    expect(() => buildTar([{ name: "x".repeat(300), data: "x" }])).toThrow(/too long/);
  });

  it("throws on a corrupt header checksum", () => {
    const tar = buildTar([{ name: "a.txt", data: "x" }]);
    tar[10] = 0x61; // flip a name byte: the stored checksum no longer matches
    expect(() => parseTarEntries(tar)).toThrow(/checksum/);
  });
});
