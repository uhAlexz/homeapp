import { test, expect } from "./fixtures";
import {
  ADMIN,
  expectNoHorizontalOverflow,
  INSTANCE_TITLE,
  loginAndWaitForDashboard,
  loginViaUi,
  pathIs,
  saveScreenshot,
  signOutViaUi,
  submitLoginForm,
} from "./helpers";

test.describe("auth", () => {
  test("unauthenticated visit to / redirects to /login", async ({ anonContext }, testInfo) => {
    const page = await (await anonContext()).newPage();
    await page.goto("/");
    await expect(page).toHaveURL(pathIs("/login"));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(INSTANCE_TITLE);
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
    await expectNoHorizontalOverflow(page, "/login");
    await saveScreenshot(page, testInfo, "login");
  });

  test("signed-out deep link returns to the page after signing in", async ({ anonContext }) => {
    const page = await (await anonContext()).newPage();
    await page.goto("/projects");
    // The proxy remembers the destination in ?next= (no expired notice: there was no session).
    await expect(page).toHaveURL(
      (url) => url.pathname === "/login" && url.searchParams.get("next") === "/projects",
    );
    expect(new URL(page.url()).search).toBe("?next=%2Fprojects");
    await expect(page.getByText("Your session expired", { exact: false })).toHaveCount(0);

    await submitLoginForm(page);
    await page.waitForURL(pathIs("/projects"), { timeout: 20_000 });
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Projects");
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
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();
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

  for (const from of ["/", "/projects"] as const) {
    test(`logout works from ${from}`, async ({ anonContext }) => {
      // Use a dedicated session: logout deletes the session server-side, so it
      // must never be the shared admin storageState.
      const page = await (await anonContext()).newPage();
      await loginAndWaitForDashboard(page);
      if (from !== "/") {
        await page.goto(from);
        await expect(page).toHaveURL(pathIs(from));
      }

      // Home: account button top-right. Management pages: sidebar account menu
      // (inside the sidebar sheet on mobile).
      await signOutViaUi(page);

      await expect(page).toHaveURL(pathIs("/login"), { timeout: 15_000 });
      await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();

      // The session is gone: app routes bounce back to /login.
      await page.goto("/projects");
      await expect(page).toHaveURL(pathIs("/login"));
    });
  }
});
