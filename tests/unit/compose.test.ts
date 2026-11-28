import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CliComposeRunner, type ExecResult, type execCommand } from "@/lib/compose/cli";
import { mapComposeError } from "@/lib/compose/errors";
import { MockComposeRunner } from "@/lib/compose/mock";
import { interpolate, normalizeComposeProjectName, parseCompose, parsePorts, parseVolumes } from "@/lib/compose/parse";
import { ComposeRunError, type ComposeLogLine } from "@/lib/compose/runner";
import { createMockDocker } from "@/lib/docker/mock";

describe("parseCompose", () => {
  it("lists services, ports, volumes and interpolates env", () => {
    const res = parseCompose(
      `services:
  web:
    image: nginx:\${TAG:-1.27}
    container_name: web
    ports: ["\${PORT}:80", "127.0.0.1:8443:443/tcp", "53:53/udp", "9000"]
    volumes: [data:/data, ./conf:/etc/conf:ro, /cache]
    depends_on: [db]
  db:
    build: .
volumes:
  data:
`,
      { env: { PORT: "8080" } },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const [web, db] = res.model.services;
    expect(web.image).toBe("nginx:1.27");
    expect(web.containerName).toBe("web");
    expect(web.ports).toEqual([
      { target: 80, published: 8080, protocol: "tcp" },
      { target: 443, published: 8443, protocol: "tcp", hostIp: "127.0.0.1" },
      { target: 53, published: 53, protocol: "udp" },
      { target: 9000, protocol: "tcp" },
    ]);
    expect(web.volumes).toEqual([
      { type: "volume", source: "data", target: "/data", readOnly: false },
      { type: "bind", source: "./conf", target: "/etc/conf", readOnly: true },
      { type: "volume", target: "/cache", readOnly: false },
    ]);
    expect(db).toMatchObject({ image: null, build: true });
    expect(res.model.volumes).toEqual(["data"]);
  });

  it("rejects broken files with line numbers", () => {
    const bad = parseCompose("services:\n  web:\n    image: nginx\n   ports: [\n");
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.error.code).toBe("invalid_compose");
      expect(bad.error.line).toBeGreaterThan(0);
    }
    const noServices = parseCompose("name: x\n");
    expect(!noServices.ok && noServices.error.message).toMatch(/no services/);
    const noImage = parseCompose("services:\n  a:\n    ports: ['1:1']\n");
    expect(!noImage.ok && noImage.error).toMatchObject({ message: expect.stringMatching(/needs an image/), line: 2 });
    const undefinedVol = parseCompose("services:\n  a:\n    image: x\n    volumes: [nope:/d]\n");
    expect(!undefinedVol.ok && undefinedVol.error.message).toMatch(/not declared/);
    const badDep = parseCompose("services:\n  a:\n    image: x\n    depends_on: [b]\n");
    expect(!badDep.ok && badDep.error.message).toMatch(/depends on "b"/);
    expect(parseCompose("").ok).toBe(false);
    expect(parseCompose("- a\n- b\n").ok).toBe(false);
  });

  it("parses long-form ports/volumes (docker compose config --format json)", () => {
    expect(parsePorts([{ target: 80, published: "8080", protocol: "tcp", mode: "ingress" }])).toEqual([{ target: 80, published: 8080, protocol: "tcp" }]);
    expect(parsePorts(["3000-3001:3000-3001"])).toHaveLength(2);
    expect(parseVolumes([{ type: "bind", source: "/srv", target: "/srv", read_only: true }])).toEqual([
      { type: "bind", source: "/srv", target: "/srv", readOnly: true },
    ]);
  });

  it("interpolates like compose", () => {
    expect(interpolate("${A}-${B:-def}-${C-x}-$$-$A", { A: "1", C: "" })).toBe("1-def--$-1");
    expect(interpolate("${X:+set}", { X: "y" })).toBe("set");
    expect(normalizeComposeProjectName("My Project!!")).toBe("my-project");
    expect(normalizeComposeProjectName("__")).toBe("stack");
  });
});

