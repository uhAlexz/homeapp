// One-time auth setup: onboards the fresh e2e instance (admin / strong
// password, title "Home", default slogan) and saves the session to
// tests/e2e/.auth/admin.json. If an admin already exists (/onboarding
// redirects to /login) it logs in instead.
//
// Wire it as a `setup` project that desktop-chromium and mobile-chromium
// depend on (see the report / README note). Without that wiring the specs
// still work: fixtures.ts recreates the state lazily per worker.
//
// The fresh instance is onboarded through the full six-step wizard here (the only run that
// sees a zero-user database), so each step is captured as
// artifacts/screenshots/v3/desktop-chromium-onboarding-step<N>.png.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { test as setup, expect } from "@playwright/test";
import { ensureAdminSession, fullPageScreenshot, INSTANCE_TITLE, SCREENSHOT_DIR, saveAuthState } from "./helpers";

// The SW reloads the page once it activates; keep setup deterministic.
setup.use({
  serviceWorkers: "block",
  storageState: { cookies: [], origins: [] },
  viewport: { width: 1440, height: 900 },
});

setup("authenticate as admin", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  page.on("pageerror", (err) => errors.push(err.message));

  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const outcome = await ensureAdminSession(page, async (step) => {
    await fullPageScreenshot(page, path.join(SCREENSHOT_DIR, `desktop-chromium-onboarding-step${step}.png`));
  });
  setup.info().annotations.push({ type: "auth", description: outcome });

  await expect(page.getByRole("heading", { level: 1 })).toHaveText(INSTANCE_TITLE);
  if (outcome === "onboarded") {
    // Default slogan kept during onboarding.
    await expect(page.getByText("There's nothing like Home.", { exact: true })).toBeVisible();
  }

  await saveAuthState(page);
  expect(errors, "console errors / page errors during setup").toEqual([]);
});
