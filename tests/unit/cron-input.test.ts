import { describe, expect, it } from "vitest";
import { buildCron, describeCron, inspectCron, parseCronPreset } from "@/components/ui/cron-input";

describe("parseCronPreset", () => {
  it.each([
    ["15 * * * *", "hourly"],
    ["0 3 * * *", "daily"],
    ["30 2 * * 1,4", "weekly"],
    ["0 4 15 * *", "monthly"],
    ["@daily", "daily"],
    ["*/5 * * * *", "custom"],
    ["0 3 * * 1-5", "custom"],
    ["0 0 1 1 *", "custom"],
    ["garbage", "custom"],
  ])("%s → %s", (expr, preset) => {
    expect(parseCronPreset(expr).preset).toBe(preset);
  });

  it("normalises weekday 7 to Sunday and dedupes", () => {
    expect(parseCronPreset("0 3 * * 7,0,1").weekdays).toEqual([0, 1]);
  });

  it("round-trips through buildCron", () => {
    for (const expr of ["15 * * * *", "0 3 * * *", "30 2 * * 1,4", "0 4 15 * *"]) {
      expect(buildCron(parseCronPreset(expr))).toBe(expr);
    }
  });
});

describe("describeCron", () => {
  const opts = { locale: "en-US", hourCycle: 24 as const };
  // ICU may render 24-hour en-US as "03:00" or "3:00"; accept both.
  it.each([
    ["0 * * * *", /^Runs every hour, on the hour$/],
    ["15 * * * *", /^Runs every hour at minute 15$/],
    ["0 3 * * *", /^Runs every day at 0?3:00$/],
    ["0 3 * * 1,2,3,4,5", /^Runs every weekday at 0?3:00$/],
    ["0 3 * * 0,1", /^Runs every Monday and Sunday at 0?3:00$/],
    ["0 3 15 * *", /^Runs on day 15 of every month at 0?3:00$/],
    ["*/10 * * * *", /^Runs every 10 minutes$/],
    ["0 3 1-7 * 1", /^Runs on a custom schedule$/],
  ])("%s", (expr, text) => {
    expect(describeCron(expr, opts)).toMatch(text);
  });
});

describe("inspectCron", () => {
  it("computes the next runs in the given timezone", () => {
    const result = inspectCron("0 3 * * *", "UTC", 3);
    expect(result.valid).toBe(true);
    expect(result.runs).toHaveLength(3);
    for (const run of result.runs) {
      expect(run.getUTCHours()).toBe(3);
      expect(run.getUTCMinutes()).toBe(0);
    }
  });

  it.each([
    ["", /Enter a cron expression/],
    ["* * * * * *", /5 fields/],
    ["61 * * * *", /Invalid schedule/],
    ["@sometimes", /Unknown shortcut/],
    ["0 0 30 2 *", /never runs/],
  ])("rejects %j", (expr, error) => {
    const result = inspectCron(expr, "UTC", 1);
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(error);
  });
});
