import { describe, expect, it } from "vitest";
import { computeStats, demuxDockerLogs, parseHealth } from "@/lib/docker/real";

const frame = (stream: 1 | 2, text: string) => {
  const payload = Buffer.from(text, "utf8");
  const header = Buffer.alloc(8);
  header[0] = stream;
  header.writeUInt32BE(payload.length, 4);
  return Buffer.concat([header, payload]);
};

describe("demuxDockerLogs", () => {
  it("splits multiplexed stdout/stderr frames and timestamps", () => {
    const buf = Buffer.concat([
      frame(1, "2024-09-14T10:00:00.123456789Z server started\n"),
      frame(2, "2024-09-14T10:00:01.000000000Z warning: low disk\n2024-09-14T10:00:02.5Z second err\n"),
      frame(1, "2024-09-14T10:00:03Z partial "),
      frame(1, "line joined\n"),
      frame(1, "no timestamp here"),
    ]);
    expect(demuxDockerLogs(buf, false)).toEqual([
      { ts: "2024-09-14T10:00:00.123456789Z", stream: "stdout", text: "server started" },
      { ts: "2024-09-14T10:00:01.000000000Z", stream: "stderr", text: "warning: low disk" },
      { ts: "2024-09-14T10:00:02.5Z", stream: "stderr", text: "second err" },
      { ts: "2024-09-14T10:00:03Z", stream: "stdout", text: "partial line joined" },
      { ts: "", stream: "stdout", text: "no timestamp here" },
    ]);
  });

  it("treats tty output as raw stdout", () => {
    const buf = Buffer.from("2024-09-14T10:00:00Z hello\r\n2024-09-14T10:00:01Z \u001b[32mworld\u001b[0m\r\n");
    expect(demuxDockerLogs(buf, true)).toEqual([
      { ts: "2024-09-14T10:00:00Z", stream: "stdout", text: "hello" },
      { ts: "2024-09-14T10:00:01Z", stream: "stdout", text: "\u001b[32mworld\u001b[0m" },
    ]);
  });

  it("handles empty and truncated buffers", () => {
    expect(demuxDockerLogs(Buffer.alloc(0), false)).toEqual([]);
    const truncated = frame(1, "2024-09-14T10:00:00Z cut off line\n").subarray(0, 20);
    expect(demuxDockerLogs(truncated, false)).toEqual([{ ts: "", stream: "stdout", text: "2024-09-14T1" }]);
  });
});

describe("docker helpers", () => {
  it("parses health from status", () => {
    expect(parseHealth("Up 2 hours (healthy)")).toBe("healthy");
    expect(parseHealth("Up 2 hours (unhealthy)")).toBe("unhealthy");
    expect(parseHealth("Up 3 seconds (health: starting)")).toBe("starting");
    expect(parseHealth("Up 2 hours")).toBeUndefined();
  });

  it("computes cpu and memory", () => {
    const s = computeStats({
      cpu_stats: { cpu_usage: { total_usage: 2_000_000 }, system_cpu_usage: 20_000_000, online_cpus: 4 },
      precpu_stats: { cpu_usage: { total_usage: 1_000_000 }, system_cpu_usage: 10_000_000 },
      memory_stats: { usage: 500, limit: 1000, stats: { inactive_file: 100 } },
    });
    expect(s).toEqual({ cpuPercent: 40, memBytes: 400, memLimitBytes: 1000 });
    expect(computeStats({ cpu_stats: { cpu_usage: { total_usage: 5 }, system_cpu_usage: 9 }, precpu_stats: {}, memory_stats: { usage: 10, limit: 20, stats: { cache: 3 } } }))
      .toEqual({ cpuPercent: 0, memBytes: 7, memLimitBytes: 20 });
    expect(computeStats({ memory_stats: {} })).toBeNull();
  });
});
