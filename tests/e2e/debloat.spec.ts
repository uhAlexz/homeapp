import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import {
  exactBytesFromTitle,
  expectNoHorizontalOverflow,
  isDesktop,
  saveScreenshot,
  toast,
  waitForHydration,
} from "./helpers";

const CATEGORIES = [
  "exitedContainers",
  "danglingImages",
  "unusedImages",
  "orphanedVolumes",
  "buildCache",
] as const;

async function gotoDebloat(page: Page): Promise<Locator> {
  await page.goto("/debloat");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Debloat");
  const total = page.getByTestId("debloat-total");
  await expect(total).toBeVisible({ timeout: 40_000 });
  return total;
}

function historyEntries(page: Page): Locator {
  return page.getByTestId("debloat-history").getByTestId("debloat-history-row");
}

async function waitForHistoryLoaded(page: Page): Promise<void> {
  const history = page.getByTestId("debloat-history");
  await expect(
    history.getByRole("table").or(history.getByText("No cleanups yet", { exact: false })),
  ).toBeVisible({ timeout: 20_000 });
}

/** Clicks a (tri-state) checkbox until it reports unchecked. */
async function uncheck(checkbox: Locator): Promise<void> {
  for (let i = 0; i < 3; i++) {
    if ((await checkbox.getAttribute("aria-checked")) === "false") return;
    await checkbox.click();
  }
  await expect(checkbox).toHaveAttribute("aria-checked", "false");
}

test.describe("debloat", () => {
  test("total and categories render", async ({ page }, testInfo) => {
    const total = await gotoDebloat(page);
    expect(await exactBytesFromTitle(total)).toBeGreaterThan(0);
    await expect(total).toHaveText(/\d/);

    for (const category of CATEGORIES) {
      await expect(page.getByTestId(`debloat-category-${category}`), category).toBeVisible();
    }
    await expect(page.getByTestId(/^debloat-category-/)).toHaveCount(CATEGORIES.length);
    await expect.poll(() => page.getByTestId(/^debloat-item-/).count()).toBeGreaterThan(0);
    await expect(page.getByTestId("debloat-cleanup-button")).toBeVisible();
    await waitForHistoryLoaded(page);

    await expectNoHorizontalOverflow(page, "/debloat");
    await saveScreenshot(page, testInfo, "debloat");
  });

  test("clean up a single dangling image", async ({ page }, testInfo) => {
    test.skip(!isDesktop(testInfo), "destructive cleanup runs on desktop only");

    const total = await gotoDebloat(page);
    await waitForHistoryLoaded(page);
    const beforeBytes = await exactBytesFromTitle(total);
    const beforeHistory = await historyEntries(page).count();

    const dangling = page.getByTestId("debloat-category-danglingImages");
    const items = dangling.getByTestId(/^debloat-item-/);
    test.skip((await items.count()) === 0, "no dangling images left (already cleaned on this server)");

    // Deselect everything, category by category.
    for (const category of CATEGORIES) {
      const selectAll = page
        .getByTestId(`debloat-category-${category}`)
        .getByRole("checkbox", { name: /^Select all / });
      if (await selectAll.isDisabled()) continue; // empty category
      await waitForHydration(selectAll);
      await uncheck(selectAll);
    }
    await expect(page.getByText("Nothing selected", { exact: true })).toBeVisible();
    await expect(page.getByTestId("debloat-cleanup-button")).toBeDisabled();

    // Select exactly one dangling image.
    const item = items.first();
    const itemTestId = (await item.getAttribute("data-testid"))!;
    const itemCheckbox = item.getByRole("checkbox");
    await itemCheckbox.click();
    await expect(itemCheckbox).toHaveAttribute("aria-checked", "true");
    await expect(page.getByText("1 item selected", { exact: true })).toBeVisible();
    await saveScreenshot(page, testInfo, "debloat-before");

    await page.getByTestId("debloat-cleanup-button").click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("1 dangling image");
    await saveScreenshot(page, testInfo, "debloat-confirm");
    await page.getByTestId("debloat-confirm-button").click();

    await expect(toast(page, /Cleaned up/).first()).toBeVisible({ timeout: 20_000 });
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("debloat-result")).toContainText("1 item removed");
    await expect(historyEntries(page)).toHaveCount(beforeHistory + 1, { timeout: 15_000 });
    // Newest first; the Removed column reads "1 item".
    await expect(
      historyEntries(page).first().getByRole("cell", { name: "1 item", exact: true }),
    ).toBeVisible();

    // The fresh plan no longer has the item and the total went down.
    await expect(page.getByTestId(itemTestId)).toHaveCount(0);
    await expect.poll(() => exactBytesFromTitle(total)).toBeLessThan(beforeBytes);

    await expectNoHorizontalOverflow(page, "/debloat (after cleanup)");
    await saveScreenshot(page, testInfo, "debloat-after");
  });
});
