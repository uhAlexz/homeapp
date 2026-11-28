// Shared helpers for the Home e2e suite. Not a spec file (no .spec/.test
// suffix), so Playwright never collects it as tests.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, type Locator, type Page, type TestInfo } from "@playwright/test";

export const ADMIN = {
  username: "admin",
  password: "e2e-Home-Str0ng-passphrase!",
} as const;

/** Instance title set during onboarding; every dashboard h1 shows it. */
export const INSTANCE_TITLE = "Home";

export const DESKTOP_PROJECT = "desktop-chromium";
export const MOBILE_PROJECT = "mobile-chromium";

export const AUTH_FILE = path.resolve(__dirname, ".auth", "admin.json");
export const SCREENSHOT_DIR = path.resolve(__dirname, "..", "..", "artifacts", "screenshots", "v3");

export function isDesktop(testInfo: TestInfo): boolean {
  return testInfo.project.name === DESKTOP_PROJECT;
}

export function isMobile(testInfo: TestInfo): boolean {
  return testInfo.project.name === MOBILE_PROJECT;
}

/**
 * Waits until React has hydrated the element (React attaches `__reactProps$*`
 * to every DOM node it owns). Typing/clicking before that is the
 * hydration race scripts/smoke.mjs works around with retyping.
 */
export async function waitForHydration(locator: Locator, timeout = 20_000): Promise<void> {
  await locator.waitFor({ state: "attached", timeout });
  await expect
    .poll(
      () =>
        locator
          .evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps$")))
          .catch(() => false),
      { timeout, message: "element never hydrated" },
    )
    .toBe(true);
}

/** Hydration-safe fill: waits for React, fills, and verifies the value stuck. */
export async function typeInto(locator: Locator, value: string): Promise<void> {
  await waitForHydration(locator);
  await locator.fill(value);
  await expect(locator).toHaveValue(value);
}

/** Path-only URL matcher, e.g. `await expect(page).toHaveURL(pathIs("/login"))`. */
export function pathIs(pathname: string): (url: URL) => boolean {
  return (url: URL) => url.pathname === pathname;
}

export async function loginViaUi(
  page: Page,
  creds: { username: string; password: string } = ADMIN,
): Promise<void> {
  await page.goto("/login", { waitUntil: "domcontentloaded" });
  await submitLoginForm(page, creds);
}

/** Fills and submits the sign-in form on the current /login page (keeps its ?next=). */
export async function submitLoginForm(
  page: Page,
  creds: { username: string; password: string } = ADMIN,
): Promise<void> {
  const username = page.getByLabel("Username", { exact: true });
  const password = page.getByLabel("Password", { exact: true });
  const submit = page.getByRole("button", { name: "Sign in", exact: true });
  // Same hardening as scripts/smoke.mjs: if the first fill landed before
  // hydration (value reset by React), retype into the hydrated inputs.
  for (let attempt = 0; attempt < 3; attempt++) {
    await typeInto(username, creds.username);
    await typeInto(password, creds.password);
    try {
      await expect(submit).toBeEnabled({ timeout: 5_000 });
      break;
    } catch (err) {
      if (attempt === 2) throw err;
    }
  }
  await submit.click();
}

/** Logs in and waits for the dashboard. */
export async function loginAndWaitForDashboard(page: Page): Promise<void> {
  await loginViaUi(page);
  await page.waitForURL(pathIs("/"), { timeout: 20_000 });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(INSTANCE_TITLE);
}

/**
 * Runs the six-step onboarding wizard (Welcome → Account → Make it yours → Docker → Connect
 * services → Quick tour). Assumes the page is on /onboarding. `onStep` runs once each step is
 * showing (screenshots); the account is created when step 2 continues.
 */