describe("mapComposeError", () => {
  it("maps a missing CLI", () => {
    expect(mapComposeError("", { spawnErrorCode: "ENOENT" })).toMatchObject({
      code: "cli_missing",
      hint: "Install the Docker CLI with the compose plugin in the Home container (see Dockerfile).",
    });
    expect(mapComposeError("docker: 'compose' is not a docker command.\nSee 'docker --help'").code).toBe("compose_missing");
  });

  it("maps an unreachable daemon and permission errors", () => {
    expect(mapComposeError("Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?").code).toBe("daemon_unreachable");
    expect(
      mapComposeError("permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock: Get ...").code,
    ).toBe("daemon_permission");
  });

  it("names the busy port", () => {
    const e = mapComposeError(
      " Container web-1  Starting\nError response from daemon: driver failed programming external connectivity on endpoint web-1 (abc): Bind for 0.0.0.0:8080 failed: port is already allocated",
    );
    expect(e.code).toBe("port_in_use");
    expect(e.message).toBe("Port 8080 is already in use on the host.");
    expect(e.hint).toMatch(/port 8080/);
    expect(mapComposeError("Error starting userland proxy: listen tcp4 0.0.0.0:53: bind: address already in use").message).toMatch(/Port 53/);
  });

  it("maps image pull failures", () => {
    expect(
      mapComposeError("Error response from daemon: pull access denied for acme/private, repository does not exist or may require 'docker login': denied"),
    ).toMatchObject({ code: "image_access_denied", message: expect.stringContaining("acme/private") });
    expect(mapComposeError("Error response from daemon: manifest for nginx:9.9.9 not found: manifest unknown: manifest unknown")).toMatchObject({
      code: "image_not_found",
      message: expect.stringContaining("nginx:9.9.9"),
    });
  });

  it("extracts line info from compose config errors", () => {
    const e = mapComposeError("yaml: line 7: did not find expected key");
    expect(e).toMatchObject({ code: "invalid_compose", line: 7 });
    expect(mapComposeError("validating /srv/x/compose.yaml: services.web Additional property imag is not allowed").code).toBe("invalid_compose");
    expect(mapComposeError('service "web" refers to undefined volume data: invalid compose project').code).toBe("invalid_compose");
  });

  it("maps name conflicts and falls back to the last error line", () => {
    expect(mapComposeError('Error response from daemon: Conflict. The container name "/jellyfin" is already in use by container "abc"').code).toBe("name_conflict");
    const e = mapComposeError("something odd\nError: exploded badly", { exitCode: 3 });
    expect(e).toMatchObject({ code: "compose_failed", message: "docker compose failed: exploded badly" });
  });
});

function tmpStack(compose: string, env = ""): { composePath: string; composeProject: string } {
  const dir = mkdtempSync(path.join(tmpdir(), "home-compose-"));
  mkdirSync(dir, { recursive: true });
  const composePath = path.join(dir, "compose.yaml");
  writeFileSync(composePath, compose, "utf8");
  if (env) writeFileSync(path.join(dir, ".env"), env, "utf8");
  return { composePath, composeProject: "demoapp" };
}

