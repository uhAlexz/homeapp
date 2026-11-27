import { test, expect } from "./fixtures";
import { expectNoHorizontalOverflow, isMobile, mainNav, pathIs } from "./helpers";

interface ManifestIcon {
  src: string;
  sizes: string;
  type?: string;
  purpose?: string;
}

interface Manifest {
  name?: string;
  short_name?: string;
  start_url?: string;
  display?: string;
  icons?: ManifestIcon[];
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Width/height from the PNG IHDR chunk (bytes 16–19 and 20–23, big-endian). */
function pngSize(buf: Buffer): { width: number; height: number } {
  expect(buf.length, "PNG too short").toBeGreaterThanOrEqual(24);
  expect(buf.subarray(0, 8).equals(PNG_SIGNATURE), "PNG signature").toBe(true);
  expect(buf.subarray(12, 16).toString("ascii"), "first chunk is IHDR").toBe("IHDR");
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

test.describe("pwa", () => {
  test("manifest is valid and every icon is a correctly sized PNG", async ({ request }) => {
    const res = await request.get("/manifest.webmanifest");
    expect(res.status()).toBe(200);
    const manifest = JSON.parse(await res.text()) as Manifest;

    expect(typeof manifest.name).toBe("string");
    expect(manifest.name!.length).toBeGreaterThan(0);
    expect(typeof manifest.short_name).toBe("string");
    expect(manifest.short_name!.length).toBeGreaterThan(0);
    expect(manifest.start_url).toBe("/");
    expect(manifest.display).toBe("standalone");

    const icons = manifest.icons ?? [];
    const sizes = icons.map((i) => i.sizes);
    expect(sizes).toContain("192x192");
    expect(sizes).toContain("512x512");
    expect(
      icons.some((i) => (i.purpose ?? "").split(/\s+/).includes("maskable")),
      "an icon with purpose maskable",
    ).toBe(true);

    for (const icon of icons) {
      await test.step(`${icon.src} (${icon.sizes})`, async () => {
        const iconRes = await request.get(icon.src);
        expect(iconRes.status()).toBe(200);
        expect(iconRes.headers()["content-type"]).toContain("image/png");
        const { width, height } = pngSize(await iconRes.body());
        const [w, h] = icon.sizes.split(/\s+/)[0].split("x").map(Number);
        expect({ width, height }).toEqual({ width: w, height: h });
      });
    }
  });

  test("service worker script is served", async ({ request }) => {
    const res = await request.get("/sw.js");
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toMatch(/javascript/);
    expect(await res.text()).toContain("addEventListener");
  });

  test.describe("in the browser", () => {
    // Needs a real service worker (fixtures.ts blocks them by default because
    // the app reloads itself when a worker first activates).
    test.use({ serviceWorkers: "allow" });

    test("service worker controls the page after reload", async ({ page }) => {
      await page.goto("/");
      await expect(page).toHaveURL(pathIs("/"));

      // The app may reload itself once the new worker activates
      // (sw-register.tsx), so evaluations are retried through navigations.
      await expect
        .poll(
          () =>
            page
              .evaluate(async () => {
                const reg = await navigator.serviceWorker.getRegistration();
                return reg?.active?.state ?? "none";
              })
              .catch(() => "navigating"),
          { timeout: 30_000, message: "service worker never activated" },
        )
        .toBe("activated");

      await page.waitForLoadState("load");
      // Tolerate the app's own one-time reload interrupting ours.
      await page.reload().catch(() => page.waitForLoadState("load"));
      await expect
        .poll(
          () => page.evaluate(() => navigator.serviceWorker.controller !== null).catch(() => false),
          { timeout: 15_000, message: "navigator.serviceWorker.controller is null after reload" },
        )
        .toBe(true);
    });
  });

  test("head has apple-touch-icon, theme-color and viewport-fit=cover", async ({ page }) => {
    await page.goto("/");
    // <head> has no roles; attribute selectors are the only way in.
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute("href", /\/icons\/180/);
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", /^#[0-9a-fA-F]{6}$/);
    await expect(page.locator('meta[name="viewport"]')).toHaveAttribute("content", /viewport-fit=cover/);
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", /manifest\.webmanifest/);
  });

  test("dock touch targets are at least 44x44", async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo), "touch targets are checked at the mobile viewport");
    // Home dock: four links + Search. Management dock: the four links only.
    for (const [path, expected] of [
      ["/", 5],
      ["/projects", 4],
    ] as const) {
      await test.step(path, async () => {
        await page.goto(path);
        await expect(page).toHaveURL(pathIs(path));
        const dock = page.getByTestId("dock");
        await expect(dock).toBeVisible();
        await expect(mainNav(page)).toHaveAttribute("data-testid", "dock");
        const targets = [...(await dock.getByRole("link").all()), ...(await dock.getByRole("button").all())];
        expect(targets.length).toBe(expected);
        for (const target of targets) {
          await expect(target).toBeVisible();
          const box = await target.boundingBox();
          const label = (await target.getAttribute("aria-label")) ?? "?";
          expect(box, `bounding box for ${label}`).not.toBeNull();
          expect(box!.width, `${label} width`).toBeGreaterThanOrEqual(44);
          expect(box!.height, `${label} height`).toBeGreaterThanOrEqual(44);
        }
        await expectNoHorizontalOverflow(page, path);
      });
    }
  });
});
