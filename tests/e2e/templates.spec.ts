// Templates: catalog search, detail page, the four-step deploy wizard end to end, and
// "add to an existing project" (?project=<slug>). Demo mode serves the bundled snapshot.
import { test, expect } from "./fixtures";
import {
  expectNoHorizontalOverflow,
  gotoSettled,
  isDesktop,
  pathIs,
  saveScreenshot,
  typeInto,
  waitForHydration,
} from "./helpers";

const DEPLOYED = (url: URL) => /^\/projects\/[^/]+\/deployments$/.test(url.pathname) && url.searchParams.has("deployment");

test.describe("templates", () => {
  test("catalog: search and open a template", async ({ page }, testInfo) => {
    await gotoSettled(page, "/templates");
    await expect(page.getByTestId("templates-page")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/^Templates/);
    await expect(page.getByTestId(/^template-card-/).first()).toBeVisible({ timeout: 20_000 });
    await expectNoHorizontalOverflow(page, "/templates");
    await saveScreenshot(page, testInfo, "templates-catalog");

    await typeInto(page.getByTestId("template-search"), "jellyfin");
    const card = page.getByTestId("template-card-jellyfin");
    await expect(card).toBeVisible();
    await expect(page.getByTestId("template-card-n8n")).toHaveCount(0);
    await saveScreenshot(page, testInfo, "templates-search");

    await card.getByRole("link", { name: "Jellyfin", exact: true }).click();
    await page.waitForURL(pathIs("/templates/jellyfin"));
    const detail = page.getByTestId("template-detail");
    await expect(detail).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Jellyfin");
    await expect(page.getByTestId("template-compose-preview").locator(".cm-content")).toContainText("jellyfin/jellyfin");
    // Breadcrumb: Templates / Jellyfin.
    await expect(page.getByTestId("topbar").getByText("Jellyfin", { exact: true })).toBeVisible();
    await expectNoHorizontalOverflow(page, "/templates/jellyfin");
    await saveScreenshot(page, testInfo, "template-detail");
  });

  test("deploy wizard: port, environment, review, deploy", async ({ page }, testInfo) => {
    await gotoSettled(page, "/templates/jellyfin/deploy");
    const wizard = page.getByTestId("template-wizard");
    await expect(wizard).toBeVisible();

    // 1 Basics
    await expect(page.getByTestId("wizard-step-1")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("wizard-project-name")).not.toHaveValue("");
    await expectNoHorizontalOverflow(page, "wizard basics");
    await saveScreenshot(page, testInfo, "template-wizard-basics");
    await waitForHydration(page.getByTestId("wizard-next"));
    await page.getByTestId("wizard-next").click();

    // 2 Access: publish the web UI on a chosen host port.
    await expect(page.getByTestId("wizard-step-2")).toBeVisible();
    const port = page.getByTestId("wizard-port-jellyfin-8096");
    const hostPort = isDesktop(testInfo) ? "18096" : "28096";
    await port.fill(hostPort);
    await expect(port).toHaveValue(hostPort);
    await expectNoHorizontalOverflow(page, "wizard access");
    await saveScreenshot(page, testInfo, "template-wizard-access");
    await page.getByTestId("wizard-next").click();

    // 3 Configuration: env vars are editable.
    await expect(page.getByTestId("wizard-step-3")).toBeVisible();
    const env = page.getByTestId("wizard-env-JELLYFIN_HOST");
    await expect(env).toBeVisible();
    await env.fill("jellyfin.home.lan");
    await expectNoHorizontalOverflow(page, "wizard configuration");
    await saveScreenshot(page, testInfo, "template-wizard-configuration");
    await page.getByTestId("wizard-next").click();

    // 4 Review: shows the chosen port.
    await expect(page.getByTestId("wizard-step-4")).toBeVisible();
    await expect(page.getByTestId("wizard-review-port-jellyfin-8096")).toContainText(hostPort);
    await expectNoHorizontalOverflow(page, "wizard review");
    await saveScreenshot(page, testInfo, "template-wizard-review");

    test.skip(!isDesktop(testInfo), "deploying is stateful: desktop only (mobile walks the steps)");
    await page.getByTestId("wizard-deploy").click();
    await page.waitForURL(DEPLOYED, { timeout: 20_000, waitUntil: "commit" });
    const log = page.getByTestId("deployment-log");
    await expect(log).toContainText("Deployment finished successfully", { timeout: 45_000 });
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/^Jellyfin/);
    await saveScreenshot(page, testInfo, "template-deployed");

    // The project exists and its compose file publishes the chosen port.
    const slug = new URL(page.url()).pathname.split("/")[2];
    await gotoSettled(page, `/projects/${slug}/domains`);
    await expect(page.getByTestId(`domains-port-${hostPort}`)).toBeVisible({ timeout: 20_000 });
  });

  test("?project= adds a template as a stack of an existing project", async ({ page }, testInfo) => {
    await gotoSettled(page, "/templates?project=media");
    const banner = page.getByTestId("template-project-banner");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("Adding to Media");
    await saveScreenshot(page, testInfo, "templates-add-to-project");

    await typeInto(page.getByTestId("template-search"), "uptime");
    const card = page.getByTestId("template-card-uptime-kuma");
    await expect(card).toBeVisible();
    await card.getByRole("link", { name: "Uptime Kuma", exact: true }).click();
    await expect(page.getByTestId("template-detail")).toBeVisible();
    await expect(page.getByTestId("template-project-banner")).toBeVisible();
    await page.getByTestId("template-deploy").click();
    await expect(page).toHaveURL((url) => url.pathname === "/templates/uptime-kuma/deploy" && url.searchParams.get("project") === "media");

    for (const step of [1, 2, 3]) {
      await expect(page.getByTestId(`wizard-step-${step}`)).toBeVisible({ timeout: 20_000 });
      await waitForHydration(page.getByTestId("wizard-next"));
      await page.getByTestId("wizard-next").click();
    }
    await expect(page.getByTestId("wizard-step-4")).toBeVisible();
    await expect(page.getByTestId("wizard-step-4")).toContainText("Media");
    await saveScreenshot(page, testInfo, "template-wizard-add-review");

    test.skip(!isDesktop(testInfo), "deploying is stateful: desktop only");
    await page.getByTestId("wizard-deploy").click();
    await page.waitForURL((url) => url.pathname === "/projects/media/deployments" && url.searchParams.has("deployment"), {
      timeout: 20_000,
      waitUntil: "commit",
    });
    await expect(page.getByTestId("deployment-log")).toContainText("Deployment finished successfully", { timeout: 45_000 });
    await gotoSettled(page, "/projects/media/containers");
    await expect(page.getByTestId(/^stack-card-uptime-kuma/)).toBeVisible({ timeout: 20_000 });
  });
});
