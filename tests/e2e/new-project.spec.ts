// "New project" flow (/projects/new): details → first stack (compose editor) → review →
// create and deploy → lands on the deployment log, which finishes.
import { test, expect } from "./fixtures";
import { expectNoHorizontalOverflow, gotoSettled, isMobile, saveScreenshot, typeInto, waitForHydration } from "./helpers";

test.describe("new project", () => {
  test("compose editor: create and deploy, log finishes", async ({ page }, testInfo) => {
    const name = isMobile(testInfo) ? `Webapp mobile ${Date.now() % 100000}` : `Webapp ${Date.now() % 100000}`;
    await gotoSettled(page, "/projects/new");
    await expect(page.getByTestId("new-project-page")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("New project");

    // Step 1: details.
    await typeInto(page.getByTestId("new-project-name"), name);
    await expectNoHorizontalOverflow(page, "/projects/new (details)");
    await saveScreenshot(page, testInfo, "new-project-details");
    await page.getByTestId("new-project-next").click();

    // Step 2: first stack, written in the compose editor (starter file is valid).
    await page.getByTestId("new-project-choice-editor").click();
    const editor = page.getByTestId("new-project-compose");
    await expect(editor.locator(".cm-content")).toBeVisible();
    await expect(editor.locator(".cm-content")).toContainText("nginx:alpine");
    await expectNoHorizontalOverflow(page, "/projects/new (first stack)");
    await saveScreenshot(page, testInfo, "new-project-compose");
    await page.getByTestId("new-project-next").click();

    // Step 3: review, deploy on.
    const submit = page.getByTestId("new-project-submit");
    await expect(submit).toHaveText("Create and deploy");
    await expect(page.getByTestId("new-project-deploy")).toBeChecked();
    await expect(page.getByTestId("new-project-page")).toContainText(name);
    await saveScreenshot(page, testInfo, "new-project-review");
    await submit.click();

    // Lands on the project's Deployments tab with the new deployment selected.
    await page.waitForURL((url) => /^\/projects\/[^/]+\/deployments$/.test(url.pathname) && url.searchParams.has("deployment"), {
      timeout: 20_000,
      waitUntil: "commit",
    });
    const log = page.getByTestId("deployment-log");
    await expect(log).toBeVisible({ timeout: 15_000 });
    await expect(log).toContainText("Deployment finished successfully", { timeout: 45_000 });
    await expect(log.getByText("Finished", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(name);
    await saveScreenshot(page, testInfo, "new-project-deployed");

    // Delete it again through the danger zone (frees host port 8080 for the other viewport's run).
    const slug = new URL(page.url()).pathname.split("/")[2];
    await gotoSettled(page, `/projects/${slug}/advanced`);
    const del = page.getByTestId("danger-delete-project");
    await waitForHydration(del);
    await del.click();
    const dialog = page.getByTestId("danger-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("danger-mode-volumes").click();
    await expect(dialog.getByTestId("danger-confirm-submit")).toBeDisabled();
    await dialog.getByTestId("danger-confirm-input").fill(name);
    await saveScreenshot(page, testInfo, "project-delete-dialog");
    await dialog.getByTestId("danger-confirm-submit").click();
    await page.waitForURL((url) => url.pathname === "/projects", { timeout: 20_000 });
    await expect(page.getByTestId(/^project-card-/).filter({ hasText: name })).toHaveCount(0);
  });

  test("invalid compose blocks the next step and points at the line", async ({ page }) => {
    await gotoSettled(page, "/projects/new");
    await typeInto(page.getByTestId("new-project-name"), "Broken compose");
    await page.getByTestId("new-project-next").click();
    await page.getByTestId("new-project-choice-editor").click();
    const content = page.getByTestId("new-project-compose").locator(".cm-content");
    await expect(content).toBeVisible();
    await waitForHydration(page.getByTestId("new-project-next"));
    await content.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.press("Enter");
    await page.keyboard.insertText("foo: bar: baz");
    await page.getByTestId("new-project-next").click();
    await expect(page.getByTestId("new-project-submit")).toHaveCount(0);
    await expect(page.getByTestId("new-project-page")).toContainText(/line \d+/i);
  });
});