export async function onboardViaUi(
  page: Page,
  onStep?: (step: number) => Promise<void>,
): Promise<void> {
  // Step 1: Welcome.
  const start = page.getByRole("button", { name: "Get started" });
  await waitForHydration(start);
  await onStep?.(1);
  await start.click();

  // Step 2: Account. Continue creates the admin and moves to /onboarding/continue.
  await expect(page.getByTestId("onboarding-step-2")).toBeVisible();
  await typeInto(page.getByLabel("Username", { exact: true }), ADMIN.username);
  await typeInto(page.getByLabel("Password", { exact: true }), ADMIN.password);
  await typeInto(page.getByLabel("Confirm password", { exact: true }), ADMIN.password);
  await onStep?.(2);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL(pathIs("/onboarding/continue"), { timeout: 20_000 });

  // Step 3: "Make it yours". Set the title, keep the default slogan.
  await expect(page.getByTestId("onboarding-step-3")).toBeVisible();
  const title = page.getByLabel("Title", { exact: true });
  await typeInto(title, INSTANCE_TITLE);
  await expect(page.getByLabel("Slogan", { exact: true })).not.toHaveValue("");
  await onStep?.(3);
  await page.getByRole("button", { name: "Continue" }).click();

  // Step 4: Docker check (demo mode reports sample containers).
  await expect(page.getByTestId("onboarding-step-4")).toBeVisible();
  await expect(page.getByTestId("onboarding-step-4").getByText("Demo mode", { exact: false })).toBeVisible({
    timeout: 15_000,
  });
  await onStep?.(4);
  await page.getByRole("button", { name: /^Continue( anyway)?$/ }).click();

  // Step 5: Connect services (optional).
  await expect(page.getByTestId("onboarding-step-5")).toBeVisible();
  await onStep?.(5);
  await page.getByTestId("onboarding-skip").click();

  // Step 6: Quick tour.
  await expect(page.getByTestId("onboarding-step-6")).toBeVisible();
  await onStep?.(6);
  await page.getByRole("button", { name: "Finish setup" }).click();
  await page.waitForURL(pathIs("/"), { timeout: 20_000 });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(INSTANCE_TITLE);
}

/**
 * Onboards if the instance has no admin yet, otherwise logs in. Leaves the
 * page signed in on the dashboard. The page's context must have no session.
 */
export async function ensureAdminSession(
  page: Page,
  onStep?: (step: number) => Promise<void>,
): Promise<"onboarded" | "logged-in"> {
  await page.goto("/onboarding", { waitUntil: "domcontentloaded" });
  // /onboarding server-redirects to /login once a user exists.
  if (new URL(page.url()).pathname === "/onboarding") {
    await onboardViaUi(page, onStep);
    return "onboarded";
  }
  await loginAndWaitForDashboard(page);
  return "logged-in";
}

export async function saveAuthState(page: Page): Promise<void> {
  mkdirSync(path.dirname(AUTH_FILE), { recursive: true });
  await page.context().storageState({ path: AUTH_FILE });
}

/** document.documentElement.scrollWidth must not exceed the viewport width. */
export async function expectNoHorizontalOverflow(page: Page, label = page.url()): Promise<void> {
  const m = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  const configured = page.viewportSize()?.width ?? m.innerWidth;
  expect(
    m.scrollWidth,
    `horizontal overflow on ${label}: scrollWidth ${m.scrollWidth} > innerWidth ${m.innerWidth}`,
  ).toBeLessThanOrEqual(m.innerWidth);
  // With isMobile, Chromium can widen the layout viewport to fit overflowing
  // content (innerWidth grows with it), so also compare to the configured width.
  expect(
    m.scrollWidth,
    `horizontal overflow on ${label}: scrollWidth ${m.scrollWidth} > viewport ${configured}`,
  ).toBeLessThanOrEqual(configured);
}

/**
 * Saves artifacts/screenshots/v3/<project>-<name>.png (full page unless a
 * locator is given) and attaches it to the report.
 */
export async function saveScreenshot(
  page: Page,
  testInfo: TestInfo,
  name: string,
  target?: Locator,
): Promise<string> {
  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const file = path.join(SCREENSHOT_DIR, `${testInfo.project.name}-${name}.png`);
  if (target) {
    await target.screenshot({ path: file, animations: "disabled" });
  } else {
    await fullPageScreenshot(page, file);
  }
  await testInfo.attach(name, { path: file, contentType: "image/png" });
  return file;
}

/**
 * Full-page screenshot that keeps fixed chrome (wallpaper, dock) and inner
 * scroll panels honest: instead of capturing beyond the viewport (fixed layers
 * would stop at the old viewport and the desktop management panel scrolls
 * internally), the viewport is temporarily grown to fit all content.
 */
