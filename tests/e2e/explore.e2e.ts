/**
 * Click-through UI exploration (mock mode only). NOT part of `npm test` (vitest only picks up
 * test/**\/*.test.ts). Run:  npx tsx tests/e2e/explore.e2e.ts [scenario ...]
 * Scenarios: main | translate-fail | summary-fail | stt-drop | denied | keyboard   (default: all)
 * It spawns its own backend (MOCK_MODE=true forced) per scenario on a free port; the frontend must be built.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = join(ROOT, 'data', 'ui-bugs');
mkdirSync(join(OUT, 'baseline'), { recursive: true });

interface Finding { scenario: string; slug: string; detail: string; shot?: string }
const findings: Finding[] = [];
const coverage: string[] = [];
let scenarioName = '';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (m: string) => console.log(`[${scenarioName}] ${m}`);
const ok = (control: string, result = 'OK') => { coverage.push(`${scenarioName} | ${control} | ${result}`); log(`${control}: ${result}`); };

async function shot(page: Page, rel: string) {
  const file = join(OUT, rel);
  mkdirSync(dirname(file), { recursive: true });
  await page.screenshot({ path: file, fullPage: true }).catch(() => undefined);
  return file;
}
async function bug(page: Page, slug: string, detail: string) {
  const shotPath = await shot(page, `raw-${scenarioName}-${slug}.png`);
  findings.push({ scenario: scenarioName, slug, detail, shot: shotPath });
  log(`BUG ${slug}: ${detail}`);
}

async function startServer(port: number, faults?: object): Promise<ChildProcess> {
  const env = { ...process.env, MOCK_MODE: 'true', PORT: String(port), HOST: '127.0.0.1', ALLOWED_ORIGINS: `http://127.0.0.1:${port},http://localhost:${port}` } as Record<string, string>;
  if (faults) env.MOCK_FAULTS = JSON.stringify(faults); else delete env.MOCK_FAULTS;
  const child = spawn('npm', ['run', 'start', '-w', 'backend'], { cwd: ROOT, env, stdio: 'ignore' });
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/api/config`)).ok) return child; } catch { /* retry */ }
    await sleep(500);
  }
  child.kill();
  throw new Error('server did not start');
}
function killTree(child: ChildProcess) { try { child.kill('SIGTERM'); } catch { /* */ } }

const FLAGS = [
  '--use-fake-ui-for-media-stream',
  '--use-fake-device-for-media-stream',
  '--auto-accept-this-tab-capture',
  '--auto-select-desktop-capture-source=Entire screen',
  '--enable-features=GetDisplayMediaSetAutoSelectAllScreens',
];

async function launch(extraFlags: string[] = FLAGS): Promise<Browser> {
  try { return await chromium.launch({ channel: 'chrome', headless: false, args: extraFlags }); }
  catch { return await chromium.launch({ headless: true, args: extraFlags }); }
}

