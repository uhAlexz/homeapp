// Smoke test (Platform v3): drives onboarding v2 (six steps) → Home → management pages →
// settings → logout → login in Chromium at desktop + mobile sizes, then the
// projects list → project page tabs and a debloat cleanup; checks PWA assets, service worker
// registration, and collects console errors.
//
// Onboarding (desktop: all six steps; mobile: steps 1–2 before any admin exists, then 3–6 by
// resuming /onboarding/continue once signed in) and the mobile debloat before / confirm / after
// screens are written to artifacts/screenshots/v3/ as <project>-<page>.png next to the
// Playwright suite's screenshots; the rest goes to artifacts/screenshots/v3/smoke/.
//
// Usage: node scripts/smoke.mjs   (expects the app already serving on :3100
// with a FRESH HOME_DATA_DIR and HOME_DEMO_MODE=true, e.g. scripts/e2e-server.mjs)
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const BASE = process.env.SMOKE_BASE_URL ?? "http://localhost:3100";
const V2 = path.join(root, "artifacts", "screenshots", "v3");
const SHOTS = path.join(V2, "smoke");
mkdirSync(SHOTS, { recursive: true });
const DESKTOP = "desktop-chromium";
const MOBILE = "mobile-chromium";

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

/**
 * Full-page screenshot. The viewport is temporarily grown to fit all content
 * (document or the desktop management panel, which scrolls internally) so fixed
 * layers like the wallpaper and the dock render where they would on a tall screen.
 */
async function shot(page, name, dir = SHOTS) {
  const file = path.join(dir, `${name}.png`);
  const original = page.viewportSize();
  const extra = await page
    .evaluate(() => {
      // Overlays (sheets, dialogs, the command menu) are captured as the user sees them.
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return 0;
      const doc = document.documentElement;
      let grow = Math.max(0, doc.scrollHeight - window.innerHeight);
      const panel = document.querySelector('[data-testid="app-content"]');
      if (panel) grow = Math.max(grow, panel.scrollHeight - panel.clientHeight);
      return grow;
    })
    .catch(() => 0);
  try {
    if (original && extra > 0) {
      await page.setViewportSize({ width: original.width, height: Math.min(original.height + extra, 8000) });
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    }
    await page.screenshot({ path: file, timeout: 60000 });
  } finally {
    if (original && extra > 0) await page.setViewportSize(original);
  }
  console.log(`  screenshot ${path.relative(V2, file)}`);
}

const USER = { username: "admin", password: "smoke-test-password-1" };

const MOBILE_CONTEXT = {
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 3,
};

/** Waits until React has hydrated the element (it attaches `__reactProps$*` to owned nodes). */
async function waitForHydration(locator, timeout = 20000) {
  await locator.waitFor({ state: "attached", timeout });
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const ok = await locator
      .evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps$")))
      .catch(() => false);
    if (ok) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("element never hydrated");
}

/**
 * Lets the service worker install and take control before the flow starts, so
 * every later page load in this context is served through it (the first install
 * is not an "update", so sw-register.tsx shows no toast).
 */
async function primeServiceWorker(page) {
  await page.goto(`${BASE}/offline`, { waitUntil: "load" });
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const controlled = await page
      .evaluate(() => !!navigator.serviceWorker && navigator.serviceWorker.controller !== null)
      .catch(() => false);
    if (controlled) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  await page.waitForLoadState("load");
}

async function noHOverflow(page, tag) {
  const dims = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    iw: window.innerWidth,
  }));
  check(`${tag} no horizontal overflow`, dims.sw <= dims.iw + 1, `scrollWidth=${dims.sw} innerWidth=${dims.iw}`);
}

/** The instance title is the (visually hidden) h1 on Home and the visible h1 on login. */
async function waitForTitle(page, title) {
  await page.getByRole("heading", { name: title, exact: true, level: 1 }).waitFor({ state: "attached", timeout: 15000 });
}

