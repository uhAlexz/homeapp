#!/usr/bin/env node
/**
 * `home` — machine-local admin CLI for Home.
 *
 * Works directly on the data directory's SQLite database, so it keeps working
 * even when the app is down. Authentication is filesystem access: if you can
 * read HOME_DATA_DIR, you already own the instance.
 *
 * Inside the Docker image this lives at /app/cli/home.mjs (HOME_DATA_DIR=/data);
 * the install script drops a `home` wrapper on the host that docker-execs into
 * the running container. With a plain npm install, `npm link` / `npm i -g .`
 * exposes the same command.
 */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { execFileSync } from "node:child_process";
import { randomBytes, scryptSync } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LENGTH = 64;
const SALT_LENGTH = 16;
const MIN_PASSWORD = 10;

const HERE = path.dirname(fileURLToPath(import.meta.url));

function hashPassword(password) {
  const salt = randomBytes(SALT_LENGTH);
  const hash = scryptSync(password, salt, KEY_LENGTH, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
  return ["scrypt", SCRYPT_N, SCRYPT_R, SCRYPT_P, salt.toString("base64"), hash.toString("base64")].join("$");
}

function dataDir() {
  if (process.env.HOME_DATA_DIR) return path.resolve(process.env.HOME_DATA_DIR);
  for (const candidate of ["/data", path.resolve("data")]) {
    if (fs.existsSync(path.join(candidate, "home.db"))) return candidate;
  }
  return path.resolve("data");
}

function dbPath() {
  return path.join(dataDir(), "home.db");
}

function openDb(readonly = true) {
  // Defer require so `home help` works even without better-sqlite3.
  const Database = require("better-sqlite3");
  const p = dbPath();
  if (!fs.existsSync(p)) {
    fail(`No Home database at ${p}`, "Is HOME_DATA_DIR set to the right directory?");
  }
  try {
    return new Database(p, { readonly, fileMustExist: true });
  } catch (err) {
    fail(`Couldn't open ${p}: ${err.message}`, "Is another Home process holding the database? Retry, or stop the app first.");
  }
}

function fail(message, hint) {
  console.error(`Error: ${message}`);
  if (hint) console.error(`Hint:  ${hint}`);
  process.exit(1);
}

function tableExists(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}

function count(db, table) {
  if (!tableExists(db, table)) return 0;
  return db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
}

function singleUser(db) {
  if (!tableExists(db, "users")) {
    fail("This database has no schema yet.", "Start Home once so migrations run, then try again.");
  }
  const users = db.prepare("SELECT id, username, created_at FROM users ORDER BY created_at").all();
  if (users.length === 0) fail("No admin account yet.", "Finish onboarding in the web UI first (http://localhost:3000).");
  if (users.length > 1) fail("More than one user in this database — that shouldn't happen on a single-user install.");
  return users[0];
}

function confirm(message) {
  if (!process.stdin.isTTY) fail(`${message} — run interactively or pass the required flag.`);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(`${message} Type "yes" to continue: `, (answer) => {
      rl.close();
      resolve(answer.trim() === "yes");
    });
  });
}

function promptHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = () => {};
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write("\n");
      resolve(answer);
    });
  });
}

function parseArgs(argv) {
  const flags = {};
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const [k, v] = a.slice(2).split("=", 2);
      if (v !== undefined) flags[k] = v;
      else if (argv[i + 1] && !argv[i + 1].startsWith("--")) flags[k] = argv[++i];
      else flags[k] = true;
    } else pos.push(a);
  }
  return { pos, flags };
}