interface Watch { consoleErrors: string[]; failed: string[]; downloads: string[] }
function watch(page: Page): Watch {
  const w: Watch = { consoleErrors: [], failed: [], downloads: [] };
  page.on('console', (m) => { if (m.type() === 'error') w.consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => w.consoleErrors.push(`pageerror: ${e.message}`));
  page.on('response', (r) => { if (r.status() >= 400) w.failed.push(`${r.status()} ${r.url()}`); });
  page.on('requestfailed', (r) => w.failed.push(`FAILED ${r.url()} ${r.failure()?.errorText}`));
  return w;
}

/** Generic per-state audit: horizontal overflow, unnamed interactive elements, tiny targets. */
async function audit(page: Page, label: string) {
  const res = await page.evaluate(() => {
    const doc = document.documentElement;
    const overflowX = doc.scrollWidth - doc.clientWidth;
    const wide: string[] = [];
    for (const el of Array.from(document.querySelectorAll('body *'))) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && (r.right > window.innerWidth + 1) && getComputedStyle(el).position !== 'fixed') {
        const cls = (el as HTMLElement).className?.toString().slice(0, 40);
        wide.push(`${el.tagName}.${cls}`);
        if (wide.length > 4) break;
      }
    }
    const unnamed: string[] = [];
    for (const el of Array.from(document.querySelectorAll('button, a[href], select, input, [role=button]'))) {
      const h = el as HTMLElement;
      const name = (h.getAttribute('aria-label') || h.getAttribute('aria-labelledby') || h.innerText || h.getAttribute('title') || '').trim();
      const labelled = (el as HTMLInputElement).labels?.length;
      if (!name && !labelled) unnamed.push(`${el.tagName}.${h.className?.toString().slice(0, 30)}`);
    }
    const small: string[] = [];
    for (const el of Array.from(document.querySelectorAll('button, a[href]'))) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && (r.height < 24 || r.width < 24)) small.push(`${(el as HTMLElement).innerText?.slice(0, 20) || el.getAttribute('aria-label')} ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    return { overflowX, wide, unnamed, small };
  });
  if (res.overflowX > 1) await bug(page, `overflow-${label}`, `horizontal overflow ${res.overflowX}px at ${page.viewportSize()?.width}px (${label}); elements: ${res.wide.join(', ')}`);
  if (res.unnamed.length) await bug(page, `unnamed-${label}`, `controls without accessible name: ${res.unnamed.join(', ')}`);
  if (res.small.length) log(`note small targets (${label}): ${res.small.join('; ')}`);
}

async function newPage(browser: Browser, url: string, vw: number, scheme: 'light' | 'dark', opts: { deny?: boolean; denyMic?: boolean } = {}) {
  const ctx = await browser.newContext({
    viewport: { width: vw, height: vw < 500 ? 800 : 900 },
    colorScheme: scheme,
    acceptDownloads: true,
    permissions: opts.deny ? [] : ['microphone'],
  });
  if (opts.denyMic) await ctx.addInitScript(() => {
    const md = navigator.mediaDevices;
    const orig = md.getUserMedia.bind(md);
    md.getUserMedia = (c?: MediaStreamConstraints) => (c && c.audio && !c.video
      ? Promise.reject(new DOMException('Permission denied', 'NotAllowedError')) : orig(c));
  });
  const page = await ctx.newPage();
  const w = watch(page);
  await page.goto(url);
  await page.waitForSelector('h1');
  return { ctx, page, w };
}

async function checkDownload(page: Page, locator: ReturnType<Page['locator']>, label: string) {
  const href = await locator.getAttribute('href');
  if (!href) { await bug(page, `dl-nohref-${label}`, `${label}: no href`); return; }
  const res = await page.request.get(new URL(href, page.url()).toString());
  const cd = res.headers()['content-disposition'] ?? '';
  const body = await res.body();
  const good = res.status() === 200 && body.length > 0 && /attachment/i.test(cd);
  if (!good) await bug(page, `dl-${label}`, `${label}: status=${res.status()} bytes=${body.length} content-disposition="${cd}" href=${href}`);
  else ok(`download ${label}`, `OK (${body.length} bytes, ${cd})`);
  try {
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 5000 }), locator.click()]);
    const name = dl.suggestedFilename();
    ok(`download click ${label}`, `OK (${name})`);
  } catch (e) { await bug(page, `dl-click-${label}`, `click did not trigger a download: ${(e as Error).message.slice(0, 80)}`); }
}

const text = (p: Page, t: string | RegExp) => p.getByText(t).first();

async function waitSegments(page: Page, n: number, ms = 30000) {
  await page.waitForFunction((c) => document.querySelectorAll('li.segment').length >= c, n, { timeout: ms }).catch(() => undefined);
  return page.locator('li.segment').count();
}

/* ---------------------------------------------------------------- scenarios */

async function scenarioMain(browser: Browser, url: string) {
  // Setup screen across viewports/themes
  for (const vw of [1440, 390, 320]) for (const scheme of ['light', 'dark'] as const) {
    const { ctx, page, w } = await newPage(browser, url, vw, scheme);
    await shot(page, `baseline/setup-${vw}-${scheme}.png`);
    await audit(page, `setup-${vw}-${scheme}`);
    if (w.consoleErrors.length) await bug(page, `console-setup-${vw}-${scheme}`, w.consoleErrors.join(' | '));
    if (w.failed.length) await bug(page, `net-setup-${vw}-${scheme}`, w.failed.join(' | '));
    await ctx.close();
  }
  ok('setup renders at 1440/390/320 light+dark (audit)');
  ok('theme toggle', 'not reachable: no theme toggle exists in UI; theme follows prefers-color-scheme (emulated)');

  for (const vw of [1440, 390]) {
    const scheme = vw === 1440 ? 'light' : 'dark';
    const { ctx, page, w } = await newPage(browser, url, vw, scheme);
    // font size
    for (const s of ['A', 'A+', 'A++', 'A+++']) {
      const b = page.getByRole('button', { name: /Yazı boyutu/ }).filter({ hasText: new RegExp(`^${s.replace(/\+/g, '\\+')}$`) });
      await b.click();
      const pressed = await b.getAttribute('aria-pressed');
      const font = await page.locator('.app').getAttribute('data-font');
      ok(`font ${s} @${vw}`, pressed === 'true' ? `OK (data-font=${font})` : 'BUG not pressed');
      if (pressed !== 'true') await bug(page, `font-${s}`, `font button ${s} not aria-pressed after click`);
    }
    await page.getByRole('button', { name: /Yazı boyutu/ }).first().click();
    // selects
    const src = page.getByLabel('Konuşulan dil'); const tgt = page.getByLabel('Çeviri dili');
    const langs = await src.locator('option').evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value));
    for (const code of langs) { await src.selectOption(code); }
    ok(`source select all ${langs.length} langs @${vw}`);
    await src.selectOption('tr'); await tgt.selectOption('en');
    await page.getByRole('button', { name: 'Dillerin yerini değiştir' }).click();
    const s1 = await src.inputValue(), t1 = await tgt.inputValue();
    if (s1 === 'en' && t1 === 'tr') ok(`swap @${vw}`); else await bug(page, 'swap', `swap gave ${s1}/${t1}`);
    await tgt.selectOption('en');
    // same language -> blocked
    await src.selectOption('en');
    const startBtn = page.getByRole('button', { name: /Çeviriyi başlat/ });
    const dis = await startBtn.isDisabled();
    const msg = await page.locator('.setup-problem').textContent().catch(() => null);
    await shot(page, `baseline/setup-same-language-${vw}.png`);
    if (dis && msg) ok(`same-language validation @${vw}`, `OK ("${msg}")`); else await bug(page, 'same-lang', `start enabled with same languages (disabled=${dis})`);
    await src.selectOption('tr'); await tgt.selectOption('en');
    // bidirectional
    const bi = page.getByLabel('İki yönlü çeviri');
    await bi.check({ force: true }).catch(() => undefined);
    const biState = await bi.isChecked();
    ok(`bidirectional toggle @${vw}`, biState ? 'OK' : 'BUG');
    await bi.uncheck({ force: true }).catch(() => undefined);
    // toggles: both off -> blocked
    const mic = page.getByLabel('Mikrofon'); const tab = page.getByLabel('Toplantı sekmesi');
    await mic.uncheck({ force: true }); await tab.uncheck({ force: true });
    const disBoth = await startBtn.isDisabled();
    await shot(page, `baseline/setup-no-sources-${vw}.png`);
    if (disBoth) ok(`no-source validation @${vw}`); else await bug(page, 'no-source', 'start enabled with no audio source');
    await mic.check({ force: true }); await tab.check({ force: true });
    ok(`mic/tab toggles @${vw}`);
    // clicking the visible switch (not the hidden input)
    await page.locator('label.toggle--source').first().click();
    const afterLabelClick = await mic.isChecked();
    ok(`mic toggle via label click @${vw}`, afterLabelClick === false ? 'OK' : 'BUG');
    await page.locator('label.toggle--source').first().click();
    await shot(page, `baseline/setup-ready-${vw}.png`);
    await ctx.close();
  }

  // Full live session at both viewports
  for (const [vw, scheme] of [[1440, 'light'], [390, 'dark']] as const) {
    const { ctx, page, w } = await newPage(browser, url, vw, scheme);
    await page.getByLabel('Konuşulan dil').selectOption('tr');
    await page.getByLabel('Çeviri dili').selectOption('en');
    const t0 = Date.now();
    await page.getByRole('button', { name: /Çeviriyi başlat/ }).click();
    await shot(page, `baseline/starting-${vw}.png`).catch(() => undefined);
    const live = await page.getByRole('button', { name: 'Bitir ve özetle' }).waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    if (!live) { await bug(page, 'start-no-live', `session never became live (${vw}); body: ${(await page.locator('main').innerText()).slice(0, 300)}`); await ctx.close(); continue; }
    ok(`start button @${vw}`, `OK (${Date.now() - t0}ms to live)`);
    await audit(page, `live-empty-${vw}`);
    await shot(page, `baseline/live-empty-${vw}-${scheme}.png`);
    const n = await waitSegments(page, 2, 40000);
    ok(`segments appear @${vw}`, n >= 2 ? `OK (${n})` : `BUG only ${n}`);
    if (n < 2) await bug(page, 'no-segments', `only ${n} segments after 40s with fake mic`);
    await shot(page, `baseline/live-segments-${vw}-${scheme}.png`);
    await audit(page, `live-${vw}`);

    // mic mute/unmute
    const micBtn = page.locator('button.mic-control');
    if (await micBtn.count()) {
      const before = await micBtn.getAttribute('aria-pressed');
      await micBtn.click(); const after = await micBtn.getAttribute('aria-pressed');
      await shot(page, `baseline/live-muted-${vw}.png`);
      await micBtn.click(); const back = await micBtn.getAttribute('aria-pressed');
      ok(`mute/unmute @${vw}`, before === 'true' && after === 'false' && back === 'true' ? 'OK' : `BUG ${before}/${after}/${back}`);
      if (!(before === 'true' && after === 'false' && back === 'true')) await bug(page, 'mute', `aria-pressed sequence ${before}/${after}/${back}`);
    } else await bug(page, 'no-mic-button', 'mic control missing in live');
    // reshare
    const reshare = page.getByRole('button', { name: 'Sekme sesini paylaş' });
    const tabState = await page.locator('.source-state').allInnerTexts();
    log(`tab state: ${tabState.join(' / ')}; reshare visible: ${await reshare.count()}`);
    if (await reshare.count()) { await reshare.click(); await sleep(1500); ok(`share tab again @${vw}`, 'clicked'); await shot(page, `baseline/live-reshare-${vw}.png`); }
    else ok(`share tab again @${vw}`, `not shown (tab state: ${tabState.join('/')})`);
    // downloads during session
    const compact = page.locator('.downloads--compact a');
    if (await compact.count() === 2) {
      await checkDownload(page, compact.nth(0), `live-md-${vw}`);
      await checkDownload(page, compact.nth(1), `live-txt-${vw}`);
    } else await bug(page, 'live-downloads-missing', `compact download links: ${await compact.count()}`);
    // jump to live
    await waitSegments(page, 8, 60000);
    const scroller = page.locator('.transcript');
    await scroller.evaluate((e) => { e.scrollTop = 0; e.dispatchEvent(new Event('scroll')); });
    await sleep(300);
    const jump = page.getByRole('button', { name: 'En yeni satıra git' });
    if (await jump.count()) {
      await shot(page, `baseline/live-jump-${vw}.png`);
      await jump.click();
      const atBottom = await scroller.evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight < 60);
      ok(`jump-to-live @${vw}`, atBottom && !(await jump.count()) ? 'OK' : 'BUG');
      if (!atBottom) await bug(page, 'jump', 'jump button did not scroll to bottom');
    } else ok(`jump-to-live @${vw}`, 'not reachable: transcript did not overflow (too few segments)');
    // stop
    const stop = page.getByRole('button', { name: 'Bitir ve özetle' });
    await stop.click();
    await sleep(150);
    await shot(page, `baseline/ending-${vw}.png`);
    const endedOk = await page.getByRole('heading', { name: 'Toplantı tamamlandı' }).waitFor({ timeout: 30000 }).then(() => true).catch(() => false);
    if (!endedOk) { await bug(page, 'no-end', 'ended heading not shown within 30s'); await ctx.close(); continue; }
    ok(`stop @${vw}`, 'OK');
    await page.getByText('Özet hazırlanıyor').waitFor({ timeout: 1000 }).then(() => shot(page, `baseline/ended-summary-pending-${vw}.png`)).catch(() => undefined);
    await page.getByRole('heading', { name: 'Öne çıkanlar' }).waitFor({ timeout: 30000 }).catch(() => undefined);
    await shot(page, `baseline/ended-${vw}-${scheme}.png`);
    await audit(page, `ended-${vw}`);
    const md = page.getByRole('link', { name: 'Dökümü indir (.md)' }); const txt = page.getByRole('link', { name: 'Dökümü indir (.txt)' });
    await checkDownload(page, md, `ended-md-${vw}`); await checkDownload(page, txt, `ended-txt-${vw}`);
    const sum = page.getByRole('link', { name: 'Özeti indir (.md)' });
    if (await sum.count()) await checkDownload(page, sum, `summary-md-${vw}`); else await bug(page, 'summary-download-missing', 'summary download link missing after summary');
    const bodyText = await page.locator('main').innerText();
    if (/undefined|\[object|NaN/.test(bodyText)) await bug(page, 'garbage-text', 'rendered text contains undefined/NaN/[object]');
    const latency = await page.locator('.pill[title]').first().getAttribute('title').catch(() => null);
    log(`latency tooltip: ${latency}`);
    await page.getByRole('button', { name: /Yeni toplantı/ }).click();
    const back = await page.getByRole('button', { name: /Çeviriyi başlat/ }).waitFor({ timeout: 5000 }).then(() => true).catch(() => false);
    ok(`new session @${vw}`, back ? 'OK' : 'BUG');
    if (!back) await bug(page, 'new-session', 'new session did not return to setup');
    if (w.consoleErrors.length) await bug(page, `console-session-${vw}`, w.consoleErrors.join(' | '));
    if (w.failed.length) await bug(page, `net-session-${vw}`, w.failed.join(' | '));
    await ctx.close();
  }
}

async function scenarioTranslateFail(browser: Browser, url: string) {
  const { ctx, page, w } = await newPage(browser, url, 1440, 'light');
  await page.getByRole('button', { name: /Çeviriyi başlat/ }).click();
  await page.getByRole('button', { name: 'Bitir ve özetle' }).waitFor({ timeout: 15000 });
  await waitSegments(page, 4, 60000);
  const retry = page.locator('.translation--failed .link-btn').first();
  const has = await retry.waitFor({ timeout: 30000 }).then(() => true).catch(() => false);
  await shot(page, 'baseline/live-translation-failed-1440.png');
  if (!has) { await bug(page, 'no-failed-translation', 'translateFailEvery=2 produced no failed translation with retry link'); }
  else {
    const before = await page.locator('.translation--failed').count();
    await retry.click(); await sleep(1500);
    const afterCount = await page.locator('.translation--failed').count();
    ok('translation retry link', `clicked (failed before=${before}, after=${afterCount})`);
    await shot(page, 'baseline/live-translation-retry-1440.png');
  }
  await page.getByRole('button', { name: 'Bitir ve özetle' }).click();
  await page.getByRole('heading', { name: 'Toplantı tamamlandı' }).waitFor({ timeout: 30000 }).catch(() => undefined);
  await sleep(2000);
  await shot(page, 'baseline/ended-translation-failed-1440.png');
  const finishedFailed = await page.locator('.translation--failed').count();
  log(`ended: failed translations visible=${finishedFailed}, retry links=${await page.locator('.translation--failed .link-btn').count()}`);
  if (w.consoleErrors.length) await bug(page, 'console-tfail', w.consoleErrors.join(' | '));
  await ctx.close();
}

async function scenarioSummaryFail(browser: Browser, url: string) {
  const { ctx, page, w } = await newPage(browser, url, 1440, 'light');
  await page.getByRole('button', { name: /Çeviriyi başlat/ }).click();
  await page.getByRole('button', { name: 'Bitir ve özetle' }).waitFor({ timeout: 15000 });
  await waitSegments(page, 2, 40000);
  await page.getByRole('button', { name: 'Bitir ve özetle' }).click();
  await page.getByRole('heading', { name: 'Toplantı tamamlandı' }).waitFor({ timeout: 30000 });
  const retry = page.getByRole('button', { name: 'Özeti tekrar oluştur' });
  const has = await retry.waitFor({ timeout: 30000 }).then(() => true).catch(() => false);
  await shot(page, 'baseline/ended-summary-failed-1440.png');
  await audit(page, 'summary-failed');
  if (!has) { await bug(page, 'no-summary-retry', 'summaryError fault shows no retry button'); }
  else {
    await retry.click(); await sleep(300);
    await shot(page, 'baseline/ended-summary-retrying-1440.png');
    await sleep(3000);
    const still = await retry.count();
    ok('Retry summary', still ? 'clicked; fault persists (expected, summaryError is permanent) -> button shown again' : 'clicked; button gone');
    if (!still && !(await page.getByRole('heading', { name: 'Öne çıkanlar' }).count())) await bug(page, 'summary-retry-limbo', 'after retry neither retry button nor summary shown');
  }
  await checkDownload(page, page.getByRole('link', { name: 'Dökümü indir (.md)' }), 'ended-md-after-summary-fail');
  if (w.consoleErrors.length) log(`console errors: ${w.consoleErrors.join(' | ')}`);
  await ctx.close();
}

async function scenarioSttDrop(browser: Browser, url: string) {
  const { ctx, page, w } = await newPage(browser, url, 1440, 'light');
  await page.getByRole('button', { name: /Çeviriyi başlat/ }).click();
  await page.getByRole('button', { name: 'Bitir ve özetle' }).waitFor({ timeout: 15000 });
  for (let i = 0; i < 12; i++) {
    await sleep(1000);
    const st = await page.locator('.status-bar').innerText().catch(() => '');
    if (/Yeniden|Kullanılamıyor|kesildi/.test(st) || (await page.locator('.banner').count())) { await shot(page, `baseline/live-stt-drop-${i}.png`); break; }
  }
  await sleep(6000);
  await shot(page, 'baseline/live-after-stt-drop-1440.png');
  const banners = await page.locator('.banner').allInnerTexts();
  log(`banners: ${JSON.stringify(banners)}; status: ${(await page.locator('.status-bar').innerText()).replace(/\n/g, ' ')}`);
  coverage.push(`${scenarioName} | banner dismiss | ${banners.length ? 'see below' : 'no banner appeared'}`);
  const dismiss = page.locator('.banner button[aria-label]').first();
  if (await dismiss.count()) { await dismiss.click(); await sleep(200); ok('banner dismiss', (await page.locator('.banner').count()) < banners.length ? 'OK' : 'BUG'); }
  await audit(page, 'stt-drop');
  const segs = await page.locator('li.segment').count();
  log(`segments after drop: ${segs}`);
  await page.getByRole('button', { name: 'Bitir ve özetle' }).click();
  await page.getByRole('heading', { name: /Toplantı/ }).nth(0).waitFor({ timeout: 30000 }).catch(() => undefined);
  await sleep(1500);
  await shot(page, 'baseline/ended-after-stt-drop-1440.png');
  if (w.consoleErrors.length) log(`console errors: ${w.consoleErrors.join(' | ')}`);
  await ctx.close();
}

async function scenarioDenied(url: string) {
  // No fake-ui flag: with permissions=[] getUserMedia is denied automatically in headless/automation.
  const browser = await launch(); // full FLAGS so tab capture still works; mic denial is injected below
  const { ctx, page, w } = await newPage(browser, url, 1440, 'light', { deny: true, denyMic: true });
  await page.getByLabel('Toplantı sekmesi').uncheck({ force: true });
  await page.getByRole('button', { name: /Çeviriyi başlat/ }).click();
  await sleep(3000);
  await shot(page, 'baseline/error-mic-denied-1440.png');
  const banners = await page.locator('.banner').allInnerTexts();
  log(`after mic denied: banners=${JSON.stringify(banners)}; stop visible=${await page.getByRole('button', { name: /Bitir ve özetle|Başlatmayı iptal/ }).count()}`);
  if (!banners.length) await bug(page, 'denied-no-banner', 'mic permission denied produced no banner/message');
  else ok('mic permission denied', `banner: ${banners[0].replace(/\n/g, ' ')}`);
  const tabOnly = page.getByRole('button', { name: 'Yalnızca sekme sesini kullan' });
  if (await tabOnly.count()) {
    await tabOnly.click();
    const live = await page.getByRole('button', { name: 'Bitir ve özetle' }).waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
    await shot(page, 'baseline/error-mic-denied-tab-only.png');
    ok('banner action "tab only"', live ? 'OK (session live without mic)' : 'BUG no live session');
    if (!live) await bug(page, 'tab-only', 'tab-only action did not start a session');
    else {
      const micBtn = await page.locator('button.mic-control').count();
      if (micBtn) await bug(page, 'tab-only-mic', 'mic control shown though mic was denied/disabled');
    }
  }
  // Second round on a fresh load: Retry action ("Tekrar dene") while permission is still denied.
  await page.reload(); await page.waitForSelector('h1');
  await page.getByLabel('Mikrofon').check({ force: true }); await page.getByLabel('Toplantı sekmesi').uncheck({ force: true });
  await page.getByRole('button', { name: /Çeviriyi başlat/ }).click(); await sleep(2500);
  const retry = page.locator('.banner button:not([aria-label])').first();
  if (await retry.count()) { await retry.click(); await sleep(1500); ok('denied banner action', `clicked "${await retry.innerText().catch(() => '')}"`); await shot(page, 'baseline/error-mic-denied-after-action.png'); }
  await audit(page, 'denied');
  if (w.consoleErrors.length) log(`console errors: ${w.consoleErrors.join(' | ')}`);
  await ctx.close(); await browser.close();
}

async function scenarioKeyboard(browser: Browser, url: string) {
  const { ctx, page, w } = await newPage(browser, url, 1440, 'light');
  const trail: string[] = [];
  let noFocusRing = 0;
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press('Tab');
    const info = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const cs = getComputedStyle(el);
      const ring = (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) || cs.boxShadow !== 'none';
      const sw = el.closest('label')?.querySelector('.toggle__switch');
      const swCs = sw ? getComputedStyle(sw) : null;
      const swRing = swCs ? (swCs.outlineStyle !== 'none' && parseFloat(swCs.outlineWidth) > 0) || swCs.boxShadow !== 'none' : false;
      return { tag: el.tagName, label: el.getAttribute('aria-label') || el.innerText?.slice(0, 25) || el.id, ring, swRing, type: (el as HTMLInputElement).type };
    });
    if (!info) continue;
    trail.push(`${info.tag}:${info.label}${info.ring || info.swRing ? '' : ' [NO RING]'}`);
    if (!info.ring && !info.swRing) { noFocusRing++; await shot(page, `raw-keyboard-focus-${i}.png`); }
    if (info.type === 'checkbox' && i === 7) await shot(page, 'baseline/keyboard-focus-toggle.png');
  }
  log(`tab order: ${trail.join(' > ')}`);
  if (noFocusRing) { findings.push({ scenario: 'keyboard', slug: 'no-focus-ring', detail: `${noFocusRing} focusable elements without visible focus indicator: ${trail.filter((t) => t.includes('NO RING')).join(', ')}` }); }
  else ok('keyboard focus ring on setup', 'OK');
  // Space toggles checkbox, Enter starts
  await page.getByLabel('Mikrofon').focus();
  const before = await page.getByLabel('Mikrofon').isChecked();
  await page.keyboard.press('Space');
  ok('Space toggles mic', (await page.getByLabel('Mikrofon').isChecked()) !== before ? 'OK' : 'BUG');
  await page.keyboard.press('Space');
  await page.getByLabel('Çeviri dili').focus();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Bitir ve özetle' }).waitFor({ timeout: 15000 }).then(() => ok('Enter in form starts session', 'OK')).catch(() => ok('Enter in form starts session', 'no live (Enter on select does not submit, may be browser behaviour)'));
  const focused = await page.evaluate(() => document.activeElement?.tagName + ':' + (document.activeElement as HTMLElement)?.innerText?.slice(0, 30));
  log(`focus after start: ${focused}`);
  await page.keyboard.press('Escape');
  await shot(page, 'baseline/keyboard-live.png');
  ok('Escape during live', 'pressed (no crash)');
  if (await page.getByRole('button', { name: 'Bitir ve özetle' }).count()) {
    await page.getByRole('button', { name: 'Bitir ve özetle' }).focus(); await page.keyboard.press('Enter');
    await page.getByRole('heading', { name: 'Toplantı tamamlandı' }).waitFor({ timeout: 30000 }).catch(() => undefined);
    const f2 = await page.evaluate(() => document.activeElement?.tagName + ':' + (document.activeElement as HTMLElement)?.innerText?.slice(0, 30));
    ok('focus moves to ended heading', /H1/.test(f2) ? 'OK' : `BUG focus on ${f2}`);
    if (!/H1/.test(f2)) findings.push({ scenario: 'keyboard', slug: 'focus-after-end', detail: `focus after end is ${f2}, expected heading` });
  }
  await ctx.close();
}


async function scenarioNarrow(browser: Browser, url: string) {
  // 320px live + ended, plus end-to-end latency from WS translation.final frames (pipelineMs) and DOM measurements.
  for (const [vw, scheme] of [[320, 'light'], [320, 'dark'], [390, 'light']] as const) {
    const { ctx, page, w } = await newPage(browser, url, vw, scheme);
    const pipeline: number[] = [];
    page.on('websocket', (ws) => ws.on('framereceived', (f) => {
      try { const m = JSON.parse(String(f.payload)); if (m.type === 'translation.final' && typeof m.pipelineMs === 'number') pipeline.push(m.pipelineMs); } catch { /* binary */ }
    }));
    await page.getByRole('button', { name: /Çeviriyi başlat/ }).click();
    await page.getByRole('button', { name: 'Bitir ve özetle' }).waitFor({ timeout: 15000 });
    await waitSegments(page, 4, 40000);
    await shot(page, `baseline/live-${vw}-${scheme}.png`);
    await audit(page, `live-${vw}-${scheme}`);
    const lat = await page.locator('.pill[title]').first().getAttribute('title').catch(() => null);
    log(`latency tooltip: ${lat}; pipelineMs samples: ${pipeline.join(',')}`);
    await page.getByRole('button', { name: 'Bitir ve özetle' }).click();
    await page.getByRole('heading', { name: 'Öne çıkanlar' }).waitFor({ timeout: 30000 }).catch(() => undefined);
    await shot(page, `baseline/ended-${vw}-${scheme}-narrow.png`);
    await audit(page, `ended-${vw}-${scheme}`);
    const m = await page.evaluate(() => {
      const t = document.querySelector('.transcript') as HTMLElement | null;
      const cell = Array.from(document.querySelectorAll('table td')).map((c) => ({ t: (c as HTMLElement).innerText, sw: c.scrollWidth, cw: c.clientWidth }));
      return { docH: document.documentElement.scrollHeight, tH: t?.clientHeight, tSH: t?.scrollHeight, tTop: t?.getBoundingClientRect().top, vh: innerHeight, cell };
    });
    log(`ended layout ${vw}: ${JSON.stringify(m)}`);
    const clipped = m.cell.filter((c) => c.sw > c.cw);
    if (clipped.length) await bug(page, `table-clip-${vw}`, `summary table cells overflow/wrap mid-word at ${vw}px: ${JSON.stringify(clipped)}`);
    ok(`narrow ${vw} ${scheme} live+ended`, 'audited');
    if (w.consoleErrors.length) await bug(page, `console-narrow-${vw}`, w.consoleErrors.join(' | '));
    if (pipeline.length) { findings.push({ scenario: scenarioName, slug: 'LATENCY-INFO', detail: `pipelineMs samples (${vw}): ${pipeline.join(',')} median=${[...pipeline].sort((a, b) => a - b)[Math.floor(pipeline.length / 2)]}` }); }
    await ctx.close();
  }
}

async function main() {
  const want = process.argv.slice(2);
  const all: Array<[string, object | undefined, (b: Browser, u: string) => Promise<void>]> = [
    ['main', undefined, scenarioMain],
    ['translate-fail', { translateFailEvery: 2 }, scenarioTranslateFail],
    ['summary-fail', { summaryError: 'SUMMARY_FAILED' }, scenarioSummaryFail],
    ['stt-drop', { sttDropAfterMs: 5000 }, scenarioSttDrop],
    ['narrow', undefined, scenarioNarrow],
    ['keyboard', undefined, scenarioKeyboard],
    ['denied', undefined, async (_b, u) => scenarioDenied(u)],
  ];
  let port = 8800;
  for (const [name, faults, fn] of all) {
    if (want.length && !want.includes(name)) continue;
    scenarioName = name;
    const server = await startServer(port, faults);
    const url = `http://127.0.0.1:${port++}`;
    const browser = name === 'denied' ? null : await launch();
    try { await fn(browser as Browser, url); }
    catch (e) { log(`SCENARIO ERROR ${(e as Error).message}`); findings.push({ scenario: name, slug: 'script-error', detail: (e as Error).message }); }
    finally { await browser?.close(); killTree(server); await sleep(500); }
  }
  writeFileSync(join(OUT, 'findings.json'), JSON.stringify({ findings, coverage }, null, 2));
  console.log(`\nDONE: ${findings.length} findings, written to data/ui-bugs/findings.json`);
  process.exit(0);
}
void main();
