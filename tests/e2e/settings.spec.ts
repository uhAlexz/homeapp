import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import {
  expectNoHorizontalOverflow,
  INSTANCE_TITLE,
  isDesktop,
  saveScreenshot,
  toast,
  typeInto,
} from "./helpers";

async function saveSlogan(page: Page, slogan: string): Promise<void> {
  await page.goto("/settings");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Settings");
  const input = page.getByLabel("Slogan", { exact: true });
  await typeInto(input, slogan);
  await page.getByRole("button", { name: "Save branding" }).click();
  await expect(toast(page, "Settings saved").first()).toBeVisible();
}

test.describe("settings", () => {
  test("slogan change shows on the dashboard and is restored", async ({ page }, testInfo) => {
    test.skip(!isDesktop(testInfo), "mutates shared instance settings; desktop only to avoid races");

    await page.goto("/settings");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Settings");
    const sloganInput = page.getByLabel("Slogan", { exact: true });
    await expect(sloganInput).toBeVisible();
    const original = await sloganInput.inputValue();
    await expectNoHorizontalOverflow(page, "/settings");

    const edited = `E2E slogan ${Date.now()}`;
    try {
      await saveSlogan(page, edited);
      await saveScreenshot(page, testInfo, "settings-saved");

      await page.goto("/");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(INSTANCE_TITLE);
      await expect(page.getByText(edited, { exact: true })).toBeVisible();

      // Restore through the UI and verify the dashboard again.
      await saveSlogan(page, original);
      await page.goto("/");
      await expect(page.getByText(original, { exact: true })).toBeVisible();
      await expect(page.getByText(edited, { exact: true })).toHaveCount(0);
    } finally {
      // Safety net if the UI restore never ran (no-op when already restored).
      const res = await page.request.get("/api/settings");
      if (res.ok()) {
        const { settings } = (await res.json()) as { settings: { slogan: string } };
        if (settings.slogan !== original) {
          const patch = await page.request.patch("/api/settings", { data: { slogan: original } });
          expect(patch.ok(), "restore slogan via PATCH /api/settings").toBe(true);
        }
      }
    }
  });
});
