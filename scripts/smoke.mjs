// Phase A smoke test: drives onboarding → dashboard → nav → settings →
// logout → login in Chromium at desktop + mobile sizes, checks PWA assets,
// service worker registration, and collects console errors.
// Usage: node scripts/smoke.mjs   (expects `next start -p 3100` already running
// with HOME_DATA_DIR set and HOME_DEMO_MODE=true)
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const BASE = process.env.SMOKE_BASE_URL ?? "http://localhost:3100";
const SHOTS = path.join(root, "artifacts", "screenshots", "phase-a");
const SHOTS_B1 = path.join(root, "artifacts", "screenshots", "phase-b1");
mkdirSync(SHOTS, { recursive: true });
mkdirSync(SHOTS_B1, { recursive: true });

const consoleErrors = [];
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

function watch(page, tag) {
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(`[${tag}] ${msg.text()}`);
  });
  page.on("pageerror", (err) => consoleErrors.push(`[${tag}] ${err.message}`));
}

async function shot(page, name, dir = SHOTS) {
  const file = path.join(dir, `${name}.png`);
  try {
    await page.screenshot({ path: file, fullPage: true, timeout: 60000 });
  } catch {
    await page.screenshot({ path: file, fullPage: false, timeout: 60000 });
  }
  console.log(`  screenshot ${name}.png`);
}

const USER = { username: "admin", password: "smoke-test-password-1" };

// Assumes the page is already on /onboarding (zero-user state).
async function onboardingFlow(page) {
  await page.fill("#ob-username", USER.username);
  await page.fill("#ob-password", USER.password);
  await page.fill("#ob-confirm", USER.password);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Finish setup" }).click();
  await page.waitForURL(`${BASE}/`, { timeout: 15000 });
}

async function loginFlow(page) {
  await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded" });
  // Type real keystrokes: survives a hydration race where fill()'s events are
  // dispatched before React attaches onChange handlers.
  await page.locator("#login-username").pressSequentially(USER.username, { delay: 10 });
  await page.locator("#login-password").pressSequentially(USER.password, { delay: 10 });
  const btn = page.getByRole("button", { name: "Sign in" });
  for (let i = 0; i < 60; i++) {
    if (await btn.isEnabled().catch(() => false)) break;
    await page.waitForTimeout(250);
    if (i === 30) {
      // Likely typed before hydration — retype into the now-hydrated inputs.
      await page.locator("#login-username").fill("");
      await page.locator("#login-username").pressSequentially(USER.username, { delay: 10 });
      await page.locator("#login-password").fill("");
      await page.locator("#login-password").pressSequentially(USER.password, { delay: 10 });
    }
  }
  await btn.click({ timeout: 15000 });
  await page.waitForURL(`${BASE}/`, { timeout: 15000 });
}

async function checkAssets() {
  const cases = [
    ["/manifest.webmanifest", "manifest"],
    ["/icons/180", "image/png"],
    ["/icons/192", "image/png"],
    ["/icons/512", "image/png"],
    ["/icons/maskable", "image/png"],
    ["/sw.js", "javascript"],
    ["/offline", "text/html"],
  ];
  for (const [url, typeHint] of cases) {
    try {
      const res = await fetch(`${BASE}${url}`, { redirect: "manual" });
      const ct = res.headers.get("content-type") ?? "";
      check(`GET ${url}`, res.status === 200 && ct.includes(typeHint), `${res.status} ${ct}`);
    } catch (err) {
      check(`GET ${url}`, false, String(err));
    }
  }
}

