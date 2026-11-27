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
export const SCREENSHOT_DIR = path.resolve(__dirname, "..", "..", "artifacts", "screenshots", "final");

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
  const username = page.getByLabel("Username", { exact: true });
  const password = page.getByLabel("Password", { exact: true });
  const submit = page.getByRole("button", { name: "Sign in" });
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

/** Runs the three-step onboarding wizard. Assumes the page is on /onboarding. */
export async function onboardViaUi(page: Page): Promise<void> {
  await typeInto(page.getByLabel("Username", { exact: true }), ADMIN.username);
  await typeInto(page.getByLabel("Password", { exact: true }), ADMIN.password);
  await typeInto(page.getByLabel("Confirm password", { exact: true }), ADMIN.password);
  await page.getByRole("button", { name: "Continue" }).click();

  // Step 2: "Make it yours" — set the title, keep the default slogan.
  const title = page.getByLabel("Title", { exact: true });
  await expect(title).toBeVisible();
  await typeInto(title, INSTANCE_TITLE);
  await expect(page.getByLabel("Slogan", { exact: true })).not.toHaveValue("");
  await page.getByRole("button", { name: "Continue" }).click();

  // Step 3: summary.
  await page.getByRole("button", { name: "Finish setup" }).click();
  await page.waitForURL(pathIs("/"), { timeout: 20_000 });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(INSTANCE_TITLE);
}

/**
 * Onboards if the instance has no admin yet, otherwise logs in. Leaves the
 * page signed in on the dashboard. The page's context must have no session.
 */
export async function ensureAdminSession(page: Page): Promise<"onboarded" | "logged-in"> {
  await page.goto("/onboarding", { waitUntil: "domcontentloaded" });
  // /onboarding server-redirects to /login once a user exists.
  if (new URL(page.url()).pathname === "/onboarding") {
    await onboardViaUi(page);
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
 * Saves artifacts/screenshots/final/<project>-<name>.png (full page unless a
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
    try {
      await page.screenshot({ path: file, fullPage: true, animations: "disabled", timeout: 30_000 });
    } catch {
      await page.screenshot({ path: file, animations: "disabled", timeout: 30_000 });
    }
  }
  await testInfo.attach(name, { path: file, contentType: "image/png" });
  return file;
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

/** Main navigation for the current viewport (sidebar on desktop, bottom nav on mobile). */
export function mainNav(page: Page): Locator {
  // Both navs are labelled "Main"; the inactive one is display:none at each
  // breakpoint, and role queries skip hidden elements.
  return page.getByRole("navigation", { name: "Main" });
}