describe("MockComposeRunner", () => {
  const compose = `services:
  web:
    image: nginx:\${TAG}
    ports: ["8099:80"]
    volumes: [data:/usr/share/nginx/html]
  worker:
    image: busybox:1.36
volumes:
  data:
`;

  it("validates, pulls, ups with compose labels, restarts and downs", async () => {
    const docker = createMockDocker({ dataDir: tmpdir() });
    const runner = new MockComposeRunner({ docker, stepDelayMs: 0 });
    const target = tmpStack(compose, "TAG=1.27\n");
    const logs: ComposeLogLine[] = [];
    const onLog = (l: ComposeLogLine) => logs.push(l);

    const cfg = await runner.config(target);
    expect(cfg.ok && cfg.model.services.map((s) => s.name)).toEqual(["web", "worker"]);

    await runner.up(target, { onLog });
    const containers = docker.composeProjectContainers("demoapp");
    expect(containers.map((c) => c.name).sort()).toEqual(["demoapp-web-1", "demoapp-worker-1"]);
    const web = containers.find((c) => c.composeService === "web")!;
    expect(web.image).toBe("nginx:1.27");
    expect(web.state).toBe("running");
    expect(web.labels["com.docker.compose.project"]).toBe("demoapp");
    expect(web.labels["com.docker.compose.service"]).toBe("web");
    expect(web.labels["com.docker.compose.project.config_files"]).toBe(target.composePath);
    expect(web.ports).toEqual([{ privatePort: 80, publicPort: 8099, ip: "0.0.0.0", type: "tcp" }]);
    expect(docker.hasImage("nginx:1.27")).toBe(true);
    expect((await docker.diskUsage()).volumes.map((v) => v.name)).toContain("demoapp_data");
    const text = logs.map((l) => l.text).join("\n");
    expect(text).toMatch(/web Pulling/);
    expect(text).toMatch(/Pull complete/);
    expect(text).toMatch(/Network demoapp_default {2}Created/);
    expect(text).toMatch(/Container demoapp-web-1 {2}Started/);
    for (const l of logs) expect(Number.isNaN(Date.parse(l.ts))).toBe(false);

    // Re-up recreates and removes orphans.
    writeFileSync(target.composePath, "services:\n  web:\n    image: nginx:1.27\n", "utf8");
    const logs2: string[] = [];
    await runner.up(target, { onLog: (l) => logs2.push(l.text) });
    expect(docker.composeProjectContainers("demoapp").map((c) => c.name)).toEqual(["demoapp-web-1"]);
    expect(logs2.join("\n")).toMatch(/demoapp-worker-1 {2}Removed/);
    expect(logs2.join("\n")).toMatch(/demoapp-web-1 {2}Recreated/);

    await docker.stop(docker.composeProjectContainers("demoapp")[0].id);
    await runner.restart(target);
    expect(docker.composeProjectContainers("demoapp")[0].state).toBe("running");

    await runner.down(target, { volumes: true });
    expect(docker.composeProjectContainers("demoapp")).toEqual([]);
    expect((await docker.diskUsage()).volumes.map((v) => v.name)).not.toContain("demoapp_data");
  });

  it("fails like docker on port and name conflicts and bad images", async () => {
    const docker = createMockDocker({ dataDir: tmpdir() });
    const runner = new MockComposeRunner({ docker, stepDelayMs: 0 });
    const a = tmpStack("services:\n  web:\n    image: nginx\n    ports: ['8099:80']\n");
    await runner.up(a);
    const b = { ...tmpStack("services:\n  web:\n    image: caddy\n    ports: ['8099:80']\n"), composeProject: "other" };
    await expect(runner.up(b)).rejects.toMatchObject({ code: "port_in_use", message: "Port 8099 is already in use on the host." });

    const clash = { ...tmpStack("services:\n  jf:\n    image: x\n    container_name: jellyfin\n"), composeProject: "clash" };
    await expect(runner.up(clash)).rejects.toMatchObject({ code: "name_conflict" });

    const denied = { ...tmpStack("services:\n  a:\n    image: acme/doesnotexist:1\n"), composeProject: "denied" };
    const err = await runner.pull(denied).catch((e) => e);
    expect(err).toBeInstanceOf(ComposeRunError);
    expect(err.code).toBe("image_access_denied");

    const missingTag = { ...tmpStack("services:\n  a:\n    image: nginx:does-not-exist\n"), composeProject: "tag" };
    await expect(runner.pull(missingTag)).rejects.toMatchObject({ code: "image_not_found" });

    const invalid = { ...tmpStack("services: [\n"), composeProject: "inv" };
    const cfg = await runner.config(invalid);
    expect(cfg.ok).toBe(false);
    await expect(runner.up(invalid)).rejects.toMatchObject({ code: "invalid_compose" });
    await expect(runner.up({ composeProject: "x", composePath: path.join(tmpdir(), "nope", "compose.yaml") })).rejects.toMatchObject({ code: "file_missing" });
  });

  it("stops on abort", async () => {
    const docker = createMockDocker({ dataDir: tmpdir() });
    const runner = new MockComposeRunner({ docker, stepDelayMs: 5 });
    const t = tmpStack("services:\n  a:\n    image: brand-new:1\n");
    const ac = new AbortController();
    const p = runner.up(t, { signal: ac.signal });
    setTimeout(() => ac.abort(), 12);
    await expect(p).rejects.toMatchObject({ code: "cancelled" });
  });
});

