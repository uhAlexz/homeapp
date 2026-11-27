import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import {
  expectNoHorizontalOverflow,
  INSTANCE_TITLE,
  isMobile,
  mainNav,
  pathIs,
  saveScreenshot,
  waitForHydration,
} from "./helpers";

interface Destination {
  /** Screenshot name suffix. */
  name: string;
  path: string;
  /** Accessible name of the nav link. */
  link: string;
  h1: string;
}

const MAIN: Destination[] = [
  { name: "home", path: "/", link: "Home", h1: INSTANCE_TITLE },
  { name: "projects", path: "/projects", link: "Projects", h1: "Projects" },
  { name: "debloat", path: "/debloat", link: "Debloat", h1: "Debloat" },
  { name: "settings", path: "/settings", link: "Settings", h1: "Settings" },
];

const CLOUDFLARE: Destination = {
  name: "module-cloudflare",
  path: "/modules/cloudflare",
  link: "Cloudflare",
  h1: "Cloudflare",
};

/** Waits for the page-specific async content so screenshots are representative. */
async function waitForContent(page: Page, dest: Destination): Promise<void> {
  if (dest.path === "/") {
    await expect(page.getByTestId(/^project-tile-/).first()).toBeVisible({ timeout: 20_000 });
  } else if (dest.path === "/projects") {
    await expect(page.getByTestId(/^project-card-/).first()).toBeVisible({ timeout: 20_000 });
  } else if (dest.path === "/debloat") {
    await expect(page.getByTestId("debloat-total")).toBeVisible({ timeout: 40_000 });
  } else if (dest.path === "/settings") {
    await expect(page.getByLabel("Title", { exact: true })).toBeVisible();
  } else {
    // Scoped to <main>: the desktop sidebar also has a "Coming soon" group label.
    await expect(page.getByRole("main").getByText("Coming soon", { exact: true })).toBeVisible();
  }
}

async function assertPage(page: Page, dest: Destination): Promise<void> {
  await expect(page).toHaveURL(pathIs(dest.path));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(dest.h1);
  await waitForContent(page, dest);
  await expectNoHorizontalOverflow(page, dest.path);
}

async function assertActive(page: Page, linkName: string): Promise<void> {
  const nav = mainNav(page);
  await expect(nav.getByRole("link", { name: linkName, exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  // Exactly one active entry (the shell marks active links with aria-current="page").
  await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
}

test.describe("navigation", () => {
  test("desktop sidebar visits every main page", async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), "sidebar is desktop-only; mobile covered by the bottom-nav test");

    await page.goto("/");
    const nav = mainNav(page);
    await expect(nav).toBeVisible();
    // The bottom nav is hidden on desktop.
    await expect(page.getByRole("button", { name: "More", exact: true })).toBeHidden();

    for (const dest of MAIN) {
      await test.step(dest.name, async () => {
        if (dest.path !== "/") {
          await nav.getByRole("link", { name: dest.link, exact: true }).click();
        }
        await assertPage(page, dest);
        await assertActive(page, dest.link);
        await saveScreenshot(page, testInfo, dest.name);
      });
    }

    await test.step(CLOUDFLARE.name, async () => {
      await nav.getByRole("link", { name: CLOUDFLARE.link, exact: true }).click();
      await assertPage(page, CLOUDFLARE);
      await assertActive(page, CLOUDFLARE.link);
      await saveScreenshot(page, testInfo, CLOUDFLARE.name);
    });
  });

  test("mobile bottom nav and More sheet visit every main page", async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo), "bottom nav is mobile-only; desktop covered by the sidebar test");

    await page.goto("/");
    const nav = mainNav(page);
    await expect(nav).toBeVisible();
    // Bottom nav: four links + More.
    await expect(nav.getByRole("link")).toHaveCount(MAIN.length);
    await expect(nav.getByRole("button", { name: "More", exact: true })).toBeVisible();

    for (const dest of MAIN) {
      await test.step(dest.name, async () => {
        if (dest.path !== "/") {
          await nav.getByRole("link", { name: dest.link, exact: true }).click();
        }
        await assertPage(page, dest);
        await assertActive(page, dest.link);
        await saveScreenshot(page, testInfo, dest.name);
      });
    }

    await test.step(CLOUDFLARE.name, async () => {
      const more = nav.getByRole("button", { name: "More", exact: true });
      await waitForHydration(more);
      await more.click();
      const sheet = page.getByRole("dialog", { name: "More" });
      await expect(sheet).toBeVisible();
      await sheet.getByRole("link", { name: CLOUDFLARE.link, exact: true }).click();
      await expect(sheet).toBeHidden();

      await assertPage(page, CLOUDFLARE);
      // No bottom-nav entry is active on a module page...
      await expect(nav.locator('[aria-current="page"]')).toHaveCount(0);
      await saveScreenshot(page, testInfo, CLOUDFLARE.name);

      // ...but the module link inside the More sheet is.
      await more.click();
      await expect(sheet).toBeVisible();
      await expect(sheet.getByRole("link", { name: CLOUDFLARE.link, exact: true })).toHaveAttribute(
        "aria-current",
        "page",
      );
      await page.keyboard.press("Escape");
      await expect(sheet).toBeHidden();
    });
  });
});
