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
mkdirSync(SHOTS, { recursive: true });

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

async function shot(page, name) {
  const file = path.join(SHOTS, `${name}.png`);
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
  await page.fill("#login-username", USER.username);
  await page.fill("#login-password", USER.password);
  await page.getByRole("button", { name: "Sign in" }).click();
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

const browser = await chromium.launch();
try {
  await checkAssets();
  await mobileOnboardingShot(browser); // before any user exists
  await desktop(browser); // performs onboarding, then logout/login
  await mobile(browser); // logs in on a fresh context
} finally {
  await browser.close();
}

check("zero console errors", consoleErrors.length === 0, consoleErrors.slice(0, 10).join(" | "));
if (consoleErrors.length) console.log(consoleErrors.join("\n"));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
