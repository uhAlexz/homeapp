// Git deploys: connect a demo GitHub integration (demo_ token → fixture provider),
// add a git-sourced stack to a project, deploy it, and exercise the stack's
// Git card (webhook URL, check for updates). Demo mode only — no network.
import { test, expect } from "./fixtures";
import {
  expectNoHorizontalOverflow,
  gotoSettled,
  isDesktop,
  saveScreenshot,
  typeInto,
  waitForHydration,
} from "./helpers";

test.describe("git deploys", () => {
  test("connect a provider, add a git stack, deploy, and check the Git card", async ({ page, consoleGuard }, testInfo) => {
    // Creating the integration can surface a non-2xx probe in some envs; allow it.
    consoleGuard.allow(
      /Failed to load resource: the server responded with a status of (4\d\d|5\d\d)/,
      "integration verify / git browse probes may 4xx in demo mode",
    );

    // 1. Connect GitHub with a demo token.
    await gotoSettled(page, "/settings/integrations?connect=github");
    const token = page.getByLabel(/token/i).first();
    await waitForHydration(token);
    await token.fill("demo_x");
    await expect(page.getByText(/Connected as demo/i).first()).toBeVisible({ timeout: 20_000 });
    await page.getByRole("button", { name: /save|connect/i }).last().click();
    await expect(page.getByText(/demo/i).first()).toBeVisible({ timeout: 20_000 });

    // 2. Add a git stack to the seeded media project.
    await gotoSettled(page, "/projects/media/containers?add=1");
    await page.getByTestId("add-stack-choice-git").click();

    const integration = page.getByTestId("git-integration");
    await waitForHydration(integration);
    await integration.click();
    await page.getByRole("option").first().click();

    const repo = page.getByTestId("git-repo");
    await waitForHydration(repo);
    await repo.click();
    const repoSearch = page.getByPlaceholder(/search/i).last();
    await typeInto(repoSearch, "homelab");
    await page.getByRole("option", { name: /demo\/homelab-stack/i }).click();

    const branch = page.getByTestId("git-branch");
    await waitForHydration(branch);
    await branch.click();
    await page.getByRole("option", { name: /^main$/ }).click();

    await expect(page.getByTestId("git-file-preview")).toBeVisible({ timeout: 20_000 });
    await saveScreenshot(page, testInfo, "git-stack-form");

    await page.getByTestId("git-submit").click();

    // 3. Deployment runs (checkout → validate → pull → up against the mock).
    test.skip(!isDesktop(testInfo), "deploying is stateful: desktop only");
    await expect(page.getByTestId("deployment-log")).toContainText("Deployment finished successfully", { timeout: 60_000 });

    // 4. The stack's Git card shows repo, branch, webhook URL and update check.
    await gotoSettled(page, "/projects/media/containers");
    const card = page.getByTestId("source-card");
    await expect(card).toBeVisible({ timeout: 20_000 });
    await expect(card).toContainText("demo/homelab-stack");
    await expect(card).toContainText("main");
    await expect(card).toContainText("/api/webhooks/git/");
    await saveScreenshot(page, testInfo, "git-source-card");

    await page.getByTestId("git-check-updates").click();
    await expect(page.getByText(/up to date|deploying/i).first()).toBeVisible({ timeout: 20_000 });
    await expectNoHorizontalOverflow(page, "/projects/media/containers (git stack)");
  });
});
