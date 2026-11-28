import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import {
  dockNav,
  expectNoHorizontalOverflow,
  INSTANCE_TITLE,
  isDesktop,
  isMobile,
  mainNav,
  openMobileSidebar,
  pathIs,
  saveScreenshot,
  waitForHydration,
} from "./helpers";

interface Destination {
  /** Screenshot name suffix. */
  name: string;
  path: string;
  h1: string;
}

const HOME: Destination = { name: "home", path: "/", h1: INSTANCE_TITLE };
const PROJECTS: Destination = { name: "projects", path: "/projects", h1: "Projects" };
const DEBLOAT: Destination = { name: "debloat", path: "/debloat", h1: "Debloat" };
const SETTINGS_GENERAL: Destination = { name: "settings-general", path: "/settings", h1: "Settings" };
const SETTINGS_APPEARANCE: Destination = {
  name: "settings-appearance",
  path: "/settings/appearance",
  h1: "Appearance",
};
const SETTINGS_ACCOUNT: Destination = { name: "settings-account", path: "/settings/account", h1: "Account" };
const SETTINGS_ABOUT: Destination = { name: "settings-about", path: "/settings/about", h1: "About" };
const CLOUDFLARE: Destination = {
  name: "module-cloudflare",
  path: "/modules/cloudflare",
  h1: "Cloudflare",
};

/** Dock entries (accessible name → destination). */
const DOCK: { link: string; slug: string; dest: Destination }[] = [
  { link: "Home", slug: "home", dest: HOME },
  { link: "Projects", slug: "projects", dest: PROJECTS },
  { link: "Debloat", slug: "debloat", dest: DEBLOAT },
  { link: "Settings", slug: "settings", dest: SETTINGS_GENERAL },
];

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
  } else if (dest.path === "/settings/appearance") {
    await expect(page.getByRole("group", { name: "Wallpaper" })).toBeVisible();
  } else if (dest.path === "/settings/account") {
    await expect(page.getByLabel("Current password", { exact: true })).toBeVisible();
  } else if (dest.path === "/settings/about") {
    await expect(page.getByRole("main").getByText("Version", { exact: true })).toBeVisible();
  } else {
    // Scoped to the module card: the desktop sidebar also shows "Soon" badges.
    await expect(
      page.getByTestId("module-coming-soon").getByText("Coming soon", { exact: true }),
    ).toBeVisible();
  }
}

async function assertPage(page: Page, dest: Destination): Promise<void> {
  await expect(page).toHaveURL(pathIs(dest.path));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(dest.h1);
  await waitForContent(page, dest);
  // Exactly one main navigation is exposed at a time (dock or sidebar).
  await expect(mainNav(page)).toHaveCount(1);
  await expectNoHorizontalOverflow(page, dest.path);
}