async function desktop(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  watch(page, "desktop");

  // --- onboarding (fresh DB: zero users) ---
  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  await page.waitForURL("**/onboarding**", { timeout: 15000 });
  await shot(page, "onboarding-desktop");
  await onboardingFlow(page);
  await page.getByRole("heading", { name: "Home" }).waitFor({ timeout: 15000 });
  await shot(page, "dashboard-desktop");

  // --- nav sweep ---
  for (const [path, name] of [
    ["/projects", "Projects"],
    ["/debloat", "Debloat"],
    ["/settings", "Settings"],
    ["/modules/cloudflare", "Cloudflare"],
  ]) {
    await page.goto(`${BASE}${path}`, { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name, exact: true }).first().waitFor({ timeout: 15000 });
  }

  // --- settings save ---
  await page.goto(`${BASE}/settings`, { waitUntil: "domcontentloaded" });
  await page.fill("#set-title", "Smoke Manor");
  await page.getByRole("button", { name: "Save branding" }).click();
  await page.getByText("Settings saved").waitFor({ timeout: 10000 });
  await page.reload({ waitUntil: "domcontentloaded" });
  const titleVal = await page.inputValue("#set-title");
  check("settings title persists", titleVal === "Smoke Manor", `value=${titleVal}`);
  await shot(page, "settings-desktop");

  // dashboard shows new title
  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Smoke Manor" }).waitFor({ timeout: 15000 });

  // --- coming soon page ---
  await page.goto(`${BASE}/modules/cloudflare`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Cloudflare" }).waitFor({ timeout: 15000 });
  await page.locator('[data-slot="badge"]', { hasText: "Coming soon" }).waitFor({ timeout: 15000 });
  await shot(page, "coming-soon-desktop");

  // --- logout ---
  await page.getByRole("button", { name: /signed in/i }).click();
  await page.getByRole("menuitem", { name: /sign out/i }).click();
  await page.waitForURL("**/login**", { timeout: 15000 });
  await shot(page, "login-desktop");

  // --- login again ---
  await loginFlow(page);
  await page.getByRole("heading", { name: "Smoke Manor" }).waitFor({ timeout: 15000 });

  // --- service worker ---
  const swState = await page.evaluate(async () => {
    if (!("serviceWorker" in navigator)) return "unsupported";
    const reg = await navigator.serviceWorker.ready;
    return { state: reg.active?.state ?? "none", controlled: !!navigator.serviceWorker.controller };
  });
  check("service worker active", swState.state === "activated" || swState.state === "activating", JSON.stringify(swState));
  await page.reload({ waitUntil: "domcontentloaded" });
  const controlled = await page.evaluate(() => !!navigator.serviceWorker.controller);
  check("service worker controls page", controlled === true);

  await ctx.close();
}

async function mobileOnboardingShot(browser) {
  // Must run while the database still has zero users.
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 3,
  });
  const page = await ctx.newPage();
  watch(page, "mobile-onboarding");
  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  await page.waitForURL("**/onboarding**", { timeout: 15000 });
  await shot(page, "onboarding-mobile");
  await ctx.close();
}

async function mobile(browser) {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 3,
  });
  const page = await ctx.newPage();
  watch(page, "mobile");

  // Fresh context has no session: capture the login screen, then sign in.
  await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded" });
  await shot(page, "login-mobile");
  await loginFlow(page);
  await page.getByRole("heading", { name: "Smoke Manor" }).waitFor({ timeout: 15000 });
  await shot(page, "dashboard-mobile");

  await page.goto(`${BASE}/settings`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Settings" }).first().waitFor({ timeout: 15000 });
  await shot(page, "settings-mobile");

  await page.goto(`${BASE}/modules/cloudflare`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Cloudflare" }).waitFor({ timeout: 15000 });
  await page.locator('[data-slot="badge"]', { hasText: "Coming soon" }).waitFor({ timeout: 15000 });
  await shot(page, "coming-soon-mobile");

  await ctx.close();
}

// ---------------------------------------------------------------------------
// Phase B1: projects organizer + debloat cleanup
// ---------------------------------------------------------------------------

async function noHOverflow(page, tag) {
  const dims = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    iw: window.innerWidth,
  }));
  check(`${tag} no horizontal overflow`, dims.sw <= dims.iw + 1, `scrollWidth=${dims.sw} innerWidth=${dims.iw}`);
}

async function openMediaSheet(page, tag) {
  const card = page.locator('[data-testid^="project-card-"]').filter({ hasText: "Media" }).first();
  await card.waitFor({ timeout: 20000 });
  await card.getByRole("button", { name: "Details" }).click();
  await page.locator('[data-testid="project-detail-sheet"]').waitFor({ timeout: 10000 });
  await noHOverflow(page, `${tag} detail sheet`);
  const openKey = new URL(page.url()).searchParams.get("open");
  check(`${tag} detail sheet opens via ?open=`, !!openKey, openKey ?? "missing");
  return openKey;
}

