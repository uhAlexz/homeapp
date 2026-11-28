// Git deploys: add a git-sourced stack to a project via the demo GitHub
// integration (demo_ token → fixture provider), deploy it, and exercise the
// stack's Git card (webhook URL, check for updates). Demo mode only — no network.
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import {
  expectNoHorizontalOverflow,
  gotoSettled,
  isDesktop,
  saveScreenshot,
  typeInto,
  waitForHydration,
} from "./helpers";

/** Ensure a github integration exists; connect one with a demo token if needed. */
async function ensureGithubIntegration(page: Page) {
  await gotoSettled(page, "/settings/integrations");
  await expect(page.getByTestId("integrations-page")).toBeVisible();
  const connect = page.getByTestId("integration-connect-github").first();
  await waitForHydration(connect);
  await connect.click();
  const dialog = page.getByTestId("integration-dialog-github");
  await expect(dialog).toBeVisible();
  const token = dialog.getByTestId("integration-token-input");
  // An earlier spec may have already connected GitHub: then the dialog shows
  // the manage view (no token input) and we can move on.
  if (await token.isVisible({ timeout: 3_000 }).catch(() => false)) {
    await token.fill("demo_x");
    await expect(dialog.getByTestId("integration-verify-status")).toContainText("Connected as demo", {
      timeout: 15_000,
    });
    await dialog.getByTestId("integration-save").click();
    await expect(dialog).toBeHidden();
    return;
  }
  await page.keyboard.press("Escape");
}

test.describe("git deploys", () => {
  test("add a git stack, deploy, and check the Git card", async ({ page, consoleGuard }, testInfo) => {
    // Provider verify / git browse probes may surface non-2xx in demo mode.
    consoleGuard.allow(
      /Failed to load resource: the server responded with a status of (4\d\d|5\d\d)/,
      "integration verify / git browse probes may 4xx in demo mode",
    );

    await ensureGithubIntegration(page);

    // Add the git stack to a throwaway project so seeded project cards
    // (e.g. Media's "0 of 4 running") stay untouched for other specs.
    const res = await page.request.post("/api/projects", { data: { type: "empty", name: "Git E2E" } });
    expect(res.ok(), "POST /api/projects").toBe(true);
    const project = (await res.json()).project;
    const slug = project.slug;

    // Other specs assert fixed project/card counts — always clean up.
    try {
    await gotoSettled(page, `/projects/${slug}/containers?add=1`);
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

    await page.getByTestId("git-candidate-compose-yaml").click();
    await expect(page.getByTestId("git-file-preview")).toBeVisible({ timeout: 20_000 });
    await saveScreenshot(page, testInfo, "git-stack-form");

    // Creating the stack is stateful: mobile walks the form then stops here.
    test.skip(!isDesktop(testInfo), "creating a stack is stateful: desktop only");
    await page.getByTestId("git-submit").click();
    await expect(page.getByTestId("deployment-log")).toContainText("Deployment finished successfully", { timeout: 60_000 });

    // The stack's Git card shows repo, branch, webhook URL and update check.
    await gotoSettled(page, `/projects/${slug}/containers`);
    const card = page.getByTestId("source-card");
    await expect(card).toBeVisible({ timeout: 20_000 });
    await expect(card).toContainText("demo/homelab-stack");
    await expect(card).toContainText("main");
    await expect(card).toContainText("/api/webhooks/git/");
    await saveScreenshot(page, testInfo, "git-source-card");

    await page.getByTestId("git-check-updates").click();
    await expect(page.getByText(/up to date|deploying/i).first()).toBeVisible({ timeout: 20_000 });
    await expectNoHorizontalOverflow(page, `/projects/${slug}/containers (git stack)`);
    } finally {
      // Remove the throwaway project so later specs see the seeded counts.
      const del = await page.request.delete(`/api/projects/${project.id}`);
      expect(del.ok(), "DELETE /api/projects/<id>").toBe(true);
    }
  });
});