async function cmdStatus() {
  const db = openDb();
  const dir = dataDir();
  const settings = tableExists(db, "instance_settings")
    ? db.prepare("SELECT title, onboarded_at FROM instance_settings WHERE id = 1").get()
    : null;
  const users = tableExists(db, "users")
    ? db.prepare("SELECT username, created_at FROM users ORDER BY created_at").all()
    : [];
  const activeSessions = tableExists(db, "sessions")
    ? db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ?").get(Date.now()).n
    : 0;

  console.log(`${settings?.title ?? "Home"} — ${process.env.npm_package_version ?? version()}`);
  console.log(`Data dir:        ${dir}`);
  console.log(`Onboarded:       ${settings?.onboarded_at ? new Date(settings.onboarded_at).toISOString() : "not yet"}`);
  console.log(`Admin user:      ${users[0]?.username ?? "—"}`);
  console.log(`Sessions live:   ${activeSessions}`);
  for (const [label, table] of [
    ["Projects", "projects"],
    ["Stacks", "stacks"],
    ["Deployments", "deployments"],
    ["Domains", "domains"],
    ["Schedules", "schedules"],
    ["Backups", "backups"],
    ["Integrations", "integrations"],
    ["Passkeys", "webauthn_credentials"],
  ]) {
    console.log(`${label.padEnd(15)}${count(db, table)}`);
  }
  const socket = process.env.DOCKER_SOCKET ?? "/var/run/docker.sock";
  console.log(`Docker socket:   ${fs.existsSync(socket) ? "present" : `missing (${socket})`}`);
  db.close();
}

async function cmdResetPassword({ pos, flags }) {
  const db = openDb(false);
  const user = singleUser(db);
  const username = pos[0];
  if (username && username !== user.username) fail(`No user named "${username}". The admin is "${user.username}".`);

  let password = flags.password;
  if (password === true) fail("--password needs a value.");
  if (!password) {
    if (process.stdin.isTTY) {
      password = await promptHidden("New password: ");
      const again = await promptHidden("Repeat it: ");
      if (password !== again) fail("Passwords didn't match.");
    } else {
      password = randomBytes(15).toString("base64url");
      console.log("Generated a random password — save it, it's shown once:");
      console.log(`    ${password}`);
    }
  }
  if (password.length < MIN_PASSWORD) fail(`Password must be at least ${MIN_PASSWORD} characters.`);

  db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashPassword(password), user.id);
  db.prepare("DELETE FROM sessions WHERE user_id = ?").run(user.id);
  console.log(`Password reset for ${user.username} — all sessions signed out.`);
  db.close();
}

async function cmdLogout() {
  const db = openDb(false);
  const n = db.prepare("DELETE FROM sessions").run().changes;
  console.log(`Signed out ${n} session${n === 1 ? "" : "s"}.`);
  db.close();
}

async function cmdPasskeysClear() {
  const db = openDb(false);
  const n = tableExists(db, "webauthn_credentials")
    ? db.prepare("DELETE FROM webauthn_credentials").run().changes
    : 0;
  console.log(`Removed ${n} passkey${n === 1 ? "" : "s"}.`);
  db.close();
}

function cmdMcpToken() {
  const token = process.env.HOME_MCP_TOKEN;
  if (!token) {
    console.log("HOME_MCP_TOKEN isn't set — MCP clients can't authenticate.");
    console.log("Set it on the container/process, then connect with:");
    console.log("    Authorization: Bearer <token>");
    return;
  }
  console.log(`HOME_MCP_TOKEN: ${token}`);
  console.log("Header:  Authorization: Bearer <token>");
}