async function b1ProjectsFlow(page, tag, { editEnv }) {
  // Dashboard tiles
  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid^="project-tile-"]').first().waitFor({ timeout: 25000 });
  const tiles = await page.locator('[data-testid^="project-tile-"]').count();
  check(`${tag} dashboard project tiles`, tiles > 0, `${tiles} tiles`);
  await shot(page, `dashboard-b1-${tag}`, SHOTS_B1);
  await noHOverflow(page, `${tag} dashboard`);

  // Projects grid
  await page.goto(`${BASE}/projects`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid^="project-card-"]').first().waitFor({ timeout: 25000 });
  const cards = await page.locator('[data-testid^="project-card-"]').count();
  check(`${tag} project cards render`, cards >= 4, `${cards} cards`);
  await shot(page, `projects-${tag}`, SHOTS_B1);
  await noHOverflow(page, `${tag} projects`);

  // Detail sheet → Logs tab
  const openKey = await openMediaSheet(page, tag);
  await page.getByRole("tab", { name: "Logs" }).click();
  const viewer = page.locator('[data-testid="logs-viewer"]');
  await viewer.waitFor({ timeout: 10000 });
  await page.waitForTimeout(2500); // let follow-poll deliver lines
  const logsText = (await viewer.innerText().catch(() => "")).trim();
  check(`${tag} logs viewer shows content`, logsText.length > 0, `${logsText.length} chars`);
  await shot(page, `detail-logs-${tag}`, SHOTS_B1);

  // Environment tab
  await page.getByRole("tab", { name: "Environment" }).click();
  await page.locator('[data-testid="env-save"]').waitFor({ timeout: 15000 });
  await shot(page, `env-${tag}`, SHOTS_B1);

  if (editEnv) {
    const row = page.locator('[data-testid^="env-row-"]').first();
    const valInput = row.locator("input").nth(1);
    await valInput.fill("b1-smoke-4242");
    await page.locator('[data-testid="env-save"]').click();
    await page.waitForTimeout(1500);
    // reload + reopen sheet, verify persisted
    await page.goto(`${BASE}/projects?open=${openKey}`, { waitUntil: "domcontentloaded" });
    await page.locator('[data-testid="project-detail-sheet"]').waitFor({ timeout: 10000 });
    await page.getByRole("tab", { name: "Environment" }).click();
    await page.locator('[data-testid="env-save"]').waitFor({ timeout: 15000 });
    const persisted = await page
      .locator('[data-testid^="env-row-"]')
      .first()
      .locator("input")
      .nth(1)
      .inputValue();
    check("env edit persists after reload", persisted === "b1-smoke-4242", persisted);
    await page.keyboard.press("Escape");
  }
}

async function waitBtnEnabled(loc) {
  for (let i = 0; i < 80; i++) {
    if (await loc.isEnabled().catch(() => false)) return true;
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

async function b1GroupActions(page, tag) {
  await page.goto(`${BASE}/projects`, { waitUntil: "domcontentloaded" });
  const card = page.locator('[data-testid^="project-card-"]').filter({ hasText: "Media" }).first();
  await card.waitFor({ timeout: 20000 });
  const stopBtn = card.locator('[data-testid^="project-action-stop-"]');
  const startBtn = card.locator('[data-testid^="project-action-start-"]');
  if (!(await stopBtn.isEnabled())) {
    check(`${tag} group stop applies`, false, "stop button not enabled initially");
    return;
  }
  await stopBtn.click();
  await new Promise((r) => setTimeout(r, 1200)); // let pending disable settle
  check(`${tag} group stop applies`, await waitBtnEnabled(startBtn), "start enabled after stop");
  await startBtn.click();
  await new Promise((r) => setTimeout(r, 1200));
  check(`${tag} group start applies`, await waitBtnEnabled(stopBtn), "stop enabled after start");
}

async function b1Debloat(page, tag) {
  await page.goto(`${BASE}/debloat`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid="debloat-total"]').waitFor({ timeout: 40000 });
  await shot(page, `debloat-before-${tag}`, SHOTS_B1);

  // Toggle the first item's checkbox (uncheck if selected, else select it so
  // cleanup stays enabled on a second run).
  const item = page.locator('[data-testid^="debloat-item-"]').first();
  const cb = item.getByRole("checkbox").first();
  if (await cb.count()) {
    await cb.click();
    await page.waitForTimeout(300);
  }
  await page.locator('[data-testid="debloat-cleanup-button"]').click();
  await page.locator('[data-testid="debloat-confirm-button"]').click();
  await page.waitForTimeout(4000); // cleanup + history refresh
  await shot(page, `debloat-after-${tag}`, SHOTS_B1);
  const histItems = await page.locator('[data-testid="debloat-history"] li').count();
  check(`${tag} debloat cleanup + history`, histItems > 0, `${histItems} history entries`);
}

async function b1Desktop(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  watch(page, "b1-desktop");
  await loginFlow(page);
  await page.getByRole("heading", { name: "Smoke Manor" }).waitFor({ timeout: 15000 });
  await b1ProjectsFlow(page, "desktop", { editEnv: true });
  await b1GroupActions(page, "desktop");
  await b1Debloat(page, "desktop");
  await ctx.close();
}

async function b1Mobile(browser) {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 3,
  });
  const page = await ctx.newPage();
  watch(page, "b1-mobile");
  await loginFlow(page);
  await page.getByRole("heading", { name: "Smoke Manor" }).waitFor({ timeout: 15000 });
  await b1ProjectsFlow(page, "mobile", { editEnv: false });
  await b1Debloat(page, "mobile");
  await ctx.close();
}

const browser = await chromium.launch();
try {
  await checkAssets();
  await mobileOnboardingShot(browser); // before any user exists
  await desktop(browser); // performs onboarding, then logout/login
  await mobile(browser); // logs in on a fresh context
  await b1Mobile(browser); // cleanup first so desktop still has items to clean
  await b1Desktop(browser);
} finally {
  await browser.close();
}

check("zero console errors", consoleErrors.length === 0, consoleErrors.slice(0, 10).join(" | "));
if (consoleErrors.length) console.log(consoleErrors.join("\n"));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
