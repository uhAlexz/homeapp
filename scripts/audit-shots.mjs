// UX audit screenshot driver. Usage:
//   node scripts/audit-shots.mjs [desktop|mobile|dialogs|all] [filter]
// Saves shots to artifacts/audit/<viewport>/<name>.png against :3100 (demo mode).
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const OUT = path.join(root, "artifacts", "audit");
const BASE = "http://localhost:3100";
const ADMIN = { username: "admin", password: "e2e-Home-Str0ng-passphrase!" };
const AUTH_DIR = path.join(root, "artifacts", "audit", ".auth");
const AUTH_FILE = path.join(AUTH_DIR, "state.json");

const stage = process.argv[2] ?? "all";
const filter = process.argv[3] ?? "";

const ROUTES = [
  ["/", "home"],
  ["/projects", "projects"],
  ["/projects/new", "project-new"],
  ["/projects/media", "project-overview"],
  ["/projects/media/containers", "project-containers"],
  ["/projects/media/domains", "project-domains"],
  ["/projects/media/environment", "project-env"],
  ["/projects/media/storage", "project-storage"],
  ["/projects/media/deployments", "project-deployments"],
  ["/projects/media/backups", "project-backups"],
  ["/projects/media/schedules", "project-schedules"],
  ["/projects/media/logs", "project-logs"],
  ["/projects/media/advanced", "project-advanced"],
  ["/projects/utilities", "project-utilities"],
  ["/projects/immich", "project-immich"],
  ["/templates", "templates"],
  ["/debloat", "debloat"],
  ["/settings", "settings"],
  ["/settings/account", "settings-account"],
  ["/settings/appearance", "settings-appearance"],
  ["/settings/integrations", "settings-integrations"],
  ["/settings/notifications", "settings-notifications"],
  ["/settings/about", "settings-about"],
  ["/modules/importers", "modules-importers"],
  ["/modules/mcp", "modules-mcp"],
  ["/modules/minecraft", "modules-minecraft"],
  ["/offline", "offline"],
  ["/nonexistent-route-xyz", "notfound"],
];

async function shot(page, dir, name, { fullPage = true, delay = 900 } = {}) {
  await page.waitForTimeout(delay);
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage, animations: "disabled" });
  console.log(`  ${dir.split(/[\\/]/).pop()}/${name}.png`);
}

async function typeInto(locator, value) {
  await locator.waitFor({ state: "attached", timeout: 20000 });
  await locator.fill(value);
}

async function clickBtn(locator, timeout = 45000) {
  await locator.waitFor({ state: "visible", timeout });
  const deadline = Date.now() + timeout;
  for (;;) {
    if (await locator.isEnabled()) break;
    if (Date.now() > deadline) throw new Error("button never enabled");
    await new Promise((r) => setTimeout(r, 250));
  }
  await locator.click();
}

async function onboard(page, dir) {
  await page.goto("/onboarding", { waitUntil: "domcontentloaded" });
  if (!page.url().includes("/onboarding")) {
    // already onboarded → login
    await page.goto("/login", { waitUntil: "domcontentloaded" });
    await shot(page, dir, "login");
    await typeInto(page.getByLabel("Username", { exact: true }), ADMIN.username);
    await typeInto(page.getByLabel("Password", { exact: true }), ADMIN.password);
    await clickBtn(page.getByRole("button", { name: "Sign in", exact: true }));
    await page.waitForURL("**/", { timeout: 30000 });
    return;
  }
  await shot(page, dir, "onboarding-1");
  await clickBtn(page.getByRole("button", { name: "Get started" }));
  await shot(page, dir, "onboarding-2");
  await typeInto(page.getByLabel("Username", { exact: true }), ADMIN.username);
  await typeInto(page.getByLabel("Password", { exact: true }), ADMIN.password);
  await typeInto(page.getByLabel("Confirm password", { exact: true }), ADMIN.password);
  await clickBtn(page.getByRole("button", { name: "Continue" }).first());
  await page.waitForURL("**/onboarding/continue", { timeout: 30000 });
  await shot(page, dir, "onboarding-3");
  await typeInto(page.getByLabel("Title", { exact: true }), "Home");
  await clickBtn(page.getByRole("button", { name: "Continue" }).first());
  await page.waitForTimeout(3000);
  await shot(page, dir, "onboarding-4");
  await clickBtn(page.getByRole("button", { name: /^Continue( anyway)?$/ }).first());
  await shot(page, dir, "onboarding-5");
  await clickBtn(page.getByTestId("onboarding-skip"));
  await shot(page, dir, "onboarding-6");
  await clickBtn(page.getByRole("button", { name: "Finish setup" }));
  await page.waitForURL("**/", { timeout: 30000 });
}