/**
 * Walks onboarding v2 on /onboarding (zero-user state), capturing every step as
 * v3/<project>-onboarding-step<N>.png. `createAdmin: false` stops on the account step with the
 * form filled in (nothing is submitted, so the desktop run still sees a zero-user database).
 */
async function onboardingFlow(page, project, { createAdmin = true } = {}) {
  const start = page.getByRole("button", { name: "Get started" });
  await waitForHydration(start);
  await shot(page, `${project}-onboarding-step1`, V2);
  await noHOverflow(page, `${project} onboarding welcome`);
  await start.click();
  const username = page.locator("#ob-username");
  await waitForHydration(username);
  await username.fill(USER.username);
  await page.fill("#ob-password", USER.password);
  await page.fill("#ob-confirm", USER.password);
  await shot(page, `${project}-onboarding-step2`, V2);
  await noHOverflow(page, `${project} onboarding account`);
  if (!createAdmin) return;
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL("**/onboarding/continue", { timeout: 15000 });
  await onboardingRest(page, project);
}

/** Steps 3–6 (the admin exists): Make it yours → Docker → Connect services → Quick tour → Finish. */
async function onboardingRest(page, project) {
  await page.locator("#ob-title").waitFor({ timeout: 15000 });
  await shot(page, `${project}-onboarding-step3`, V2);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.locator('[data-testid="onboarding-step-4"]').getByText("Demo mode", { exact: false }).waitFor({ timeout: 15000 });
  await shot(page, `${project}-onboarding-step4`, V2);
  await page.getByRole("button", { name: /^Continue( anyway)?$/ }).click();
  await page.locator('[data-testid="onboarding-step-5"]').waitFor({ timeout: 10000 });
  await shot(page, `${project}-onboarding-step5`, V2);
  await page.getByTestId("onboarding-skip").click();
  const finishBtn = page.getByRole("button", { name: "Finish setup" });
  await finishBtn.waitFor({ timeout: 10000 });
  await shot(page, `${project}-onboarding-step6`, V2);
  await noHOverflow(page, `${project} onboarding tour`);
  await finishBtn.click();
  await page.waitForURL(`${BASE}/`, { timeout: 15000 });
}

