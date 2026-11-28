import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import {
  expectNoHorizontalOverflow,
  INSTANCE_TITLE,
  isDesktop,
  pathIs,
  saveScreenshot,
  toast,
  typeInto,
  waitForHydration,
} from "./helpers";

async function saveSlogan(page: Page, slogan: string): Promise<void> {
  await page.goto("/settings");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Settings");
  const input = page.getByLabel("Slogan", { exact: true });
  await typeInto(input, slogan);
  await page.getByRole("button", { name: "Save identity" }).click();
  await expect(toast(page, "Settings saved").first()).toBeVisible();
}

test.describe("settings", () => {
  test("Save stays disabled until something changes", async ({ page }) => {
    await page.goto("/settings");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Settings");
    const slogan = page.getByLabel("Slogan", { exact: true });
    const save = page.getByRole("button", { name: "Save identity" });
    await waitForHydration(save);
    const original = await slogan.inputValue();
    await expect(save).toBeDisabled();

    await typeInto(slogan, `${original} (edited)`);
    await expect(save).toBeEnabled();
    await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();

    // Typing the saved value back makes the form clean again (nothing is saved).
    await typeInto(slogan, original);
    await expect(save).toBeDisabled();
    await expect(page.getByText("Unsaved changes", { exact: true })).toHaveCount(0);

    await page.goto("/settings/appearance");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Appearance");
    for (const name of ["Save logo", "Save wallpaper", "Save accent", "Save login message"]) {
      await expect(page.getByRole("button", { name }), name).toBeDisabled();
    }
  });

  test("wrong current password is reported under that field", async ({ page, consoleGuard }, testInfo) => {
    // The API answers a wrong current password with a 400 (field: "current");
    // Chromium logs every non-2xx fetch as a console error. Allow exactly that.
    consoleGuard.allow(
      /Failed to load resource: the server responded with a status of 400/,
      "expected 400 from POST /api/account/password with a wrong current password",
    );
    await page.goto("/settings/account");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Account");
    const current = page.getByLabel("Current password", { exact: true });
    const next = page.getByLabel("New password", { exact: true });
    const confirm = page.getByLabel("Confirm new password", { exact: true });
    const submit = page.getByRole("button", { name: "Change password" });

    await typeInto(current, "definitely-not-the-password");
    await typeInto(next, "brand-new-passphrase-123");
    await typeInto(confirm, "brand-new-passphrase-123");
    await expect(submit).toBeEnabled();
    await submit.click();

    // The message is tied to the current-password input (aria-describedby) and it gets focus.
    await expect(current).toHaveAttribute("aria-invalid", "true");
    await expect(current).toHaveAccessibleDescription(/Current password is incorrect/);
    await expect(current).toBeFocused();
    await expect(next).not.toHaveAttribute("aria-invalid", "true");
    await expect(page).toHaveURL(pathIs("/settings/account"));
    await saveScreenshot(page, testInfo, "settings-account-error");

    // Editing the field clears its error.
    await typeInto(current, "another-guess");
    await expect(current).not.toHaveAttribute("aria-invalid", "true");
    // Leave the form clean so the beforeunload guard can't interfere with teardown.
    for (const input of [current, next, confirm]) await typeInto(input, "");
  });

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
