// Playwright webServer entry: wipes the e2e data dir, builds, then serves.
import { cpSync, existsSync, rmSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const dataDir = path.join(root, "data-e2e");
const nextBin = path.join(root, "node_modules", "next", "dist", "bin", "next");

rmSync(dataDir, { recursive: true, force: true });

const env = {
  ...process.env,
  HOME_DEMO_MODE: "true",
  HOME_DATA_DIR: dataDir,
};

const build = spawnSync(process.execPath, [nextBin, "build"], {
  cwd: root,
  env,
  stdio: "inherit",
});
if (build.status !== 0) {
  process.exit(build.status ?? 1);
}

// output: "standalone" needs static assets and public/ copied next to server.js.
const standalone = path.join(root, ".next", "standalone");
cpSync(path.join(root, ".next", "static"), path.join(standalone, ".next", "static"), { recursive: true });
if (existsSync(path.join(root, "public"))) {
  cpSync(path.join(root, "public"), path.join(standalone, "public"), { recursive: true });
}

const server = spawn(
  process.execPath,
  [path.join(standalone, "server.js")],
  { cwd: standalone, env: { ...env, PORT: "3100", HOSTNAME: "localhost" }, stdio: "inherit" },
);

server.on("exit", (code) => process.exit(code ?? 0));
process.on("SIGINT", () => server.kill("SIGINT"));
process.on("SIGTERM", () => server.kill("SIGTERM"));
