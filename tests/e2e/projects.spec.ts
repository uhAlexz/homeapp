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

/** "Details" on the Media card goes to the project page (the v2 sheet is retired). */
async function openMediaPage(page: Page): Promise<void> {
  const details = cardNamed(page, "Media").getByRole("link", { name: "Details" });
  await waitForHydration(details);
  await details.click();
  await page.waitForURL(pathIs("/projects/media"));
  await expect(page.getByTestId("project-page")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Media");
}

/** The Media stack's id, for API-side cleanup. */
async function mediaStackId(page: Page): Promise<string> {
  const res = await page.request.get("/api/projects/media");
  expect(res.ok(), "GET /api/projects/media").toBe(true);
  const { stacks } = (await res.json()) as { stacks: { id: string }[] };
  expect(stacks.length).toBeGreaterThan(0);
  return stacks[0].id;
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
    // A container name only Media has (templates.spec deploys another Jellyfin).
    await typeInto(search, "sonarr");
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

  test("Details opens the project page; Environment edit persists", async ({ page }, testInfo) => {
    await gotoProjects(page);
    await openMediaPage(page);

    await page.getByTestId("project-tab-environment").click();
    await page.waitForURL(pathIs("/projects/media/environment"));
    const save = page.getByTestId("project-env-save");
    await expect(save).toBeVisible({ timeout: 15_000 });
    for (const key of ["TZ", "PUID", "PGID"]) {
      await expect(page.getByTestId(`project-env-row-${key}`)).toBeVisible();
    }

    const stackId = await mediaStackId(page);
    const key = envKeyFor(testInfo.project.name);
    const valueInput = () => page.getByTestId(`project-env-row-${key}`).getByLabel(/^Variable \d+ value$/);
    const original = await valueInput().inputValue();
    const edited = `e2e-${testInfo.project.name}-${Date.now()}`;

    try {
      await typeInto(valueInput(), edited);
      await save.click();
      await expect(toast(page, "Environment saved").first()).toBeVisible();

      // The tab is its own URL: a reload lands back on it with the saved value.
      await page.reload();
      await expect(page.getByTestId("project-env-save")).toBeVisible({ timeout: 20_000 });
      await expect(valueInput()).toHaveValue(edited);
    } finally {
      // Restore the seed value via the API (keeps reruns against a reused server clean).
      const envUrl = `/api/stacks/${stackId}/env`;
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

  test("unsaved environment edits ask before leaving the tab", async ({ page }, testInfo) => {
    await page.goto("/projects/media/environment");
    const save = page.getByTestId("project-env-save");
    await expect(save).toBeVisible({ timeout: 15_000 });
    await expect(save).toBeDisabled();

    const key = envKeyFor(testInfo.project.name);
    const row = page.getByTestId(`project-env-row-${key}`);
    const value = row.getByLabel(/^Variable \d+ value$/);
    // Values are masked until revealed per row.
    await expect(value).toHaveAttribute("type", "password");
    await row.getByRole("button", { name: `Show value of ${key}` }).click();
    await expect(value).toHaveAttribute("type", "text");

    const edited = `unsaved-${Date.now()}`;
    await typeInto(value, edited);
    await expect(save).toBeEnabled();

    // Leaving with unsaved edits asks first; "Keep editing" leaves everything as it was.
    await page.getByTestId("project-tab-containers").click();
    const prompt = page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
    await expect(prompt).toBeVisible();
    await saveScreenshot(page, testInfo, "project-env-discard-prompt");
    await prompt.getByRole("button", { name: "Keep editing" }).click();
    await expect(prompt).toBeHidden();
    await expect(page).toHaveURL(pathIs("/projects/media/environment"));
    await expect(value).toHaveValue(edited);
    await expect(save).toBeEnabled();

    // "Discard changes" goes where the user was headed, without saving.
    await page.getByTestId("project-tab-containers").click();
    await expect(prompt).toBeVisible();
    await prompt.getByRole("button", { name: "Discard changes" }).click();
    await page.waitForURL(pathIs("/projects/media/containers"));
    await page.getByTestId("project-tab-environment").click();
    await expect(page.getByTestId(`project-env-row-${key}`).getByLabel(/^Variable \d+ value$/)).not.toHaveValue(edited, {
      timeout: 15_000,
    });
  });

  test("right-click a project card for its actions", async ({ page }) => {
    await gotoProjects(page);
    const card = cardNamed(page, "Media");
    await waitForHydration(card.getByRole("link", { name: "Details" }));
    await card.getByRole("heading", { name: "Media", exact: true }).click({ button: "right" });
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    for (const item of ["Restart", "Open details", "View logs"]) {
      await expect(menu.getByRole("menuitem", { name: item, exact: true })).toBeVisible();
    }
    await menu.getByRole("menuitem", { name: "Open details", exact: true }).click();
    await page.waitForURL(pathIs("/projects/media"));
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
