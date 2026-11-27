import { test, expect } from "./fixtures";
import {
  ADMIN,
  expectNoHorizontalOverflow,
  INSTANCE_TITLE,
  isMobile,
  loginAndWaitForDashboard,
  loginViaUi,
  pathIs,
  saveScreenshot,
  waitForHydration,
} from "./helpers";

test.describe("auth", () => {
  test("unauthenticated visit to / redirects to /login", async ({ anonContext }, testInfo) => {
    const page = await (await anonContext()).newPage();
    await page.goto("/");
    await expect(page).toHaveURL(pathIs("/login"));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(INSTANCE_TITLE);
    await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
    await expectNoHorizontalOverflow(page, "/login");
    await saveScreenshot(page, testInfo, "login");
  });

  test("bad password shows an error", async ({ anonContext, consoleGuard }) => {
    // The failed POST /api/auth/login is a 401 by design; Chromium logs every
    // non-2xx fetch as a console error. Allow exactly that one message here.
    consoleGuard.allow(
      /Failed to load resource: the server responded with a status of 401/,
      "expected 401 from POST /api/auth/login with a wrong password",
    );
    const page = await (await anonContext()).newPage();
    await loginViaUi(page, { username: ADMIN.username, password: "definitely-not-the-password" });
    // Filtered: Next's route announcer (shadow DOM) also has role="alert".
    await expect(
      page.getByRole("alert").filter({ hasText: "Incorrect username or password" }),
    ).toBeVisible();
    await expect(page).toHaveURL(pathIs("/login"));
    await expect(page.getByRole("button", { name: "Sign in" })).toBeEnabled();
  });

  test("/onboarding redirects to /login once an admin exists", async ({ anonContext, page }) => {
    const anon = await (await anonContext()).newPage();
    await anon.goto("/onboarding");
    await expect(anon).toHaveURL(pathIs("/login"));
    await expect(anon.getByRole("heading", { name: "Set up your Home" })).toHaveCount(0);

    // Signed in, the proxy sends auth routes back to the dashboard.
    await page.goto("/onboarding");
    await expect(page).toHaveURL(pathIs("/"));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(INSTANCE_TITLE);
  });

  test("logout works", async ({ anonContext }, testInfo) => {
    // Use a dedicated session: logout deletes the session server-side, so it
    // must never be the shared admin storageState.
    const page = await (await anonContext()).newPage();
    await loginAndWaitForDashboard(page);

    if (isMobile(testInfo)) {
      const more = page.getByRole("button", { name: "More", exact: true });
      await waitForHydration(more);
      await more.click();
      const sheet = page.getByRole("dialog", { name: "More" });
      await expect(sheet).toBeVisible();
      await sheet.getByRole("button", { name: "Sign out" }).click();
    } else {
      const userMenu = page.getByRole("button", { name: /signed in/i });
      await waitForHydration(userMenu);
      await userMenu.click();
      await page.getByRole("menuitem", { name: "Sign out" }).click();
    }

    await expect(page).toHaveURL(pathIs("/login"), { timeout: 15_000 });
    await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();

    // The session is gone: app routes bounce back to /login.
    await page.goto("/projects");
    await expect(page).toHaveURL(pathIs("/login"));
  });
});
