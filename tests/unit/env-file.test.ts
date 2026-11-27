import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseEnv, readEnvFile, serializeEnvValue, updateEnvText, validateEnvKey, writeEnvFile } from "@/lib/projects/env-file";

const sample = [
  "# Media stack",
  "TZ=Europe/Berlin",
  "",
  "export PUID=1000",
  "PGID=1000 # group id",
  "  # indented comment",
  "TITLE=\"My \\\"home\\\" server\"",
  "SINGLE='a # not comment'",
  "MULTI=\"line1\\nline2\"",
  "EMPTY=",
  "not a valid line",
  "1BAD=x",
  "",
].join("\n");

describe("parseEnv", () => {
  it("parses values, quotes, export prefix and inline comments", () => {
    expect(parseEnv(sample)).toEqual([
      { key: "TZ", value: "Europe/Berlin" },
      { key: "PUID", value: "1000" },
      { key: "PGID", value: "1000" },
      { key: "TITLE", value: 'My "home" server' },
      { key: "SINGLE", value: "a # not comment" },
      { key: "MULTI", value: "line1\nline2" },
      { key: "EMPTY", value: "" },
    ]);
  });

  it("keeps hashes without preceding whitespace and handles CRLF", () => {
    expect(parseEnv("URL=http://x/#frag\r\nB=2\r\n")).toEqual([
      { key: "URL", value: "http://x/#frag" },
      { key: "B", value: "2" },
    ]);
  });

  it("last duplicate wins", () => {
    expect(parseEnv("A=1\nA=2")).toEqual([{ key: "A", value: "2" }]);
  });
});

describe("updateEnvText", () => {
  it("round-trips unchanged text exactly", () => {
    expect(updateEnvText(sample, parseEnv(sample))).toBe(sample);
  });

  it("updates in place, removes absent keys, appends new keys, keeps comments", () => {
    const vars = parseEnv(sample)
      .filter((v) => v.key !== "SINGLE")
      .map((v) => (v.key === "PUID" ? { ...v, value: "1001" } : v.key === "PGID" ? { ...v, value: "50" } : v));
    vars.push({ key: "NEW_ONE", value: "hello world" }, { key: "PLAIN", value: "x" });
    const out = updateEnvText(sample, vars);
    const lines = out.split("\n");
    expect(lines).toContain("export PUID=1001");
    expect(lines).toContain("PGID=50 # group id");
    expect(lines.some((l) => l.startsWith("SINGLE"))).toBe(false);
    expect(lines).toContain("# Media stack");
    expect(lines).toContain("  # indented comment");
    expect(lines).toContain("not a valid line");
    expect(lines.slice(-3)).toEqual(['NEW_ONE="hello world"', "PLAIN=x", ""]);
    expect(lines.indexOf("TZ=Europe/Berlin")).toBe(1);
    expect(parseEnv(out)).toEqual(vars);
  });

  it("quotes and escapes values that need it", () => {
    const tricky = ["has space", "a#b", 'say "hi"', "it's", "k=v", "multi\nline", "back\\slash", "", "plain-value_1.2"];
    const vars = tricky.map((value, i) => ({ key: `K${i}`, value }));
    const out = updateEnvText("", vars);
    expect(out).toContain('K0="has space"');
    expect(out).toContain('K2="say \\"hi\\""');
    expect(out).toContain('K5="multi\\nline"');
    expect(out).toContain("K7=\n");
    expect(out).toContain("K8=plain-value_1.2");
    expect(parseEnv(out)).toEqual(vars);
    expect(serializeEnvValue("")).toBe("");
  });

  it("drops duplicate occurrences and writes empty file text when nothing remains", () => {
    expect(updateEnvText("A=1\nA=2\n", [{ key: "A", value: "3" }])).toBe("A=3\n");
    expect(updateEnvText("A=1\n", [])).toBe("");
    expect(updateEnvText("# only comment", [])).toBe("# only comment");
  });

  it("rejects invalid keys", () => {
    expect(validateEnvKey("GOOD_1")).toBe(true);
    expect(validateEnvKey("_x")).toBe(true);
    expect(validateEnvKey("1BAD")).toBe(false);
    expect(validateEnvKey("BAD-KEY")).toBe(false);
    expect(validateEnvKey("")).toBe(false);
    expect(() => updateEnvText("", [{ key: "BAD KEY", value: "x" }])).toThrow(/Invalid/);
  });
});

describe("env file io", () => {
  let dir = "";
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("reads missing as empty, creates and updates .env next to compose file", async () => {
    dir = mkdtempSync(path.join(tmpdir(), "home-env-"));
    const compose = path.join(dir, "compose.yaml");
    expect(await readEnvFile(compose)).toEqual([]);
    await writeEnvFile(compose, [{ key: "A", value: "1" }]);
    expect(readFileSync(path.join(dir, ".env"), "utf8")).toBe("A=1\n");
    writeFileSync(path.join(dir, ".env"), "# keep me\nA=1\n");
    await writeEnvFile(compose, [{ key: "A", value: "2" }, { key: "B", value: "x y" }]);
    expect(readFileSync(path.join(dir, ".env"), "utf8")).toBe('# keep me\nA=2\nB="x y"\n');
    expect(await readEnvFile(compose)).toEqual([{ key: "A", value: "2" }, { key: "B", value: "x y" }]);
    expect(readdirSync(dir).sort()).toEqual([".env"]);
  });
});