async function loginFlow(page) {
  await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded" });
  // Type real keystrokes: survives a hydration race where fill()'s events are
  // dispatched before React attaches onChange handlers.
  await page.locator("#login-username").pressSequentially(USER.username, { delay: 10 });
  await page.locator("#login-password").pressSequentially(USER.password, { delay: 10 });
  const btn = page.getByRole("button", { name: "Sign in", exact: true });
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

async function comingSoon(page) {
  await page.goto(`${BASE}/modules/cloudflare`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Cloudflare", level: 1 }).waitFor({ timeout: 15000 });
  await page
    .getByTestId("module-coming-soon")
    .locator('[data-slot="badge"]', { hasText: "Coming soon" })
    .waitFor({ timeout: 15000 });
}

async function desktop(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  watch(page, "desktop");
  await primeServiceWorker(page);

  // --- onboarding (fresh DB: zero users) ---
  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  await page.waitForURL("**/onboarding**", { timeout: 15000 });
  await onboardingFlow(page, DESKTOP);
  await waitForTitle(page, "Home");
  await page.getByTestId("dock").waitFor({ timeout: 15000 });
  check("Home has no sidebar", (await page.getByTestId("account-menu").count()) === 0);
  await shot(page, "home-desktop");

  // --- nav sweep (management shell: sidebar + top bar) ---
  for (const [p, name] of [
    ["/projects", "Projects"],
    ["/templates", "Templates"],
    ["/debloat", "Debloat"],
    ["/settings", "Settings"],
    ["/settings/appearance", "Appearance"],
    ["/settings/integrations", "Integrations"],
    ["/settings/account", "Account"],
    ["/settings/about", "About"],
    ["/modules/cloudflare", "Cloudflare"],
  ]) {
    await page.goto(`${BASE}${p}`, { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name, exact: true, level: 1 }).waitFor({ timeout: 15000 });
    check(`${p} renders in the sidebar shell`, await page.getByTestId("account-menu").isVisible());
  }

  // --- settings save ---
  await page.goto(`${BASE}/settings`, { waitUntil: "domcontentloaded" });
  await waitForHydration(page.locator("#set-title"));
  await page.fill("#set-title", "Smoke Manor");
  await page.getByRole("button", { name: "Save identity" }).click();
  await page.getByText("Settings saved").waitFor({ timeout: 10000 });
  await page.reload({ waitUntil: "domcontentloaded" });
  const titleVal = await page.inputValue("#set-title");
  check("settings title persists", titleVal === "Smoke Manor", `value=${titleVal}`);
  await shot(page, "settings-desktop");

  // Home shows the new title
  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  await waitForTitle(page, "Smoke Manor");

  // --- coming soon page ---
  await comingSoon(page);
  await shot(page, "coming-soon-desktop");

  // --- logout (sidebar account menu) ---
  const account = page.getByTestId("account-menu");
  await waitForHydration(account);
  await account.click();
  await page.getByTestId("sign-out").click();
  await page.waitForURL("**/login**", { timeout: 15000 });
  await waitForTitle(page, "Smoke Manor");
  await shot(page, "login-desktop");

  // --- login again ---
  await loginFlow(page);
  await waitForTitle(page, "Smoke Manor");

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

  // --- sign out from Home (account button) ---
  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  const homeAccount = page.getByTestId("home-account");
  await waitForHydration(homeAccount);
  await homeAccount.click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await page.waitForURL("**/login**", { timeout: 15000 });
  check("sign out from Home", true);

  await ctx.close();
}

async function mobileOnboardingShots(browser) {
  // Must run while the database still has zero users; fills the account step but never submits it.
  const ctx = await browser.newContext(MOBILE_CONTEXT);
  const page = await ctx.newPage();
  watch(page, "mobile-onboarding");
  await primeServiceWorker(page);
  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  await page.waitForURL("**/onboarding**", { timeout: 15000 });
  await onboardingFlow(page, MOBILE, { createAdmin: false });
  await ctx.close();
}

async function mobile(browser) {
  const ctx = await browser.newContext(MOBILE_CONTEXT);
  const page = await ctx.newPage();
  watch(page, "mobile");
  await primeServiceWorker(page);

  // Fresh context has no session: capture the login screen, then sign in.
  await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded" });
  await waitForTitle(page, "Smoke Manor");
  await shot(page, "login-mobile");
  await noHOverflow(page, "mobile login");
  await loginFlow(page);
  await waitForTitle(page, "Smoke Manor");
  await page.getByTestId("dock").waitFor({ timeout: 15000 });
  await shot(page, "home-mobile");
  await noHOverflow(page, "mobile home");

  // Onboarding steps 3–6 on mobile: resume /onboarding/continue like a reload after the account step.
  await page.evaluate(() => window.sessionStorage.setItem("home.onboarding.v2", JSON.stringify({ step: 2 })));
  await page.goto(`${BASE}/onboarding/continue`, { waitUntil: "domcontentloaded" });
  await onboardingRest(page, MOBILE);
  check("mobile onboarding resume finishes on Home", new URL(page.url()).pathname === "/");

  await page.goto(`${BASE}/settings`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Settings", level: 1 }).waitFor({ timeout: 15000 });
  await page.getByTestId("dock").waitFor({ timeout: 15000 });
  await shot(page, "settings-mobile");
  await noHOverflow(page, "mobile settings");

  await comingSoon(page);
  await shot(page, "coming-soon-mobile");
  await noHOverflow(page, "mobile coming soon");

  // --- logout via the sidebar sheet (top bar trigger) ---
  const trigger = page.getByTestId("topbar").getByRole("button", { name: "Toggle Sidebar" });
  await waitForHydration(trigger);
  await trigger.click();
  const sheet = page.getByRole("dialog", { name: "Sidebar" });
  await sheet.waitFor({ timeout: 10000 });
  await sheet.getByTestId("account-menu").click();
  await page.getByTestId("sign-out").click();
  await page.waitForURL("**/login**", { timeout: 15000 });
  check("mobile sign out via the sidebar sheet", true);

  await ctx.close();
}

// ---------------------------------------------------------------------------
// Projects organizer + debloat cleanup
// ---------------------------------------------------------------------------

async function openMediaPage(page, tag) {
  const card = page.locator('[data-testid^="project-card-"]').filter({ hasText: "Media" }).first();
  await card.waitFor({ timeout: 20000 });
  const details = card.getByRole("link", { name: "Details" });
  await waitForHydration(details);
  await details.click();
  await page.waitForURL(`${BASE}/projects/media`, { timeout: 15000 });
  await page.locator('[data-testid="project-overview"]').waitFor({ timeout: 15000 });
  await noHOverflow(page, `${tag} project page`);
  check(`${tag} Details opens /projects/media`, true);
}

async function openTab(page, id) {
  const tab = page.getByTestId(`project-tab-${id}`);
  await waitForHydration(tab);
  await tab.click();
}

async function projectsFlow(page, tag, { editEnv }) {
  // Home app grid
  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid^="project-tile-"]').first().waitFor({ timeout: 25000 });
  const tiles = await page.locator('[data-testid^="project-tile-"]').count();
  check(`${tag} home app tiles`, tiles > 0, `${tiles} tiles`);
  await shot(page, `home-apps-${tag}`);
  await noHOverflow(page, `${tag} home`);

  // Projects grid
  await page.goto(`${BASE}/projects`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid^="project-card-"]').first().waitFor({ timeout: 25000 });
  const cards = await page.locator('[data-testid^="project-card-"]').count();
  check(`${tag} project cards render`, cards >= 4, `${cards} cards`);
  await shot(page, `projects-${tag}`);
  await noHOverflow(page, `${tag} projects`);

  // Project page → Logs tab
  await openMediaPage(page, tag);
  await shot(page, `project-overview-${tag}`);
  await openTab(page, "logs");
  const viewer = page.locator('[data-testid="logs-viewer"]');
  await viewer.waitFor({ timeout: 15000 });
  await page.waitForTimeout(2500); // let follow-poll deliver lines
  const logsText = (await viewer.innerText().catch(() => "")).trim();
  check(`${tag} logs viewer shows content`, logsText.length > 0, `${logsText.length} chars`);
  await shot(page, `project-logs-${tag}`);

  // Environment tab
  await openTab(page, "environment");
  await page.locator('[data-testid="project-env-save"]').waitFor({ timeout: 15000 });
  await shot(page, `project-env-${tag}`);
  await noHOverflow(page, `${tag} environment`);

  if (editEnv) {
    const value = () => page.locator('[data-testid="project-env-row-TZ"]').getByLabel(/^Variable \d+ value$/);
    const original = await value().inputValue();
    await value().fill("Europe/Smoke");
    await page.locator('[data-testid="project-env-save"]').click();
    await page.getByText("Environment saved").first().waitFor({ timeout: 10000 });
    // Reload the tab URL and verify it persisted, then put the seed value back.
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator('[data-testid="project-env-save"]').waitFor({ timeout: 15000 });
    await waitForHydration(value());
    const persisted = await value().inputValue();
    check("env edit persists after reload", persisted === "Europe/Smoke", persisted);
    await value().fill(original);
    await page.locator('[data-testid="project-env-save"]').click();
    await page.getByText("Environment saved").first().waitFor({ timeout: 10000 });
  }

  // Remaining tabs render without overflow.
  for (const [id, ready] of [
    ["storage", "storage-totals"],
    ["deployments", "project-deployments"],
    ["advanced", "compose-validation"],
  ]) {
    await openTab(page, id);
    await page.waitForURL(`${BASE}/projects/media/${id}`, { timeout: 15000 });
    await page.locator(`[data-testid="${ready}"]`).waitFor({ timeout: 15000 });
    await noHOverflow(page, `${tag} ${id}`);
  }
}

async function waitBtnEnabled(loc) {
  for (let i = 0; i < 80; i++) {
    if (await loc.isEnabled().catch(() => false)) return true;
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

async function groupActions(page, tag) {
  await page.goto(`${BASE}/projects`, { waitUntil: "domcontentloaded" });
  const card = page.locator('[data-testid^="project-card-"]').filter({ hasText: "Media" }).first();
  await card.waitFor({ timeout: 20000 });
  const stopBtn = card.locator('[data-testid^="project-action-stop-"]');
  const startBtn = card.locator('[data-testid^="project-action-start-"]');
  await waitForHydration(stopBtn);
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

async function debloat(page, tag, { v2Project } = {}) {
  // Mobile debloat screens go to v2/ (the Playwright suite only cleans up on desktop).
  const name = (base) => (v2Project ? [`${v2Project}-${base}`, V2] : [`${base}-${tag}`, SHOTS]);
  await page.goto(`${BASE}/debloat`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid="debloat-total"]').waitFor({ timeout: 40000 });
  await page
    .getByTestId("debloat-history")
    .getByText("No cleanups yet", { exact: false })
    .or(page.getByTestId("debloat-history-row").first())
    .waitFor({ timeout: 20000 });

  // Toggle the first item's checkbox (uncheck if selected, else select it so
  // cleanup stays enabled on a second run).
  const item = page.locator('[data-testid^="debloat-item-"]').first();
  const cb = item.getByRole("checkbox").first();
  if (await cb.count()) {
    await waitForHydration(cb);
    await cb.click();
    await page.waitForTimeout(300);
  }
  await shot(page, ...name("debloat-before"));
  await noHOverflow(page, `${tag} debloat`);

  await page.getByTestId("debloat-cleanup-button").click();
  const confirmBtn = page.getByTestId("debloat-confirm-button");
  await confirmBtn.waitFor({ timeout: 10000 });
  await page.waitForTimeout(400); // let the dialog finish animating in
  await shot(page, ...name("debloat-confirm"));
  await confirmBtn.click();
  await page.getByTestId("debloat-result").waitFor({ timeout: 20000 });
  await page.getByTestId("debloat-history-row").first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(500); // toast + rescan settle
  await shot(page, ...name("debloat-after"));
  await noHOverflow(page, `${tag} debloat after cleanup`);
  const histItems = await page.getByTestId("debloat-history-row").count();
  check(`${tag} debloat cleanup + history`, histItems > 0, `${histItems} history entries`);
}

async function organizerDesktop(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  watch(page, "organizer-desktop");
  await primeServiceWorker(page);
  await loginFlow(page);
  await waitForTitle(page, "Smoke Manor");
  await projectsFlow(page, "desktop", { editEnv: true });
  await groupActions(page, "desktop");
  await debloat(page, "desktop");
  await ctx.close();
}

async function organizerMobile(browser) {
  const ctx = await browser.newContext(MOBILE_CONTEXT);
  const page = await ctx.newPage();
  watch(page, "organizer-mobile");
  await primeServiceWorker(page);
  await loginFlow(page);
  await waitForTitle(page, "Smoke Manor");
  await projectsFlow(page, "mobile", { editEnv: false });
  await debloat(page, "mobile", { v2Project: MOBILE });
  await ctx.close();
}

const browser = await chromium.launch();
try {
  await checkAssets();
  await mobileOnboardingShots(browser); // before any user exists
  await desktop(browser); // performs onboarding, then logout/login
  await mobile(browser); // logs in on a fresh context
  await organizerMobile(browser); // cleanup first so desktop still has items to clean
  await organizerDesktop(browser);
} catch (err) {
  check("smoke run completed", false, err instanceof Error ? err.message.split("\n")[0] : String(err));
} finally {
  await browser.close();
}

check("zero console errors", consoleErrors.length === 0, consoleErrors.slice(0, 10).join(" | "));
if (consoleErrors.length) console.log(consoleErrors.join("\n"));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
