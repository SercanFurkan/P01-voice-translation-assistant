/**
 * Headless screenshots of the past-meetings and account screens in demo mode (fake data, no backend).
 * Usage: node frontend/scripts/shoot-meetings.mjs <outDir>
 * Needs `npm run build:demo -w @p01/frontend` first (serves frontend/dist through `vite preview`).
 */
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const out = process.argv[2];
if (!out) throw new Error('Usage: shoot-meetings.mjs <outDir>');
mkdirSync(out, { recursive: true });

const root = fileURLToPath(new URL('..', import.meta.url));
const port = 4179;
const base = `http://127.0.0.1:${port}`;
const server = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { cwd: root, stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 50; i++) {
  try { if ((await fetch(base)).ok) break; } catch { /* not up yet */ }
  await sleep(200);
}

const browser = await chromium.launch();
const sizes = [{ w: 390, h: 844 }, { w: 1440, h: 900 }];
const schemes = ['light', 'dark'];

try {
  for (const { w, h } of sizes) {
    for (const scheme of schemes) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme, reducedMotion: 'reduce' });
      const page = await ctx.newPage();
      const shot = (name) => page.screenshot({ path: `${out}/${name}-${w}-${scheme === 'dark' ? 'darkpref' : 'light'}.png` });
      const go = async (path, ready) => {
        await page.goto(`${base}${path}`);
        await page.waitForSelector(ready, { timeout: 8000 });
        await page.evaluate(() => document.fonts.ready);
      };

      await page.goto(`${base}/signup`);
      await page.fill('input[name=name]', 'Ana Kaya');
      await page.fill('input[name=email]', 'ana@example.com');
      await page.fill('input[name=password]', 'correct horse');
      await page.click('button[type=submit]');
      await page.waitForURL('**/app');

      await go('/app/meetings', '.meetings-row:not(.meetings-skeleton__row)');
      await shot('list');

      // Rename in place.
      await page.click('.meetings-row:first-child [aria-label^="Rename"]');
      await page.fill('.meetings-rename input', 'Açılış planı: İstanbul ofisi, mart');
      await page.click('.meetings-rename button[type=submit]', { trial: true });
      await shot('rename');

      // Rename validation error.
      await page.fill('.meetings-rename input', '');
      await page.click('.meetings-rename button[type=submit]');
      await page.waitForSelector('.mn-field__error');
      await shot('rename-error');

      // Delete confirmation.
      await go('/app/meetings', '.meetings-row:not(.meetings-skeleton__row)');
      await page.click('.meetings-row:nth-child(2) [aria-label^="Delete"]');
      await page.waitForSelector('dialog[open]');
      await shot('delete');

      // Search with highlights.
      await go('/app/meetings', '.meetings-row:not(.meetings-skeleton__row)');
      await page.fill('input[type=search]', 'istanbul');
      await page.click('button:has-text("Search")');
      await page.waitForSelector('.meetings-hit mark');
      await shot('search');

      await page.fill('input[type=search]', 'a');
      await page.click('button:has-text("Search")');
      await page.waitForSelector('text=Type at least 2 letters or digits.');
      await shot('search-hint');

      await page.fill('input[type=search]', 'zzzz');
      await page.click('button:has-text("Search")');
      await page.waitForSelector('text=Nothing found');
      await shot('search-empty');

      // Filters with no match.
      await go('/app/meetings?language=fr', 'text=No meetings match these filters');
      await shot('filtered-empty');

      for (const mode of ['empty', 'error', 'unavailable']) {
        await go(`/app/meetings?demo-meetings=${mode}`, mode === 'empty' ? 'text=No meetings yet' : mode === 'error' ? 'text=Could not load your meetings' : 'text=Past meetings are not available here');
        await shot(`state-${mode}`);
      }

      await go('/app/meetings?demo-meetings=many', '.meetings-row:not(.meetings-skeleton__row)');
      await page.click('button:has-text("Load more")');
      await page.waitForFunction(() => document.querySelectorAll('.meetings-row:not(.meetings-skeleton__row)').length > 20);
      await page.evaluate(() => document.querySelector('.meetings-more')?.scrollIntoView({ block: 'end' }));
      await shot('load-more');

      await go('/app/account', '.account-card');
      await shot('account');
      await page.click('button:has-text("Delete account")');
      await page.waitForSelector('dialog[open]');
      await page.fill('dialog input[type=password]', 'wrong');
      await page.check('dialog input[type=checkbox]');
      await shot('account-delete');

      await ctx.close();
    }
  }
} finally {
  await browser.close();
  server.kill();
}