export async function fullPageScreenshot(page: Page, file: string): Promise<void> {
  const original = page.viewportSize();
  const extra = await page
    .evaluate(() => {
      // Overlays (sheets, dialogs, the command menu) are captured as the user sees them.
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return 0;
      const doc = document.documentElement;
      let grow = Math.max(0, doc.scrollHeight - window.innerHeight);
      const panel = document.querySelector<HTMLElement>('[data-testid="app-content"]');
      if (panel) grow = Math.max(grow, panel.scrollHeight - panel.clientHeight);
      return grow;
    })
    .catch(() => 0);
  try {
    if (original && extra > 0) {
      await page.setViewportSize({ width: original.width, height: Math.min(original.height + extra, 8000) });
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    }
    await page.screenshot({ path: file, animations: "disabled", timeout: 30_000 });
  } finally {
    if (original && extra > 0) await page.setViewportSize(original);
  }
}

/**
 * Sonner toast by text. Sonner renders each toast as `li[data-sonner-toast]`;
 * there is no role-only way to scope to toasts, so this is the one CSS hook.
 */
export function toast(page: Page, text: string | RegExp): Locator {
  return page.locator("[data-sonner-toast]").filter({ hasText: text });
}

/** Parses the exact byte count from a `title="1,234 bytes"` attribute. */
export async function exactBytesFromTitle(locator: Locator): Promise<number> {
  const title = (await locator.getAttribute("title")) ?? "";
  const digits = title.replace(/[^0-9]/g, "");
  expect(digits, `no exact byte count in title "${title}"`).not.toBe("");
  return Number(digits);
}

/**
 * Main navigation for the current page and viewport: the glass dock on Home
 * (`/`, every breakpoint) and on mobile management pages, the shadcn sidebar on
 * desktop management pages.
 */
export function mainNav(page: Page): Locator {
  // The sidebar nav is labelled "Main", the dock "Dock". The inactive one is
  // display:none (dock at md+ on management pages) or not rendered (the mobile
  // sidebar sheet while closed), and role queries skip hidden elements.
  return page.getByRole("navigation", { name: /^(Main|Dock)$/ });
}

/** The glass dock's nav landmark (Home at every breakpoint, management pages below md). */
export function dockNav(page: Page): Locator {
  return page.getByRole("navigation", { name: "Dock", exact: true });
}

/**
 * Opens the mobile sidebar sheet from the management top bar (SidebarTrigger)
 * and returns it.
 */
export async function openMobileSidebar(page: Page): Promise<Locator> {
  const trigger = page.getByTestId("topbar").getByRole("button", { name: "Toggle Sidebar" });
  await waitForHydration(trigger);
  await trigger.click();
  const sheet = page.getByRole("dialog", { name: "Sidebar" });
  await expect(sheet).toBeVisible();
  return sheet;
}

/**
 * Signs out through the UI from the current page: the home account button on
 * `/`, the sidebar account menu on management pages (via the sidebar sheet on mobile).
 */
export async function signOutViaUi(page: Page): Promise<void> {
  if (new URL(page.url()).pathname === "/") {
    const account = page.getByTestId("home-account");
    await waitForHydration(account);
    await account.click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    return;
  }
  // Below md the sidebar (and its account footer) lives in a sheet.
  const mobile = (page.viewportSize()?.width ?? 1440) < 768;
  const scope = mobile ? await openMobileSidebar(page) : page;
  const account = scope.getByTestId("account-menu");
  await waitForHydration(account);
  await account.click();
  await page.getByTestId("sign-out").click();
}

/**
 * Navigates and waits until streamed Suspense content has been revealed. While a route's
 * loading.tsx fallback is showing, React parks the finished HTML in a hidden `<div id="S:n">`
 * (so test ids briefly exist twice, once hidden); it's swapped in on the next animation frame,
 * which can lag on a busy machine.
 */
export async function gotoSettled(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await expect(page.locator('div[hidden][id^="S:"]'), `streamed content of ${url} never revealed`).toHaveCount(0, {
    timeout: 20_000,
  });
}
