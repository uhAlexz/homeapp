import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import {
  expectNoHorizontalOverflow,
  isDesktop,
  isMobile,
  pathIs,
  saveScreenshot,
  toast,
  typeInto,
  waitForHydration,
} from "./helpers";

interface ApiGroup {
  key: string;
  name: string;
  containers: { id: string; name: string; state: string }[];
}

function projectCards(page: Page): Locator {
  return page.getByTestId(/^project-card-/);
}

function cardNamed(page: Page, name: string): Locator {
  return projectCards(page).filter({
    has: page.getByRole("heading", { name, exact: true }),
  });
}

/** `project-card-<key>` → `<key>` (already testIdFor-sanitised by the app). */
async function cardKey(card: Locator): Promise<string> {
  const id = await card.getAttribute("data-testid");
  expect(id).toMatch(/^project-card-/);
  return id!.replace(/^project-card-/, "");
}

async function gotoProjects(page: Page): Promise<void> {
  await page.goto("/projects");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Projects");
  await expect(projectCards(page).first()).toBeVisible({ timeout: 20_000 });
}

async function openMediaSheet(page: Page): Promise<Locator> {
  const card = cardNamed(page, "Media");
  const details = card.getByRole("button", { name: "Details" });
  await waitForHydration(details);
  await details.click();
  const sheet = page.getByTestId("project-detail-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole("heading", { name: /Media/ })).toBeVisible();
  await expect(page).toHaveURL((url) => url.pathname === "/projects" && url.searchParams.has("open"));
  return sheet;
}

/** Env key each project edits, so desktop and mobile never touch the same var. */
function envKeyFor(projectName: string): string {
  return projectName.startsWith("mobile") ? "PGID" : "PUID";
}

test.describe("projects", () => {
  test("dashboard shows project tiles", async ({ page }, testInfo) => {
    await page.goto("/");
    const tiles = page.getByTestId(/^project-tile-/);
    await expect(tiles.first()).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => tiles.count()).toBeGreaterThanOrEqual(6);
    for (const name of ["Media", "Immich", "Utilities"]) {
      await expect(
        tiles.filter({ has: page.getByText(name, { exact: true }) }),
        `tile for ${name}`,
      ).toHaveCount(1);
    }
    await expectNoHorizontalOverflow(page, "/");
    await saveScreenshot(page, testInfo, "home-apps");
  });

  test("projects page: cards, filter and search", async ({ page }, testInfo) => {
    await gotoProjects(page);
    await expect.poll(() => projectCards(page).count()).toBeGreaterThanOrEqual(6);
    for (const name of ["Media", "Immich", "Utilities"]) {
      await expect(cardNamed(page, name), `card for ${name}`).toHaveCount(1);
    }
    await expectNoHorizontalOverflow(page, "/projects");

    const filters = page.getByRole("group", { name: "Filter projects" });
    const folders = filters.getByRole("button", { name: "Folders", exact: true });
    await waitForHydration(folders);
    await folders.click();
    await expect(folders).toHaveAttribute("aria-pressed", "true");
    await expect(projectCards(page)).toHaveCount(1);
    await expect(cardNamed(page, "Utilities")).toHaveCount(1);

    await filters.getByRole("button", { name: "All", exact: true }).click();
    await expect.poll(() => projectCards(page).count()).toBeGreaterThanOrEqual(6);

    const search = page.getByRole("textbox", { name: "Search projects" });
    await typeInto(search, "jelly");
    await expect(projectCards(page)).toHaveCount(1);
    await expect(cardNamed(page, "Media")).toHaveCount(1);
    await expectNoHorizontalOverflow(page, "/projects (filtered)");
    await saveScreenshot(page, testInfo, "projects-search");

    await search.fill("");
    await expect.poll(() => projectCards(page).count()).toBeGreaterThanOrEqual(6);
  });

  test("import compose dialog opens", async ({ page }, testInfo) => {
    await gotoProjects(page);
    const add = page.getByTestId("add-project-button");
    await waitForHydration(add);
    await add.click();
    const dialog = page.getByRole("dialog", { name: "Import compose file" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel("Compose file path")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Import", exact: true })).toBeDisabled();
    await saveScreenshot(page, testInfo, "projects-import-dialog");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
  });

  test("Media details: logs and environment edit persists", async ({ page }, testInfo) => {
    await gotoProjects(page);
    let sheet = await openMediaSheet(page);

    // Containers (default tab)
    await expect(sheet.getByRole("tab", { name: "Containers" })).toHaveAttribute("aria-selected", "true");
    await expect(sheet.getByText("jellyfin", { exact: true }).first()).toBeVisible();
    await expectNoHorizontalOverflow(page, "/projects (sheet)");
    await saveScreenshot(page, testInfo, "project-sheet-containers");

    // Settings
    await sheet.getByRole("tab", { name: "Settings" }).click();
    await expect(sheet.getByLabel("Name", { exact: true })).toHaveValue("Media");
    await saveScreenshot(page, testInfo, "project-sheet-settings");

    // Logs
    await sheet.getByRole("tab", { name: "Logs" }).click();
    const viewer = sheet.getByTestId("logs-viewer");
    await expect(viewer).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => viewer.locator(":scope > div > div").count()).toBeGreaterThan(0);
    await expect(viewer).toContainText(/\S/);
    await saveScreenshot(page, testInfo, "project-sheet-logs");

    // Environment
    await sheet.getByRole("tab", { name: "Environment" }).click();
    await expect(sheet.getByTestId("env-save")).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => sheet.getByTestId(/^env-row-/).count()).toBeGreaterThanOrEqual(4);
    for (const key of ["TZ", "PUID", "PGID"]) {
      await expect(sheet.getByTestId(`env-row-${key}`)).toBeVisible();
    }

    const projectId = new URL(page.url()).searchParams.get("open");
    expect(projectId, "?open=<projectId> after opening the sheet").toBeTruthy();
    const key = envKeyFor(testInfo.project.name);
    const valueInput = (s: Locator) => s.getByTestId(`env-row-${key}`).getByLabel(/^Variable \d+ value$/);
    const original = await valueInput(sheet).inputValue();
    const edited = `e2e-${testInfo.project.name}-${Date.now()}`;

    try {
      await typeInto(valueInput(sheet), edited);
      await sheet.getByTestId("env-save").click();
      await expect(toast(page, "Environment saved").first()).toBeVisible();
      await saveScreenshot(page, testInfo, "project-sheet-environment");

      // Reload: ?open=<projectId> reopens the sheet.
      await page.reload();
      sheet = page.getByTestId("project-detail-sheet");
      await expect(sheet).toBeVisible({ timeout: 20_000 });
      await sheet.getByRole("tab", { name: "Environment" }).click();
      await expect(sheet.getByTestId("env-save")).toBeVisible({ timeout: 15_000 });
      await expect(valueInput(sheet)).toHaveValue(edited);
    } finally {
      // Restore the seed value via the API (keeps reruns against a reused
      // server clean without masking the original failure with UI errors).
      const envUrl = `/api/projects/${projectId}/env`;
      const current = await page.request.get(envUrl);
      if (current.ok()) {
        const { vars } = (await current.json()) as { vars: { key: string; value: string }[] };
        if (vars.some((v) => v.key === key && v.value !== original)) {
          const restored = vars.map((v) => (v.key === key ? { ...v, value: original } : v));
          const res = await page.request.put(envUrl, { data: { vars: restored } });
          expect(res.ok(), `restore ${key} via PUT ${envUrl}`).toBe(true);
        }
      }
    }
  });

  test("unsaved environment edits ask before the sheet closes", async ({ page }, testInfo) => {
    await gotoProjects(page);
    const sheet = await openMediaSheet(page);
    await sheet.getByRole("tab", { name: "Environment" }).click();
    const save = sheet.getByTestId("env-save");
    await expect(save).toBeVisible({ timeout: 15_000 });
    await expect(save).toBeDisabled();

    const key = envKeyFor(testInfo.project.name);
    const row = sheet.getByTestId(`env-row-${key}`);
    const value = row.getByLabel(/^Variable \d+ value$/);
    // Values are masked until revealed per row.
    await expect(value).toHaveAttribute("type", "password");
    await row.getByRole("button", { name: `Show value of ${key}` }).click();
    await expect(value).toHaveAttribute("type", "text");

    const edited = `unsaved-${Date.now()}`;
    await typeInto(value, edited);
    await expect(save).toBeEnabled();

    // Closing with unsaved edits asks first; "Keep editing" leaves everything as it was.
    await sheet.getByRole("button", { name: "Close", exact: true }).click();
    const prompt = page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
    await expect(prompt).toBeVisible();
    await saveScreenshot(page, testInfo, "project-sheet-discard-prompt");
    await prompt.getByRole("button", { name: "Keep editing" }).click();
    await expect(prompt).toBeHidden();
    await expect(sheet).toBeVisible();
    await expect(value).toHaveValue(edited);
    await expect(save).toBeEnabled();

    // "Discard changes" closes the sheet without saving.
    await sheet.getByRole("button", { name: "Close", exact: true }).click();
    await expect(prompt).toBeVisible();
    await prompt.getByRole("button", { name: "Discard changes" }).click();
    await expect(sheet).toBeHidden();
    await expect(page).toHaveURL((url) => url.pathname === "/projects" && !url.searchParams.has("open"));
  });

  test("group start/stop", async ({ page }, testInfo) => {
    await gotoProjects(page);
    const card = cardNamed(page, "Media");
    await expect(card).toHaveCount(1);
    const key = await cardKey(card);
    const start = page.getByTestId(`project-action-start-${key}`);
    const stop = page.getByTestId(`project-action-stop-${key}`);
    const restart = page.getByTestId(`project-action-restart-${key}`);
    for (const button of [start, stop, restart]) await expect(button).toBeVisible();
    await expectNoHorizontalOverflow(page, "/projects");

    if (isMobile(testInfo)) {
      // Read-only on mobile (desktop owns the stateful flow): enabled states
      // must match the group's live container states.
      const res = await page.request.get("/api/projects");
      expect(res.ok()).toBe(true);
      const { groups } = (await res.json()) as { groups: ApiGroup[] };
      const media = groups.find((g) => g.name === "Media");
      expect(media, "Media group in /api/projects").toBeTruthy();
      const states = media!.containers.map((c) => c.state);
      const allRunning = states.every((s) => s === "running");
      const allStopped = states.every((s) => s === "exited" || s === "created" || s === "dead");
      await (allRunning ? expect(start).toBeDisabled() : expect(start).toBeEnabled());
      await (allStopped ? expect(stop).toBeDisabled() : expect(stop).toBeEnabled());
      await expect(restart).toBeEnabled();
      await saveScreenshot(page, testInfo, "projects-actions");
      return;
    }

    test.skip(!isDesktop(testInfo), "stateful start/stop runs on desktop only");
    await waitForHydration(stop);

    // Normalise: make sure the whole group is running first.
    if (await start.isEnabled()) {
      await start.click();
      await expect(toast(page, "Started Media").first()).toBeVisible();
      await expect(start).toBeDisabled({ timeout: 15_000 });
    }

    await expect(stop).toBeEnabled();
    await stop.click();
    await expect(toast(page, "Stopped Media").first()).toBeVisible();
    await expect(start).toBeEnabled({ timeout: 15_000 });
    await expect(stop).toBeDisabled();
    await expect(card.getByText("0 of 4 running")).toBeVisible();

    await start.click();
    await expect(toast(page, "Started Media").first()).toBeVisible();
    await expect(stop).toBeEnabled({ timeout: 15_000 });
    await expect(start).toBeDisabled();
    await expect(card.getByText("4 of 4 running")).toBeVisible();
    await expect(page).toHaveURL(pathIs("/projects"));
  });
});
