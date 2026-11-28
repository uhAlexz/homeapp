// Integrations hub (/settings/integrations): GitHub token verify (demo_ tokens verify in demo
// mode, anything else is rejected with a hint) and the zero-input Tailscale socket.
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { expectNoHorizontalOverflow, isDesktop, saveScreenshot, waitForHydration } from "./helpers";

async function openConnect(page: Page, kind: string) {
  await page.goto("/settings/integrations");
  await expect(page.getByTestId("integrations-page")).toBeVisible();
  const connect = page.getByTestId(`integration-connect-${kind}`).first();
  await waitForHydration(connect);
  await connect.click();
  const dialog = page.getByTestId(`integration-dialog-${kind}`);
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe("integrations", () => {
  test("hub lists every provider", async ({ page }, testInfo) => {
    await page.goto("/settings/integrations");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Integrations");
    for (const kind of ["github", "gitea", "gitlab", "gitbucket", "cloudflare", "tailscale"]) {
      await expect(page.getByTestId(`integration-card-${kind}`), kind).toBeVisible();
    }
    await expectNoHorizontalOverflow(page, "/settings/integrations");
    await saveScreenshot(page, testInfo, "integrations");
  });

  test("?connect= opens the provider's connect flow", async ({ page }) => {
    await page.goto("/settings/integrations?connect=cloudflare");
    const dialog = page.getByTestId("integration-dialog-cloudflare");
    await expect(dialog).toBeVisible();
    // Closing drops the param, so a reload doesn't reopen the dialog.
    await waitForHydration(dialog.getByRole("button", { name: "Cancel" }));
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL((url) => url.pathname === "/settings/integrations" && !url.searchParams.has("connect"));
  });

  test("GitHub: a bad token explains what to do; a demo token verifies and saves", async ({ page, consoleGuard }, testInfo) => {
    // A rejected token is answered with 401 + code "bad_token"; Chromium logs every non-2xx fetch.
    consoleGuard.allow(
      /Failed to load resource: the server responded with a status of (401|504)/,
      "expected 401 (or 504 offline) from POST /api/integrations/verify for a rejected token",
    );
    const dialog = await openConnect(page, "github");
    await expect(dialog.getByTestId("integration-open-token-page")).toHaveAttribute(
      "href",
      /github\.com\/settings\/tokens\/new\?scopes=repo,admin:repo_hook,read:user/,
    );
    await saveScreenshot(page, testInfo, "integration-github-dialog");

    const token = dialog.getByTestId("integration-token-input");
    const status = dialog.getByTestId("integration-verify-status");
    // Only demo_ tokens are faked in demo mode; anything else really asks GitHub, which rejects it
    // (or, on a machine without internet, can't be reached). Either way: what happened + what to do.
    await token.fill("ghp_not_a_real_token");
    await expect(status).toContainText(/GitHub rejected this token\.|Home could not reach GitHub|did not answer/, {
      timeout: 20_000,
    });
    await expect(status).toContainText(/Check that you copied the whole token|Check the server's internet connection/);
    await expect(dialog.getByTestId("integration-save")).toBeDisabled();
    await saveScreenshot(page, testInfo, "integration-github-bad-token");

    // Pasting a demo token verifies automatically.
    await token.fill("demo_x");
    await expect(status).toContainText("Connected as demo", { timeout: 15_000 });
    await saveScreenshot(page, testInfo, "integration-github-verified");

    test.skip(!isDesktop(testInfo), "saving is stateful: desktop only");
    await dialog.getByTestId("integration-save").click();
    await expect(dialog).toBeHidden();
    const card = page.getByTestId("integration-card-github");
    await expect(card.getByTestId("integration-manage-github").first()).toBeVisible();
    await expect(card).toContainText("demo");
    // The token never comes back: only its last characters.
    await expect(card.getByLabel(/^Token ending in/).first()).toBeVisible();
  });

  test("Tailscale: this server's socket connects with zero input", async ({ page }, testInfo) => {
    const dialog = await openConnect(page, "tailscale");
    await dialog.getByTestId("integration-tailscale-socket").click();
    const status = dialog.getByTestId("integration-verify-status");
    await expect(status).toContainText("Connected as demo.ts.net", { timeout: 15_000 });
    await saveScreenshot(page, testInfo, "integration-tailscale-socket");

    test.skip(!isDesktop(testInfo), "saving is stateful: desktop only");
    await dialog.getByTestId("integration-save").click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("integration-card-tailscale").getByTestId("integration-manage-tailscale").first()).toBeVisible();
    await saveScreenshot(page, testInfo, "integrations-connected");
  });
});
