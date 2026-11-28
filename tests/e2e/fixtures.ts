// Shared test fixture for every Home e2e spec.
//
// - `storageState` defaults to the admin session in tests/e2e/.auth/admin.json.
//   If the file is missing or its session is no longer valid (the e2e server
//   wipes ./data-e2e on every run), a worker-scoped fixture onboards / logs in
//   once and rewrites it. With the `setup` project wired (see auth.setup.ts)
//   the file is always fresh and this fallback is a cheap validity check.
// - `consoleGuard` (auto) records console errors + uncaught page errors from
//   every page in the test's context(s) and fails the test at teardown if any
//   were seen. Nothing is ignored globally; a test may explicitly allow a
//   specific, expected message via `consoleGuard.allow(pattern, reason)`.
// - Service workers are blocked by default (`serviceWorkers: 'block'`): keeps
//   every test on network responses (no cached shell) and avoids the "new
//   version" toast from src/components/sw-register.tsx covering the UI.
//   pwa.spec.ts opts back in with `test.use({ serviceWorkers: 'allow' })`.
import { existsSync } from "node:fs";
import {
  test as base,
  expect,
  type APIRequest,
  type Browser,
  type BrowserContext,
  type TestInfo,
} from "@playwright/test";
import { AUTH_FILE, ensureAdminSession, saveAuthState } from "./helpers";

const FALLBACK_BASE_URL = "http://localhost:3100";

export class ConsoleGuard {
  private readonly seen: string[] = [];
  private readonly allowed: { pattern: RegExp; reason: string }[] = [];

  /** Collect console errors and page errors from every page in `context`. */
  watch(context: BrowserContext, tag = "page"): void {
    context.on("console", (msg) => {
      if (msg.type() !== "error") return;
      const loc = msg.location();
      const where = loc.url ? ` (${loc.url}${loc.lineNumber ? `:${loc.lineNumber}` : ""})` : "";
      this.seen.push(`[${tag} console.error] ${msg.text()}${where}`);
    });
    context.on("weberror", (webError) => {
      const err = webError.error();
      this.seen.push(`[${tag} pageerror] ${err.name}: ${err.message}`);
    });
  }

  /** Explicitly expect one kind of error in the current test (documented in the report). */
  allow(pattern: RegExp, reason: string): void {
    this.allowed.push({ pattern, reason });
  }

  get messages(): readonly string[] {
    return this.seen;
  }

  assertClean(testInfo: TestInfo): void {
    const unexpected: string[] = [];
    for (const message of this.seen) {
      const hit = this.allowed.find((a) => a.pattern.test(message));
      if (hit) {
        testInfo.annotations.push({
          type: "allowed-console-error",
          description: `${hit.reason}: ${message}`,
        });
      } else {
        unexpected.push(message);
      }
    }
    expect(unexpected, "console errors / page errors during the test").toEqual([]);
  }
}

async function storageStateIsValid(request: APIRequest, baseURL: string): Promise<boolean> {
  if (!existsSync(AUTH_FILE)) return false;
  const api = await request.newContext({ baseURL, storageState: AUTH_FILE });
  try {
    const res = await api.get("/api/settings");
    return res.ok();
  } catch {
    return false;
  } finally {
    await api.dispose();
  }
}

async function createAdminState(browser: Browser, baseURL: string): Promise<void> {
  const context = await browser.newContext({
    baseURL,
    serviceWorkers: "block",
    storageState: { cookies: [], origins: [] },
  });
  try {
    const page = await context.newPage();
    await ensureAdminSession(page);
    await saveAuthState(page);
  } finally {
    await context.close();
  }
}

type TestFixtures = {
  consoleGuard: ConsoleGuard;
  /**
   * Creates a brand-new context with *no* session, using this project's
   * viewport / mobile emulation. Watched by consoleGuard, closed after the test.
   */
  anonContext: () => Promise<BrowserContext>;
};

type WorkerFixtures = {
  adminStorageState: string;
};

export const test = base.extend<TestFixtures, WorkerFixtures>({
  // serviceWorkers is already an option fixture in PlaywrightTestOptions —
  // override the value directly (no { option: true } tuple allowed).
  serviceWorkers: "block",

  adminStorageState: [
    async ({ browser, playwright }, use, workerInfo) => {
      const baseURL = workerInfo.project.use.baseURL ?? FALLBACK_BASE_URL;
      if (!(await storageStateIsValid(playwright.request, baseURL))) {
        await createAdminState(browser, baseURL);
      }
      await use(AUTH_FILE);
    },
    { scope: "worker" },
  ],

  storageState: async ({ adminStorageState }, use) => {
    await use(adminStorageState);
  },

  consoleGuard: [
    async ({ context }, use, testInfo) => {
      const guard = new ConsoleGuard();
      guard.watch(context);
      await use(guard);
      guard.assertClean(testInfo);
    },
    { auto: true },
  ],

  anonContext: async (
    { browser, consoleGuard, baseURL, viewport, isMobile, hasTouch, userAgent, deviceScaleFactor },
    use,
  ) => {
    const created: BrowserContext[] = [];
    await use(async () => {
      const context = await browser.newContext({
        baseURL: baseURL ?? FALLBACK_BASE_URL,
        viewport,
        isMobile,
        hasTouch,
        userAgent,
        deviceScaleFactor,
        serviceWorkers: "block",
        storageState: { cookies: [], origins: [] },
      });
      consoleGuard.watch(context, `anon-${created.length + 1}`);
      created.push(context);
      return context;
    });
    for (const context of created) await context.close();
  },
});

export { expect };
