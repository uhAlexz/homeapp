// Project page v3 (/projects/<slug>/<tab>): every tab renders on both viewports (screenshots),
// plus the stateful flows on desktop: schedules (create a daily restart, run it now, see the run),
// Advanced compose validation (line error → fix → save) and Storage volumes.
import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import {
  expectNoHorizontalOverflow,
  gotoSettled,
  isDesktop,
  pathIs,
  saveScreenshot,
  toast,
  waitForHydration,
} from "./helpers";

/** Tab id → a testid that only shows once the tab's content has loaded. */
const TABS: { id: string; path: string; ready: (page: Page) => Locator }[] = [
  { id: "overview", path: "", ready: (p) => p.getByTestId("project-overview") },
  { id: "containers", path: "/containers", ready: (p) => p.getByTestId("stack-card-media") },
  { id: "domains", path: "/domains", ready: (p) => p.getByTestId("domains-service-jellyfin") },
  { id: "environment", path: "/environment", ready: (p) => p.getByTestId("project-env-save") },
  { id: "storage", path: "/storage", ready: (p) => p.getByTestId("storage-totals") },
  { id: "deployments", path: "/deployments", ready: (p) => p.getByTestId("project-deployments") },
  { id: "backups", path: "/backups", ready: (p) => p.getByTestId("backups-volumes") },
  {
    id: "schedules",
    path: "/schedules",
    ready: (p) => p.getByTestId("schedule-create").or(p.getByTestId("schedule-create-empty")).first(),
  },
  { id: "logs", path: "/logs", ready: (p) => p.getByTestId("logs-viewer") },
  { id: "advanced", path: "/advanced", ready: (p) => p.getByTestId("compose-validation") },
];

