// Onboarding v2 + first-run guidance. The full six-step wizard from Welcome (zero users) runs once
// per fresh instance in auth.setup.ts (onboardViaUi, with screenshots); here the signed-in admin
// resumes it from /onboarding/continue exactly like a reload after the account step, walks steps
// 3–6 to "Finish setup", and then uses the Home "Get started" card and spotlight tour.
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { expectNoHorizontalOverflow, INSTANCE_TITLE, pathIs, saveScreenshot, waitForHydration } from "./helpers";

const PROGRESS_KEY = "home.onboarding.v2";
const GETTING_STARTED_KEY = "home.gettingStarted.v1";

/** Puts this tab "mid-setup" (what the wizard stores after the account step) at a 0-based step. */
async function seedProgress(page: Page, step: number) {
  await page.goto("/offline");
  await page.evaluate(([key, s]) => window.sessionStorage.setItem(key as string, JSON.stringify({ step: s })), [
    PROGRESS_KEY,
    step,
  ] as const);
}

/** The checklist hides once everything is done; make sure one item ("Set up a schedule") is open. */
async function ensureChecklistHasWork(page: Page) {
  const res = await page.request.get("/api/projects");
  expect(res.ok()).toBe(true);
  const { groups } = (await res.json()) as { groups: { projectId?: string | null }[] };
  for (const g of groups) {
    if (!g.projectId) continue;
    const list = await page.request.get(`/api/projects/${g.projectId}/schedules`);
    if (!list.ok()) continue;
    const { schedules } = (await list.json()) as { schedules: { id: string }[] };
    for (const s of schedules) expect((await page.request.delete(`/api/schedules/${s.id}`)).ok()).toBe(true);
  }
}

test.describe("onboarding", () => {
  test("signed in: /onboarding goes Home; /onboarding/continue without progress too", async ({ page }) => {
    await page.goto("/onboarding");
    await expect(page).toHaveURL(pathIs("/"));
    await page.goto("/onboarding/continue");
    await page.waitForURL(pathIs("/"));
  });

  test("signed out: /onboarding/continue asks to sign in first", async ({ anonContext }) => {
    const page = await (await anonContext()).newPage();
    await page.goto("/onboarding/continue");
    await expect(page).toHaveURL((url) => url.pathname === "/login" && url.searchParams.get("next") === "/onboarding/continue");
  });

  test("resume after the account step: Make it yours, Docker, services, tour, finish", async ({ page }, testInfo) => {
    await seedProgress(page, 2);
    await page.goto("/onboarding/continue");

    // Step 3: Make it yours (prefilled with the saved look).
    const look = page.getByTestId("onboarding-step-3");
    await expect(look).toBeVisible({ timeout: 20_000 });
    await expect(page.getByLabel("Title", { exact: true })).toHaveValue(INSTANCE_TITLE);
    await expectNoHorizontalOverflow(page, "onboarding step 3");
    await saveScreenshot(page, testInfo, "onboarding-step3");
    const next = page.getByRole("button", { name: "Continue" });
    await waitForHydration(next);
    await next.click();

    // Step 4: Docker check. A reload resumes on the same step.
    await expect(page.getByTestId("onboarding-step-4")).toContainText("Demo mode", { timeout: 15_000 });
    await page.reload();
    await expect(page.getByTestId("onboarding-step-4")).toContainText("Demo mode", { timeout: 15_000 });
    await expectNoHorizontalOverflow(page, "onboarding step 4");
    await saveScreenshot(page, testInfo, "onboarding-step4");
    await page.getByRole("button", { name: /^Continue( anyway)?$/ }).click();

    // Step 5: Connect services (optional).
    const services = page.getByTestId("onboarding-step-5");
    await expect(services).toBeVisible();
    await expect(services.getByText("GitHub", { exact: true }).first()).toBeVisible();
    await expectNoHorizontalOverflow(page, "onboarding step 5");
    await saveScreenshot(page, testInfo, "onboarding-step5");
    // Already connected integrations (integrations.spec) turn "Skip for now" into "Continue".
    await page.getByTestId("onboarding-skip").or(page.getByRole("button", { name: "Continue", exact: true })).click();

    // Step 6: Quick tour slides.
    const tour = page.getByTestId("onboarding-step-6");
    await expect(tour).toBeVisible();
    const slideNext = page.getByTestId("onboarding-tour-next");
    await slideNext.click();
    await expect(page.getByRole("group", { name: /^2 of / })).toBeVisible();
    await expectNoHorizontalOverflow(page, "onboarding step 6");
    await saveScreenshot(page, testInfo, "onboarding-step6");
    await page.getByRole("button", { name: "Finish setup" }).click();
    await page.waitForURL(pathIs("/"), { timeout: 20_000 });
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(INSTANCE_TITLE);
    expect(await page.evaluate((k) => window.sessionStorage.getItem(k), PROGRESS_KEY)).toBeNull();
  });

  test("Home: Get started card and the spotlight tour", async ({ page }, testInfo) => {
    await ensureChecklistHasWork(page);
    await page.goto("/");
    await page.evaluate((k) => window.localStorage.removeItem(k), GETTING_STARTED_KEY);
    await page.reload();

    const card = page.getByTestId("home-getting-started");
    await expect(card).toBeVisible({ timeout: 20_000 });
    await expect(card.getByTestId("getting-started-schedule")).toBeVisible();
    await expectNoHorizontalOverflow(page, "/ (get started)");
    await saveScreenshot(page, testInfo, "home-getting-started");

    const take = card.getByTestId("home-take-tour");
    await waitForHydration(take);
    await take.click();
    const spotlight = page.getByTestId("tour-spotlight");
    await expect(spotlight).toBeVisible();
    await expect(spotlight).toHaveAttribute("data-step", "1");
    await expect(spotlight.getByRole("heading")).toHaveText("This is your Home");
    await saveScreenshot(page, testInfo, "home-tour-step1");
    for (const [step, title] of [
      [2, "Widgets at a glance"],
      [3, "Your apps"],
      [4, "Search everything"],
      [5, "The dock"],
    ] as const) {
      await spotlight.getByTestId("tour-next").click();
      await expect(spotlight).toHaveAttribute("data-step", String(step));
      await expect(spotlight.getByRole("heading")).toHaveText(title);
    }
    await expectNoHorizontalOverflow(page, "/ (tour)");
    await saveScreenshot(page, testInfo, "home-tour-step5");
    await expect(spotlight.getByTestId("tour-next")).toHaveText("Done");
    await spotlight.getByTestId("tour-next").click();
    await expect(spotlight).toBeHidden();

    // Dismissing the card is remembered across reloads.
    await card.getByTestId("home-getting-started-dismiss").click();
    await expect(card).toBeHidden();
    await page.reload();
    await expect(page.getByTestId("dock")).toBeVisible();
    await expect(page.getByTestId("home-getting-started")).toHaveCount(0);
    await page.evaluate((k) => window.localStorage.removeItem(k), GETTING_STARTED_KEY);
  });
});
