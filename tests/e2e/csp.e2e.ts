/**
 * CSP browser check (issue #11, plan task Q4). NOT part of `npm test`.
 *
 *   npm run build:prod                      (once; builds frontend/dist in production mode)
 *   npx tsx tests/e2e/csp.e2e.ts [--shots <dir>] [--chromium <path>]   (or CHROMIUM_PATH=...)
 *
 * Serves frontend/dist from the real backend (in process, mock services, no key, no network) and drives headless
 * Chromium at 390 px and 1440 px (deviceScaleFactor 1) through: landing `/`, `/login`, `/signup`, a mock meeting
 * (start, live transcript, end, finished view with downloads) and the past-meetings page `/app`. Every
 * `securitypolicyviolation` event, CSP console message, page error and failed same-origin request is a finding.
 *
 * Header caveat: Chromium treats http://127.0.0.1 as a secure-enough origin only without
 * `upgrade-insecure-requests`, so the backend is started with an http PUBLIC_BASE_URL. That drops exactly three
 * things from the production header set: HSTS, `upgrade-insecure-requests` and the `wss://<host>` entry of
 * connect-src. Everything else (script-src 'self', style-src with 'unsafe-inline', worker-src, ...) is production.
 * Exit code 1 when anything is found.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '@p01/backend';
import { createSpeechServices } from '@p01/speech';
import { chromium, type Page } from 'playwright';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIST = join(ROOT, 'frontend', 'dist');
if (!existsSync(join(DIST, 'index.html'))) throw new Error('frontend/dist missing: run `npm run build:prod` first');
const args = process.argv.slice(2);
const shotDir = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : undefined;
if (shotDir) mkdirSync(shotDir, { recursive: true });

const port = await new Promise<number>((resolve, reject) => {
  const s = createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); });
});
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), 'p01-csp-'));
const app = await createApp({
  env: {
    HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dataDir, MOCK_MODE: 'true', AUTH_REQUIRED: 'true', LOG_LEVEL: 'error',
    PUBLIC_BASE_URL: base, ALLOWED_ORIGINS: base, TRUST_PROXY: 'loopback', DAILY_COST_LIMIT_USD: '50',
    LIVE_NOTES: 'true', LIVE_NOTES_INTERVAL_MS: '1000', LIVE_NOTES_MIN_NEW_SEGMENTS: '1',
  },
  services: createSpeechServices({ MOCK_MODE: 'true' }),
  frontendDistDir: DIST,
});

const findings: string[] = [];
const checked: string[] = [];
const csp = (await fetch(`${base}/`)).headers.get('content-security-policy');
console.log(`page CSP: ${csp}`);

async function note(page: Page, label: string): Promise<void> {
  const events = await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp ?? []).catch(() => [] as string[]);
  for (const e of events) findings.push(`${label}: violation ${e}`);
  checked.push(label);
  console.log(`  ${label}: ${events.length} violations`);
  await page.evaluate(() => { (window as unknown as { __csp: string[] }).__csp = []; }).catch(() => undefined);
  if (shotDir) await page.screenshot({ path: join(shotDir, `${label.replace(/[^a-z0-9]+/gi, '-')}.png`), timeout: 20_000 }).catch(() => undefined);
}

const MEDIA = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const executablePath = args.includes('--chromium') ? args[args.indexOf('--chromium') + 1] : process.env.CHROMIUM_PATH;
const browser = await chromium.launch({ headless: true, args: MEDIA, ...(executablePath ? { executablePath } : {}) });
try {
  for (const [w, h] of [[390, 844], [1440, 900]] as const) {
    const tag = `${w}px`;
    console.log(`viewport ${w}x${h}`);
    const context = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, permissions: ['microphone'], acceptDownloads: true });
    await context.addInitScript(() => {
      const w = window as unknown as { __csp: string[] };
      w.__csp = [];
      document.addEventListener('securitypolicyviolation', (e) => {
        w.__csp.push(`${e.violatedDirective} blocked=${e.blockedURI} source=${e.sourceFile}:${e.lineNumber}`);
      });
    });
    const page = await context.newPage();
    page.on('console', (m) => {
      const t = m.text();
      if (/content security policy|refused to (load|execute|apply|connect|create|frame)|violates the following/i.test(t)) findings.push(`${tag}: console: ${t.slice(0, 300)}`);
    });
    page.on('pageerror', (e) => findings.push(`${tag}: pageerror: ${e.message.slice(0, 200)}`));
    page.on('requestfailed', (r) => {
      if (r.url().startsWith(base) && !/ERR_ABORTED/.test(r.failure()?.errorText ?? '')) findings.push(`${tag}: request failed ${r.url()} ${r.failure()?.errorText}`);
    });
    page.on('response', (r) => {
      if (r.url().startsWith(base) && r.status() >= 400 && !/\/api\/(auth\/me|me)/.test(r.url())) console.log(`  note: ${r.status()} ${r.url().replace(base, '')}`);
    });

    await page.goto(`${base}/`, { waitUntil: 'load' });
    await page.waitForTimeout(2500); // lazy three.js chunk, fonts, GSAP
    await page.mouse.wheel(0, 1500);
    await page.waitForTimeout(800);
    await note(page, `${tag} /`);

    await page.goto(`${base}/login`);
    await page.waitForSelector('h1');
    await note(page, `${tag} /login`);

    await page.goto(`${base}/signup`);
    await page.getByLabel('Name', { exact: true }).fill('CSP check');
    await page.getByLabel('Email').fill(`csp-${w}@example.com`);
    await page.getByLabel('Password', { exact: true }).fill('password-123');
    await note(page, `${tag} /signup`);
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.waitForURL('**/app');
    await page.waitForSelector('h1');
    await note(page, `${tag} /app (home)`);

    await page.goto(`${base}/app/new`);
    const start = page.getByRole('button', { name: 'Start meeting' });
    await start.waitFor();
    await page.waitForTimeout(600);
    await note(page, `${tag} /app/new`);
    const tab = page.getByLabel('Meeting tab');
    if ((await tab.count()) && (await tab.isEnabled()) && (await tab.isChecked())) await tab.uncheck({ force: true });
    const consent = page.getByRole('checkbox', { name: /informed|consent|notice/i });
    if (await consent.count()) await consent.first().check({ force: true }).catch(() => undefined);
    await start.scrollIntoViewIfNeeded();
    await start.click();
    const stop = page.getByRole('button', { name: 'End and summarize' });
    await stop.waitFor({ timeout: 30_000 });
    await page.waitForFunction(() => document.querySelectorAll('.ts-row').length >= 3, undefined, { timeout: 60_000 });
    await note(page, `${tag} mock meeting (live)`);
    const notesButton = page.getByRole('button', { name: 'Live notes' });
    if (await notesButton.count()) { await notesButton.click(); await page.waitForTimeout(1500); await note(page, `${tag} mock meeting (live notes)`); }
    await stop.click();
    await page.getByRole('heading', { name: 'Meeting finished' }).waitFor({ timeout: 60_000 });
    await page.locator('.dl-export button, .dl .mn-button').first().waitFor({ timeout: 60_000 });
    await page.waitForTimeout(800);
    await note(page, `${tag} mock meeting (finished)`);
    // Blob downloads must work under the CSP.
    const dl = page.locator('.dl a, .dl button').first();
    if (await dl.count()) {
      const download = await Promise.all([page.waitForEvent('download', { timeout: 10_000 }).catch(() => null), dl.click().catch(() => undefined)]).then(([d]) => d);
      console.log(`  download: ${download ? download.suggestedFilename() : 'none triggered'}`);
      await note(page, `${tag} mock meeting (after download)`);
    }

    await page.goto(`${base}/app`);
    await page.waitForSelector('h1');
    await page.waitForTimeout(800);
    await note(page, `${tag} past meetings`);
    await context.close();
  }
} finally {
  await browser.close();
  await app.close();
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`\nchecked ${checked.length} page states`);
if (findings.length === 0) console.log('CSP findings: 0');
else { console.log(`CSP findings: ${findings.length}`); for (const f of [...new Set(findings)]) console.log(`  ${f}`); }
process.exit(findings.length === 0 ? 0 : 1);
