// Playwright webServer entry: wipes the e2e data dir, builds, then serves.
import { rmSync } from "node:fs";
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
  HOME_DATA_DIR: "./data-e2e",
};

const build = spawnSync(process.execPath, [nextBin, "build"], {
  cwd: root,
  env,
  stdio: "inherit",
});
if (build.status !== 0) {
  process.exit(build.status ?? 1);
}

const server = spawn(process.execPath, [nextBin, "start", "-p", "3100"], {
  cwd: root,
  env,
  stdio: "inherit",
});

server.on("exit", (code) => process.exit(code ?? 0));
process.on("SIGINT", () => server.kill("SIGINT"));
process.on("SIGTERM", () => server.kill("SIGTERM"));