async function assertActive(nav: Locator, linkName: string): Promise<void> {
  await expect(nav.getByRole("link", { name: linkName, exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  // Exactly one active entry (the shell marks active links with aria-current="page").
  await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
}

test.describe("navigation", () => {
  test("desktop: dock on Home, sidebar on every management page", async ({ page }, testInfo) => {
    test.skip(!isDesktop(testInfo), "sidebar is desktop-only; mobile covered by the dock test");

    await test.step("home", async () => {
      await page.goto("/");
      await assertPage(page, HOME);
      // Home has no sidebar: the dock is the main nav.
      const dock = mainNav(page);
      await expect(dock).toHaveAttribute("data-testid", "dock");
      await expect(dockNav(page)).toBeVisible();
      await expect(page.getByRole("navigation", { name: "Main", exact: true })).toHaveCount(0);
      await expect(page.getByTestId("sidebar-instance")).toHaveCount(0);
      await expect(dock.getByRole("link")).toHaveCount(DOCK.length);
      await expect(dock.getByTestId("dock-search")).toBeVisible();
      await assertActive(dock, "Home");
      await saveScreenshot(page, testInfo, HOME.name);
    });

    await test.step("dock → projects", async () => {
      const link = page.getByTestId("dock-projects");
      await waitForHydration(link);
      await link.click();
      await assertPage(page, PROJECTS);
      // Management pages: the dock is hidden at md+, the sidebar is the main nav.
      await expect(page.getByTestId("dock")).toBeHidden();
      const nav = mainNav(page);
      await expect(nav).not.toHaveAttribute("data-testid", "dock");
      // The sidebar nav is the "Main" landmark; the hidden dock is out of the a11y tree.
      await expect(page.getByRole("navigation", { name: "Main", exact: true })).toBeVisible();
      await expect(dockNav(page)).toHaveCount(0);
      for (const group of ["Home", "Modules", "Settings"]) {
        await expect(page.locator('[data-sidebar="group-label"]', { hasText: group }).first()).toBeVisible();
      }
      await assertActive(nav, "Projects");
      await saveScreenshot(page, testInfo, PROJECTS.name);
    });

    const sidebarSteps: { link: string; dest: Destination }[] = [
      { link: "Debloat", dest: DEBLOAT },
      { link: "General", dest: SETTINGS_GENERAL },
      { link: "Appearance", dest: SETTINGS_APPEARANCE },
      { link: "Account", dest: SETTINGS_ACCOUNT },
      { link: "About", dest: SETTINGS_ABOUT },
      { link: "Cloudflare", dest: CLOUDFLARE },
    ];
    for (const { link, dest } of sidebarSteps) {
      await test.step(`sidebar → ${dest.name}`, async () => {
        const nav = mainNav(page);
        await nav.getByRole("link", { name: link, exact: true }).click();
        await assertPage(page, dest);
        await assertActive(mainNav(page), link);
        await saveScreenshot(page, testInfo, dest.name);
      });
    }

    await test.step("sidebar → home", async () => {
      await mainNav(page).getByRole("link", { name: "Home", exact: true }).click();
      await assertPage(page, HOME);
      await expect(mainNav(page)).toHaveAttribute("data-testid", "dock");
    });
  });

  test("mobile: the dock reaches every main page, the sidebar sheet the rest", async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo), "dock-as-primary-nav is mobile; desktop covered by the sidebar test");

    await page.goto("/");
    await assertPage(page, HOME);
    const dock = page.getByTestId("dock");
    await expect(dock).toBeVisible();
    await expect(mainNav(page)).toHaveAttribute("data-testid", "dock");
    await expect(dockNav(page)).toBeVisible();
    await expect(dock.getByRole("link")).toHaveCount(DOCK.length);
    await expect(dock.getByTestId("dock-search")).toBeVisible();

    for (const { link, slug, dest } of DOCK) {
      await test.step(dest.name, async () => {
        if (dest.path !== "/") {
          const target = page.getByTestId(`dock-${slug}`);
          await waitForHydration(target);
          await target.click();
        }
        await assertPage(page, dest);
        await expect(dockNav(page)).toBeVisible();
        await assertActive(dockNav(page), link);
        await saveScreenshot(page, testInfo, dest.name);
      });
    }

    // Settings sub-pages: mobile section tabs; the dock keeps Settings active.
    for (const dest of [SETTINGS_APPEARANCE, SETTINGS_ACCOUNT, SETTINGS_ABOUT]) {
      await test.step(dest.name, async () => {
        const tabs = page.getByRole("navigation", { name: "Settings sections" });
        const tab = tabs.getByRole("link", { name: dest.h1, exact: true });
        await waitForHydration(tab);
        await tab.click();
        await assertPage(page, dest);
        await expect(tab).toHaveAttribute("aria-current", "page");
        await assertActive(page.getByTestId("dock"), "Settings");
        await saveScreenshot(page, testInfo, dest.name);
      });
    }

    await test.step(CLOUDFLARE.name, async () => {
      let sheet = await openMobileSidebar(page);
      await sheet.getByRole("link", { name: "Cloudflare", exact: true }).click();
      await expect(sheet).toBeHidden();

      await assertPage(page, CLOUDFLARE);
      // No dock entry is active on a module page...
      await expect(page.getByTestId("dock").locator('[aria-current="page"]')).toHaveCount(0);
      await saveScreenshot(page, testInfo, CLOUDFLARE.name);

      // ...but the module link inside the sidebar sheet is.
      sheet = await openMobileSidebar(page);
      await expect(sheet.getByRole("link", { name: "Cloudflare", exact: true })).toHaveAttribute(
        "aria-current",
        "page",
      );
      await page.keyboard.press("Escape");
      await expect(sheet).toBeHidden();
    });
  });

  test("skip link is the first tab stop and jumps to the content", async ({ page }, testInfo) => {
    test.skip(!isDesktop(testInfo), "keyboard navigation is a desktop affordance");
    for (const dest of [HOME, PROJECTS]) {
      await test.step(dest.name, async () => {
        await page.goto(dest.path);
        await assertPage(page, dest);
        const skip = page.getByRole("link", { name: "Skip to content" });
        await waitForHydration(skip);
        // Start from the document, not from wherever the last step left focus.
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await page.keyboard.press("Tab");
        await expect(skip).toBeFocused();
        await expect(skip).toBeVisible();
        await page.keyboard.press("Enter");
        // Exactly one <main> landmark per page, and it receives focus.
        await expect(page.getByRole("main")).toHaveCount(1);
        await expect(page.getByRole("main")).toBeFocused();
      });
    }
  });

  test("unknown URLs show the branded 404", async ({ page, consoleGuard }, testInfo) => {
    // Chromium logs the 404 document response itself as a console error
    // ("Failed to load resource: … status of 404"). That's the page working as intended.
    consoleGuard.allow(
      /Failed to load resource: the server responded with a status of 404/,
      "expected 404 document response for /does-not-exist",
    );
    const res = await page.goto("/does-not-exist");
    expect(res?.status()).toBe(404);
    const notFound = page.getByTestId("not-found");
    await expect(notFound).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
    await expectNoHorizontalOverflow(page, "/does-not-exist");
    await saveScreenshot(page, testInfo, "not-found");

    const back = notFound.getByRole("link", { name: "Back to Home" });
    await waitForHydration(back);
    await back.click();
    await expect(page).toHaveURL(pathIs("/"));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(INSTANCE_TITLE);
  });

  test("command menu opens with ⌘K and navigates", async ({ page }, testInfo) => {
    test.skip(!isDesktop(testInfo), "keyboard shortcut is a desktop affordance");

    await page.goto("/projects");
    await assertPage(page, PROJECTS);
    await waitForHydration(page.getByTestId("topbar-search"));
    await page.keyboard.press("ControlOrMeta+k");
    const menu = page.getByTestId("command-menu");
    await expect(menu).toBeVisible();
    // Projects load into the menu asynchronously.
    await expect(menu.getByTestId(/^command-project-/).first()).toBeVisible({ timeout: 20_000 });
    await saveScreenshot(page, testInfo, "command-menu");

    await page.keyboard.type("debloat");
    await page.keyboard.press("Enter");
    await expect(menu).toBeHidden();
    await assertPage(page, DEBLOAT);

    // The dock's Search item opens the same menu on Home.
    await page.goto("/");
    const search = page.getByTestId("dock-search");
    await waitForHydration(search);
    await search.click();
    await expect(page.getByTestId("command-menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("command-menu")).toBeHidden();
  });
});