test.describe("project page", () => {
  test("every tab renders and deep-links", async ({ page }, testInfo) => {
    for (const tab of TABS) {
      await gotoSettled(page, `/projects/media${tab.path}`);
      await expect(page.getByTestId("project-page")).toBeVisible();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Media");
      await expect(page.getByTestId(`project-tab-${tab.id}`)).toHaveAttribute("aria-current", "page");
      await expect(tab.ready(page), `${tab.id} content`).toBeVisible({ timeout: 20_000 });
      await expectNoHorizontalOverflow(page, `/projects/media${tab.path}`);
      await saveScreenshot(page, testInfo, `project-${tab.id}`);
    }
    // The breadcrumb shows the project's real name (mobile shows only the last crumb).
    if (isDesktop(testInfo)) await expect(page.getByTestId("topbar").getByText("Media", { exact: true })).toBeVisible();
  });

  test("tab bar navigates between sub-routes", async ({ page }) => {
    await gotoSettled(page, "/projects/media");
    const logs = page.getByTestId("project-tab-logs");
    await waitForHydration(logs);
    await logs.click();
    await page.waitForURL(pathIs("/projects/media/logs"));
    await expect(page.getByTestId("logs-viewer")).toBeVisible({ timeout: 15_000 });
    await page.getByTestId("project-tab-overview").click();
    await page.waitForURL(pathIs("/projects/media"));
    await expect(page.getByTestId("project-overview")).toBeVisible();
  });

  test("storage lists the project's volumes and mounts", async ({ page }) => {
    await gotoSettled(page, "/projects/media/storage");
    await expect(page.getByTestId("storage-totals")).toBeVisible({ timeout: 20_000 });
    for (const name of ["media_jellyfin_config", "media_sonarr_config"]) {
      const row = page.getByTestId(`storage-volume-${name}`);
      await expect(row, name).toBeVisible();
      // Sizes come from the Docker disk usage (demo fixtures have real numbers).
      await expect(row).toContainText(/\d+(\.\d+)? (B|kB|KB|MB|GB)/);
    }
    await expect(page.getByTestId("storage-mount-jellyfin-/config")).toBeVisible();
  });

  test("schedules: create a daily restart, run it now, see the run", async ({ page }, testInfo) => {
    test.skip(!isDesktop(testInfo), "stateful: desktop only");
    await gotoSettled(page, "/projects/media/schedules");
    const create = page.getByTestId("schedule-create").or(page.getByTestId("schedule-create-empty")).first();
    await waitForHydration(create);
    await create.click();

    const dialog = page.getByTestId("schedule-dialog");
    await expect(dialog).toBeVisible();
    // Restart is the default action; pick "Every day" with the CronInput explicitly.
    await expect(dialog.getByTestId("schedule-kind")).toContainText("Restart");
    await dialog.getByTestId("schedule-cron-preset").click();
    await page.getByRole("option", { name: "Every day" }).click();
    await expect(dialog.getByTestId("schedule-cron-preview")).toContainText(/day/i);
    await expect(dialog.getByTestId("schedule-cron-runs").locator("li").first()).toBeVisible();
    const name = `Nightly restart ${Date.now()}`;
    await dialog.getByTestId("schedule-name").fill(name);
    await saveScreenshot(page, testInfo, "project-schedule-dialog");
    await dialog.getByTestId("schedule-save").click();
    await expect(toast(page, "Schedule created").first()).toBeVisible();
    await expect(dialog).toBeHidden();

    const row = page.getByTestId(/^schedule-row-/).filter({ hasText: name });
    await expect(row).toBeVisible();
    await expect(row).toContainText("3:00");
    const id = ((await row.getAttribute("data-testid")) ?? "").replace(/^schedule-row-/, "");
    expect(id).not.toBe("");

    await page.getByTestId(`schedule-run-${id}`).click();
    const expand = page.getByTestId(`schedule-expand-${id}`);
    await expect(row).toContainText("Succeeded", { timeout: 20_000 });
    if ((await expand.getAttribute("aria-expanded")) !== "true") await expand.click();
    const runs = page.getByTestId(`schedule-runs-${id}`);
    await expect(runs.getByTestId(/^schedule-run-row-/).first()).toContainText("Succeeded");
    await saveScreenshot(page, testInfo, "project-schedules-run");

    // Clean up so the Home checklist / reruns start from a known state.
    const res = await page.request.delete(`/api/schedules/${id}`);
    expect(res.ok()).toBe(true);
  });

  test("advanced: compose errors point at the line; fixed file saves", async ({ page }, testInfo) => {
    test.skip(!isDesktop(testInfo), "stateful: desktop only");
    await gotoSettled(page, "/projects/media/advanced");
    const validation = page.getByTestId("compose-validation");
    await expect(validation.locator('[data-state="valid"]')).toBeVisible({ timeout: 20_000 });
    const content = page.getByTestId("compose-editor").locator(".cm-content");
    await waitForHydration(page.getByTestId("compose-save"));

    // Break it: a nested compact mapping is invalid YAML.
    await content.click();
    await page.keyboard.press("Control+End");
    // Enter + insertText like a user typing (a multi-line insertText confuses CodeMirror's DOM diff).
    const broken = "foo: bar: baz";
    await page.keyboard.press("Enter");
    await page.keyboard.insertText(broken);
    await expect(validation.locator('[data-state="invalid"]')).toBeVisible();
    await expect(validation).toContainText(/line \d+/i);
    await expect(page.getByTestId("compose-validation-line")).toBeVisible();
    await saveScreenshot(page, testInfo, "project-advanced-invalid");
    await page.getByTestId("compose-validation-line").click();

    // Fix it with a harmless comment instead, then save.
    await content.click();
    await page.keyboard.press("Control+End");
    for (let i = 0; i < broken.length; i++) await page.keyboard.press("Backspace");
    const comment = "# e2e: saved from the Advanced tab";
    await page.keyboard.insertText(comment);
    await expect(validation.locator('[data-state="valid"]')).toBeVisible();
    const save = page.getByTestId("compose-save");
    await expect(save).toBeEnabled();
    await save.click();
    await expect(toast(page, "Compose file saved").first()).toBeVisible();
    await expect(save).toBeDisabled();

    // Restore the original file.
    await content.click();
    await page.keyboard.press("Control+End");
    for (let i = 0; i < comment.length + 1; i++) await page.keyboard.press("Backspace");
    await expect(save).toBeEnabled();
    await save.click();
    await expect(save).toBeDisabled({ timeout: 15_000 });
  });

  test("header: More links to the danger zone", async ({ page }, testInfo) => {
    await gotoSettled(page, "/projects/media");
    const more = page.getByTestId("project-header-action-more");
    await waitForHydration(more);
    await more.click();
    await page.getByRole("menuitem", { name: /Delete project/ }).click();
    await page.waitForURL((url) => url.pathname === "/projects/media/advanced" && url.hash === "#danger-zone");
    await expect(page.getByTestId("danger-zone")).toBeInViewport({ timeout: 15_000 });
    await saveScreenshot(page, testInfo, "project-danger-zone");
  });
});
