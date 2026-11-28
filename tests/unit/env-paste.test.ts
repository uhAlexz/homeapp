import { describe, expect, it } from "vitest";
import {
  looksLikeEnvPaste,
  mergeEnvPairs,
  parseEnvText,
  pasteSummary,
} from "@/components/projects/env-paste";

describe("parseEnvText", () => {
  it("splits lines, handles export, quotes and comments", () => {
    const text = [
      "# comment",
      "A=1",
      "export B = two words ",
      'C="quoted # not a comment\\nnext"',
      "D='single'",
      "E=plain # trailing comment",
      "",
      "not an assignment",
      "1BAD=x",
      "F=",
    ].join("\r\n");
    expect(parseEnvText(text)).toEqual([
      { key: "A", value: "1" },
      { key: "B", value: "two words" },
      { key: "C", value: "quoted # not a comment\nnext" },
      { key: "D", value: "single" },
      { key: "E", value: "plain" },
      { key: "F", value: "" },
    ]);
  });

  it("only treats assignments as env pastes", () => {
    expect(looksLikeEnvPaste("PLAIN_KEY")).toBe(false);
    expect(looksLikeEnvPaste("A=1")).toBe(true);
    expect(looksLikeEnvPaste("# just\n# comments")).toBe(false);
  });
});

describe("mergeEnvPairs", () => {
  const make = (p: { key: string; value: string }) => ({ ...p, id: 99 });

  it("updates existing keys, fills the blank target row, appends the rest", () => {
    const rows = [
      { key: "A", value: "old", id: 1 },
      { key: "", value: "", id: 2 },
    ];
    const out = mergeEnvPairs(rows, 1, parseEnvText("A=new\nB=2\nC=3"), make);
    expect(out.rows).toEqual([
      { key: "A", value: "new", id: 1 },
      { key: "B", value: "2", id: 2 },
      { key: "C", value: "3", id: 99 },
    ]);
    expect(out).toMatchObject({ added: 2, updated: 1 });
    expect(pasteSummary(out.added, out.updated)).toBe("Added 2 variables and updated 1");
  });
});