describe("CliComposeRunner", () => {
  function fakeExec(results: Partial<ExecResult>[], calls: { cmd: string; args: string[]; cwd?: string }[]): typeof execCommand {
    return async (cmd, args, opts = {}) => {
      calls.push({ cmd, args, cwd: opts.cwd });
      const r = results.shift() ?? {};
      for (const line of (r.stderr ?? "").split("\n").filter(Boolean)) opts.onLine?.("stderr", line);
      return { code: 0, stdout: "", stderr: "", timedOut: false, aborted: false, ...r };
    };
  }

  it("spawns docker compose with an args array and maps failures", async () => {
    const t = tmpStack("services:\n  web:\n    image: nginx\n");
    const calls: { cmd: string; args: string[]; cwd?: string }[] = [];
    const runner = new CliComposeRunner({
      binary: { command: "docker", prefix: ["compose"], legacy: false },
      exec: fakeExec(
        [
          { stdout: JSON.stringify({ name: "demoapp", services: { web: { image: "nginx", ports: [{ target: 80, published: "8080", protocol: "tcp" }] } } }) },
          {},
          { code: 1, stderr: "Error response from daemon: Bind for 0.0.0.0:8080 failed: port is already allocated" },
          { aborted: true, code: null },
        ],
        calls,
      ),
    });
    const cfg = await runner.config(t);
    expect(cfg.ok && cfg.model.services[0].ports).toEqual([{ target: 80, published: 8080, protocol: "tcp" }]);
    expect(calls[0].args).toEqual([
      "compose", "--ansi", "never", "-p", "demoapp", "-f", t.composePath, "--project-directory", path.dirname(t.composePath), "config", "--format", "json",
    ]);
    expect(calls[0].cwd).toBe(path.dirname(t.composePath));

    const logs: string[] = [];
    await runner.up(t, { onLog: (l) => logs.push(l.text) });
    expect(calls[1].args.slice(-3)).toEqual(["up", "-d", "--remove-orphans"]);
    expect(logs[0]).toMatch(/^\$ docker compose/);

    await expect(runner.down(t, { volumes: true })).rejects.toMatchObject({ code: "port_in_use", hint: expect.stringContaining("8080") });
    expect(calls[2].args.slice(-3)).toEqual(["down", "--volumes", "--remove-orphans"]);

    await expect(runner.pull(t)).rejects.toMatchObject({ code: "cancelled" });
  });

  it("detects a missing CLI and falls back to docker-compose", async () => {
    const { detectComposeBinary } = await import("@/lib/compose/cli");
    (globalThis as { __homeComposeBinary?: unknown }).__homeComposeBinary = undefined;
    const calls: { cmd: string; args: string[] }[] = [];
    await expect(
      detectComposeBinary(fakeExec([{ code: null, spawnErrorCode: "ENOENT" }, { code: null, spawnErrorCode: "ENOENT" }], calls)),
    ).rejects.toMatchObject({ code: "cli_missing", hint: expect.stringContaining("Dockerfile") });
    const bin = await detectComposeBinary(fakeExec([{ code: 1, stderr: "docker: 'compose' is not a docker command." }, { code: 0 }], calls));
    expect(bin).toEqual({ command: "docker-compose", prefix: [], legacy: true });
    (globalThis as { __homeComposeBinary?: unknown }).__homeComposeBinary = undefined;
  });
});