async function cmdReset(flags) {
  if (flags["yes-i-am-sure"] !== true) {
    const okConfirm = await confirm(
      `This deletes ${dbPath()} — every account, stack, integration and setting. (${dataDir()}/secret.key and files stay.)`,
    );
    if (!okConfirm) fail("Aborted.");
  }
  for (const suffix of ["", "-wal", "-shm"]) {
    const f = `${dbPath()}${suffix}`;
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
  console.log("home.db deleted. Restart Home to get the first-run wizard again.");
}

function version() {
  for (const p of [path.join(HERE, "..", "package.json"), path.resolve("package.json")]) {
    try {
      return `v${JSON.parse(fs.readFileSync(p, "utf8")).version}`;
    } catch {}
  }
  return "(unknown)";
}

// ---------------------------------------------------------------------------
// update — pull the repo and rebuild. Must run on the HOST (the container
// can't rebuild itself); the install.sh `home` wrapper routes `update` here
// with HOME_INSTALL_DIR set.
// ---------------------------------------------------------------------------

function inContainer() {
  return fs.existsSync("/.dockerenv") || !!process.env.container;
}

function installDir() {
  for (const dir of [process.env.HOME_INSTALL_DIR, path.join(HERE, ".."), process.cwd()]) {
    if (!dir) continue;
    const d = path.resolve(dir);
    if (fs.existsSync(path.join(d, "package.json")) && fs.existsSync(path.join(d, ".git"))) return d;
  }
  return null;
}

function run(cmd, args, cwd) {
  try {
    execFileSync(cmd, args, { cwd, stdio: "inherit" });
  } catch (err) {
    fail(`\`${cmd} ${args.join(" ")}\` failed${err.status ? ` (exit ${err.status})` : ""}: ${err.message}`);
  }
}

function cmdUpdate() {
  const dir = installDir();
  if (!dir || inContainer()) {
    if (inContainer()) {
      console.log("You're inside the Home container — it can't rebuild itself.");
      console.log("Run `home update` on the host (the wrapper install.sh installed) or:");
      console.log("    cd <your install dir> && git pull && docker compose up -d --build");
    } else {
      fail(
        "Couldn't find a git checkout of Home.",
        "Run inside the installed directory, or set HOME_INSTALL_DIR=/path/to/home.",
      );
    }
    return;
  }

  const before = version();
  console.log(`Updating Home in ${dir} (currently ${before})…`);
  // install.sh clones --depth 1 and checks out FETCH_HEAD (detached), so
  // `git pull` would fail; fetch the remote's default ref and check it out.
  const ref = process.env.HOME_REF || "HEAD";
  run("git", ["fetch", "--depth", "1", "origin", ref], dir);
  run("git", ["checkout", "-q", "FETCH_HEAD"], dir);
  const after = version();

  const compose = ["compose.yaml", "compose.yml", "docker-compose.yml", "docker-compose.yaml"].find((f) =>
    fs.existsSync(path.join(dir, f)),
  );
  if (compose) {
    run("docker", ["compose", "-f", compose, "up", "-d", "--build"], dir);
    console.log(`\nHome updated ${before} → ${after} and restarted.`);
  } else {
    console.log(`\nUpdated ${before} → ${after}. No compose file here — restart Home however you run it.`);
  }
}

const HELP = `home — admin CLI for Home (single-user)

Usage: home <command>

  status                 Instance + data-dir summary
  reset-password [user]  Set a new admin password
                         --password <pw>  skip the prompt (or a random one is generated)
  logout                 Revoke every session
  passkeys clear         Remove all passkeys (recovery)
  mcp-token              Show the configured MCP bearer token
  reset                  Factory reset: delete home.db (asks to confirm)
                         --yes-i-am-sure   skip the prompt
  update                 Pull the latest code and rebuild (run on the host)
  version                Print the app version
  help                   This text

Environment: HOME_DATA_DIR (default /data in the image, ./data locally).
Runs on the data dir directly — the app doesn't need to be up, and the
user running it must be able to read HOME_DATA_DIR.
`;

const COMMANDS = {
  status: () => cmdStatus(),
  "reset-password": (a) => cmdResetPassword(a),
  logout: () => cmdLogout(),
  "sessions:clear": () => cmdLogout(),
  passkeys: (a) => {
    if (a.pos[0] === "clear") return cmdPasskeysClear();
    fail("Usage: home passkeys clear");
  },
  "mcp-token": () => cmdMcpToken(),
  reset: (a) => cmdReset(a.flags),
  update: () => cmdUpdate(),
  version: () => console.log(version()),
  help: () => console.log(HELP),
};

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") {
    console.log(HELP);
    return;
  }
  const fn = COMMANDS[cmd];
  if (!fn) fail(`Unknown command "${cmd}".`, "Run `home help`.");
  await fn(parseArgs(rest));
}

main().catch((err) => fail(err.message ?? String(err)));
