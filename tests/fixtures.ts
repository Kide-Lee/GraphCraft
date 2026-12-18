import { expect, test as base, type BrowserContext, type Page } from '@playwright/test';

/**
 * Helium (Chromium 151) segfaults as soon as a BrowserContext is closed, which
 * happens after every single Playwright test. When RL_SHARED_CONTEXT is set
 * (playwright.config.ts does that for Helium), the whole worker keeps one
 * context alive and every test just gets a fresh page inside it. Each page
 * starts with empty local storage so tests stay isolated.
 *
 * Any other browser keeps the regular per-test context behaviour.
 */
const sharedContext = process.env.RL_SHARED_CONTEXT === '1';

type WorkerFixtures = { sharedContext: BrowserContext };

async function clearLocalStorage(context: BrowserContext, page: Page, baseURL: string | undefined): Promise<void> {
  if (!baseURL) return;
  let origin: string;
  try {
    origin = new URL(baseURL).origin;
  } catch {
    return;
  }
  try {
    const session = await context.newCDPSession(page);
    await session.send('Storage.clearDataForOrigin', { origin, storageTypes: 'local_storage' });
    await session.detach();
  } catch {
    // Not Chromium or CDP unavailable: fall back to clearing after navigation.
    await page.goto('/').catch(() => undefined);
    await page.evaluate(() => localStorage.clear()).catch(() => undefined);
  }
}

export const test = sharedContext
  ? base.extend<{ page: Page }, WorkerFixtures>({
      sharedContext: [
        async ({ browser }, use) => {
          const context = await browser.newContext();
          await use(context);
          // Deliberately never closed: closing it crashes Helium. The browser
          // goes away with the worker, which tears the context down safely.
        },
        { scope: 'worker' },
      ],
      context: async ({ sharedContext }, use) => {
        await use(sharedContext);
      },
      page: async ({ sharedContext, baseURL }, use) => {
        const page = await sharedContext.newPage();
        await clearLocalStorage(sharedContext, page, baseURL);
        try {
          await use(page);
        } finally {
          await page.close();
        }
      },
    })
  : base;

export { expect };
