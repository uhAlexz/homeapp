import { describe, expect, it } from "vitest";
import { parseScheduleConfig } from "@/lib/schedules/config";

describe("parseScheduleConfig", () => {
  it("returns null for deploy kinds regardless of stored config", () => {
    expect(parseScheduleConfig("restart", null)).toBeNull();
    expect(parseScheduleConfig("pull", { bogus: true })).toBeNull();
  });

  it("backup: defaults everything, normalises keepLastN", () => {
    const cfg = parseScheduleConfig("backup", null)!;
    expect(cfg).toMatchObject({ volumes: "all", includeFiles: true, stopContainers: false });
    expect("keepLastN" in cfg ? (cfg.keepLastN ?? null) : null).toBeNull();
    expect(parseScheduleConfig("backup", { volumes: ["pg_data"], includeFiles: false, keepLastN: 3 })).toEqual({
      volumes: ["pg_data"],
      includeFiles: false,
      stopContainers: false,
      keepLastN: 3,
    });
  });

  it("backup: rejects an empty volume list with a field pointer", () => {
    expect(() => parseScheduleConfig("backup", { volumes: [] })).toThrowError(
      expect.objectContaining({ status: 400, code: "invalid_config", field: "config.volumes" }),
    );
    expect(() => parseScheduleConfig("backup", { keepLastN: 0 })).toThrowError(
      expect.objectContaining({ code: "invalid_config", field: "config.keepLastN" }),
    );
  });

  it("command: requires a container + command, defaults the timeout", () => {
    expect(parseScheduleConfig("command", { containerName: "media-jellyfin-1", command: "true" })).toEqual({
      containerName: "media-jellyfin-1",
      command: "true",
      timeoutSec: 60,
    });
    expect(() => parseScheduleConfig("command", null)).toThrowError(expect.objectContaining({ code: "invalid_config" }));
    expect(() => parseScheduleConfig("command", { containerName: "", command: "x" })).toThrowError(
      expect.objectContaining({ field: "config.containerName" }),
    );
  });

  it("cleanup: requires at least one known category", () => {
    expect(parseScheduleConfig("cleanup", { categories: ["danglingImages"] })).toEqual({
      categories: ["danglingImages"],
    });
    expect(() => parseScheduleConfig("cleanup", { categories: [] })).toThrowError(
      expect.objectContaining({ code: "invalid_config" }),
    );
    expect(() => parseScheduleConfig("cleanup", { categories: ["everything"] })).toThrowError(
      expect.objectContaining({ code: "invalid_config" }),
    );
  });
});
