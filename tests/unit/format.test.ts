import { describe, expect, it } from "vitest";
import { formatBytes, formatPercent } from "@/lib/format";

describe("formatBytes", () => {
  it.each([
    [0, "0 B"],
    [512, "512 B"],
    [999, "999 B"],
    [1000, "1 kB"],
    [1500, "1.5 kB"],
    [412_300_000, "412.3 MB"],
    [1_200_000_000, "1.2 GB"],
    [1_234_567_890, "1.2 GB"],
    [2_000_000_000_000, "2 TB"],
    [999_960, "1 MB"],
    [-1, "—"],
    [Number.NaN, "—"],
  ])("formats %s as %s", (input, expected) => {
    expect(formatBytes(input)).toBe(expected);
  });

  it("respects digits", () => {
    expect(formatBytes(1_234_567, 2)).toBe("1.23 MB");
    expect(formatBytes(1_234_567, 0)).toBe("1 MB");
  });
});

describe("formatPercent", () => {
  it("formats with one decimal", () => {
    expect(formatPercent(12.345)).toBe("12.3%");
    expect(formatPercent(0)).toBe("0.0%");
    expect(formatPercent(100)).toBe("100.0%");
  });
});