async function settle(page, url) {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
  // wait for streamed suspense to reveal
  try {
    await page.locator('div[hidden][id^="S:"]').first().waitFor({ state: "detached", timeout: 15000 });
  } catch {}
  // wait for loading skeletons to resolve
  try {
    await page.locator(".animate-pulse").first().waitFor({ state: "detached", timeout: 20000 });
    await page.waitForTimeout(400);
    await page.locator(".animate-pulse").first().waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  } catch {}
}

async function runViewport(name, viewport, opts = {}) {
  const browser = await chromium.launch();
  const context = await browser.newContext({
    baseURL: BASE,
    viewport,
    isMobile: opts.mobile ?? false,
    hasTouch: opts.mobile ?? false,
    deviceScaleFactor: opts.mobile ? 2 : 1,
    serviceWorkers: "block",
    storageState: AUTH_FILE,
  });
  const page = await context.newPage();
  const dir = path.join(OUT, name);
  console.log(`== ${name} ==`);
  for (const [url, n] of ROUTES) {
    if (filter && !n.includes(filter) && !url.includes(filter)) continue;
    try {
      await settle(page, url);
      await shot(page, dir, n);
    } catch (e) {
      console.log(`  !! ${n}: ${e.message.split("\n")[0]}`);
    }
  }
  // dynamic: first template detail
  try {
    await settle(page, "/templates");
    const link = page.locator('a[href^="/templates/"]').first();
    const href = await link.getAttribute("href");
    if (href && href !== "/templates") {
      await settle(page, href);
      await shot(page, dir, "template-detail");
    }
  } catch (e) {
    console.log(`  !! template-detail: ${e.message.split("\n")[0]}`);
  }
  // dynamic: first minecraft server
  try {
    await settle(page, "/modules/minecraft");
    const link = page.locator('a[href^="/modules/minecraft/"]').first();
    const href = await link.getAttribute("href");
    if (href) {
      for (const tab of ["", "/files", "/mods", "/backups", "/settings"]) {
        await settle(page, href + tab);
        await shot(page, dir, `minecraft${tab || "/console"}`.replace(/\//g, "-"));
      }
    }
  } catch (e) {
    console.log(`  !! minecraft detail: ${e.message.split("\n")[0]}`);
  }
  await browser.close();
}

async function setup() {
  mkdirSync(AUTH_DIR, { recursive: true });
  const browser = await chromium.launch();
  const context = await browser.newContext({ baseURL: BASE, viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
  const page = await context.newPage();
  console.log("== setup (onboarding/login) ==");
  await onboard(page, path.join(OUT, "setup"));
  await context.storageState({ path: AUTH_FILE });
  await browser.close();
}

async function dialogs() {
  const browser = await chromium.launch();
  const context = await browser.newContext({ baseURL: BASE, viewport: { width: 1440, height: 900 }, serviceWorkers: "block", storageState: AUTH_FILE });
  const page = await context.newPage();
  const dir = path.join(OUT, "dialogs");
  console.log("== dialogs ==");
  const D = (n) => shot(page, dir, n, { fullPage: false, delay: 700 });
  const key = (k) => page.keyboard.press(k);

  // home: context menu on app icon + command menu + account menu
  await settle(page, "/");
  await shot(page, dir, "home-desktop");
  await key("Control+k");
  await D("command-menu");
  await key("Escape");
  // right-click first app icon
  const appIcon = page.locator('a[href^="/projects/"]').first();
  if (await appIcon.count()) {
    await appIcon.click({ button: "right" });
    await D("app-context-menu");
    await key("Escape");
  }
  const acct = page.getByTestId("home-account");
  if (await acct.count()) {
    await acct.click();
    await D("account-menu");
    await key("Escape");
  }

  // projects page: detected group sheet
  await settle(page, "/projects");
  const detected = page.locator("text=/Detected/i").first();
  if (await detected.count()) {
    await detected.click();
    await D("detected-sheet");
    await key("Escape");
  }
  // assign containers on utilities (folder project)
  await settle(page, "/projects/utilities");
  const assign = page.getByRole("button", { name: /assign/i }).first();
  if (await assign.count()) {
    await assign.click();
    await D("assign-containers");
    await key("Escape");
  }
  // add stack dialog
  await settle(page, "/projects/media/containers");
  const addStack = page.getByRole("button", { name: /add stack/i }).first();
  if (await addStack.count()) {
    await addStack.click();
    await D("add-stack");
    // pick a source sub-option if present
    const tmpl = page.getByRole("dialog").getByText(/from template|template/i).first();
    if (await tmpl.count()) { await tmpl.click(); await D("add-stack-template"); }
    await key("Escape");
  }
  // add domain dialog
  await settle(page, "/projects/media/domains");
  const addDomain = page.getByRole("button", { name: /add domain/i }).first();
  if (await addDomain.count()) {
    await addDomain.click();
    await D("add-domain");
    await key("Escape");
  }
  // add schedule dialog
  await settle(page, "/projects/media/schedules");
  const addSched = page.getByRole("button", { name: /new schedule|add schedule|create/i }).first();
  if (await addSched.count()) {
    await addSched.click();
    await D("add-schedule");
    await key("Escape");
  }
  // debloat confirm
  await settle(page, "/debloat");
  const cb = page.locator('[role="checkbox"], input[type="checkbox"]').first();
  if (await cb.count()) {
    await cb.click();
    const clean = page.getByRole("button", { name: /clean up/i }).first();
    if (await clean.count()) { await clean.click(); await D("debloat-confirm"); await key("Escape"); }
  }
  // integration connect dialog
  await settle(page, "/settings/integrations?connect=github");
  await D("integration-github");
  await key("Escape");
  await settle(page, "/settings/integrations?connect=cloudflare");
  await D("integration-cloudflare");
  await key("Escape");
  // new project wizard
  await settle(page, "/projects/new");
  await D("wizard-1");
  const nameInput = page.getByLabel(/name/i).first();
  if (await nameInput.count()) {
    await nameInput.fill("Audit Proj");
    const next = page.getByRole("button", { name: /continue|next/i }).first();
    if (await next.count()) { await next.click(); await D("wizard-2"); }
  }
  // minecraft create
  await settle(page, "/modules/minecraft");
  const create = page.getByRole("button", { name: /new server|create/i }).first();
  if (await create.count()) { await create.click(); await D("mc-create"); await key("Escape"); }
  // notifications bell
  await settle(page, "/projects");
  const bell = page.getByRole("button", { name: /notification/i }).first();
  if (await bell.count()) { await bell.click(); await D("notifications"); await key("Escape"); }
  await browser.close();
}

if (stage === "setup" || stage === "all") await setup();
if (stage === "desktop" || stage === "all") await runViewport("desktop", { width: 1440, height: 900 });
if (stage === "mobile" || stage === "all") await runViewport("mobile", { width: 390, height: 844 }, { mobile: true });
if (stage === "dialogs" || stage === "all") await dialogs();
