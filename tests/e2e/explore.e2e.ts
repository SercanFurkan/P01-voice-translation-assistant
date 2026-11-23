/**
 * Click-through UI exploration (mock mode only). NOT part of `npm test` (vitest only picks up
 * test/**\/*.test.ts). Run:  npx tsx tests/e2e/explore.e2e.ts [scenario ...]
 * Scenarios: main | notes | translate-fail | notes-fail | notes-translate-fail | live-notes-fail | stt-drop |
 *            narrow | keyboard | denied   (default: all). Protocol v2 (notes) UI; selectors use roles/labels/aria, with
 *            Turkish UI copy kept in the `T` table below (single place to update when copy changes).
 * It spawns its own backend (MOCK_MODE=true forced) per scenario on a free port; the frontend must be built.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = join(ROOT, 'data', 'ui-review');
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
  // Live notes every ~1 s with 1 new segment, so the draft is visible within seconds in mock mode.
  const env = { ...process.env, MOCK_MODE: 'true', LIVE_NOTES: 'true', LIVE_NOTES_INTERVAL_MS: '1000', LIVE_NOTES_MIN_NEW_SEGMENTS: '1', PORT: String(port), HOST: '127.0.0.1', ALLOWED_ORIGINS: `http://127.0.0.1:${port},http://localhost:${port}` } as Record<string, string>;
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
  // tsx wraps named functions with __name(); page.evaluate bodies need it defined in the page.
  await ctx.addInitScript('window.__name = (f) => f;');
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

/** Turkish UI copy used by the script (mirrors frontend/src/ui/copy.ts). Update here when the copy changes. */
const T = {
  start: /Çeviriyi başlat/, stop: 'Bitir ve özetle', cancel: /Başlatmayı iptal/, newMeeting: /Yeni toplantı/,
  source: 'Konuşulan dil', target: 'Çeviri dili', swap: 'Dillerin yerini değiştir', bidirectional: 'İki yönlü çeviri',
  mic: 'Mikrofon', tab: 'Toplantı sekmesi', notesLanguage: 'Not dili', both: 'İki dilde',
  theme: 'Görünüm', themeSystem: 'Sistem', themeLight: 'Açık', themeDark: 'Koyu',
  liveNotes: 'Canlı notlar', liveNotesPaused: /Canlı notlar geçici olarak güncellenemiyor/,
  ended: 'Toplantı tamamlandı', notes: 'Toplantı notları', keyPoints: 'Öne çıkanlar', decisions: 'Kararlar',
  actions: 'Takip işleri', questions: 'Açık sorular', notesPending: /Notlar hazırlanıyor/,
  draftFallback: /Son notlar oluşturulamadığı için/, regenerate: 'Notları tekrar oluştur', retry: 'Tekrar dene',
  download: 'İndir', notesDownload: 'Notları indir (.md)', trMd: 'Dökümü indir (.md)', trTxt: 'Dökümü indir (.txt)',
  jump: 'En yeni satıra git', transcriptLive: 'Canlı döküm', reshare: 'Sekme sesini paylaş', tabOnly: 'Yalnızca sekme sesini kullan',
} as const;

const segments = (page: Page) => page.locator('[data-segment-id]');
async function waitSegments(page: Page, n: number, ms = 30000) {
  await page.waitForFunction((c) => document.querySelectorAll('[data-segment-id]').length >= c, n, { timeout: ms }).catch(() => undefined);
  return segments(page).count();
}
const stopButton = (page: Page) => page.getByRole('button', { name: T.stop });
const startButton = (page: Page) => page.getByRole('button', { name: T.start });
async function startLive(page: Page, ms = 15000) {
  await startButton(page).click();
  return stopButton(page).waitFor({ timeout: ms }).then(() => true).catch(() => false);
}
/** Select a notes-language option in the setup/ended radio group. */
async function pickNotesLanguage(page: Page, name: string | RegExp) {
  // Click the <label>: the native radio sits on top of its text, so the text itself is not the hit target.
  await page.getByRole('radiogroup', { name: T.notesLanguage }).locator('label').filter({ hasText: typeof name === 'string' ? new RegExp(`^\\s*${name}\\s*$`) : name }).first().click();
}
const htmlTheme = (page: Page) => page.evaluate(() => document.documentElement.getAttribute('data-theme'));
const bgColor = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
function guard(page: Page, w: Watch, label: string) {
  return async () => {
    if (w.consoleErrors.length) await bug(page, `console-${label}`, w.consoleErrors.join(' | '));
    if (w.failed.length) await bug(page, `net-${label}`, w.failed.join(' | '));
  };
}
async function noGarbage(page: Page, label: string) {
  const body = await page.locator('main, body').first().innerText();
  if (/undefined|\[object|NaN/.test(body)) await bug(page, `garbage-${label}`, 'rendered text contains undefined/NaN/[object]');
}


const overlaps = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** UB-08: at 390x844 the sticky Start button must not cover the notes-language control (checked after scrolling it into view). */
async function assertSetupCtaClear(page: Page, label: string) {
  await page.setViewportSize({ width: 390, height: 844 });
  const group = page.getByRole('radiogroup', { name: T.notesLanguage });
  await group.scrollIntoViewIfNeeded();
  await sleep(300);
  const g = await group.boundingBox(); const c = await startButton(page).boundingBox();
  const bad = !!(g && c && overlaps(g, c));
  ok(`UB-08 notes language not under sticky CTA (${label})`, bad ? 'BUG' : 'OK');
  if (bad) await bug(page, 'UB-08-cta-covers-notes-language', `sticky start button ${JSON.stringify(c)} overlaps notes-language control ${JSON.stringify(g)} at 390x844`);
  // Also with the control at the bottom of the viewport as the user scrolls down.
  await group.evaluate((e) => e.scrollIntoView({ block: 'end' }));
  await sleep(300);
  const g2 = await group.boundingBox(); const c2 = await startButton(page).boundingBox();
  if (g2 && c2 && overlaps(g2, c2)) await bug(page, 'UB-08-cta-covers-notes-language-bottom', `overlap when scrolled to block:end: ${JSON.stringify(g2)} vs ${JSON.stringify(c2)}`);
}

/** UB-10: focusing the skip link must overlay the page, not push the header down. */
async function assertSkipLinkOverlays(page: Page) {
  const header = page.locator('header').first();
  const before = (await header.boundingBox())?.y ?? 0;
  await page.keyboard.press('Tab');
  const after = (await header.boundingBox())?.y ?? 0;
  ok('UB-10 skip link overlays (no layout shift)', Math.abs(after - before) < 1 ? 'OK' : `BUG header moved ${after - before}px`);
  if (Math.abs(after - before) >= 1) await bug(page, 'UB-10-skip-link-layout-shift', `header moved ${after - before}px when the skip link got focus`);
}

/** UB-07: the floating dock must not cover the newest transcript line once scrolled to the end. */
async function assertDockClear(page: Page, label: string) {
  const log_ = page.getByRole('log', { name: T.transcriptLive });
  await log_.evaluate((e) => { e.scrollTop = e.scrollHeight; }).catch(() => undefined);
  // No window scroll: the user follows the live transcript in the viewport where the dock floats.
  await sleep(400);
  const last = await segments(page).last().boundingBox();
  const dock = await page.getByRole('group', { name: 'Oturum kontrolleri' }).boundingBox();
  const bad = !!(last && dock && overlaps(last, dock));
  ok(`UB-07 dock does not cover last transcript line (${label})`, bad ? 'BUG' : 'OK');
  if (bad) await bug(page, 'UB-07-dock-covers-transcript', `dock ${JSON.stringify(dock)} overlaps last line ${JSON.stringify(last)}`);
}

/** UB-09: in the 1440 "both" view each action item must keep a readable width (cards or table; the task text must not wrap word by word). */
async function assertTaskColumnWide(page: Page) {
  const task = page.locator('.notes-column[lang="tr"] .actions-table__task, .notes-column[lang="tr"] .action-list li').first();
  const w = (await task.boundingBox())?.width ?? 0;
  ok('UB-09 action item width in "both" view', w >= 200 ? `OK (${Math.round(w)}px)` : `BUG ${Math.round(w)}px`);
  if (w < 200) await bug(page, 'UB-09-task-squeezed', `action item is only ${Math.round(w)}px wide in the 1440 "both" view`);
}

/* ---------------------------------------------------------------- scenarios */

/** Setup screen: 1440/390/320 × light/dark audit, theme switch, every control. */
async function scenarioMain(browser: Browser, url: string) {
  for (const vw of [1440, 390, 320]) for (const scheme of ['light', 'dark'] as const) {
    const { ctx, page, w } = await newPage(browser, url, vw, scheme);
    await shot(page, `baseline/setup-${vw}-${scheme}.png`);
    await audit(page, `setup-${vw}-${scheme}`);
    const theme = await htmlTheme(page);
    if (theme && theme !== scheme) await bug(page, `theme-follow-${vw}-${scheme}`, `system ${scheme} scheme resolved to data-theme=${theme}`);
    await guard(page, w, `setup-${vw}-${scheme}`)();
    await ctx.close();
  }
  ok('setup renders at 1440/390/320 light+dark (audit)');

  // Theme switch: System / Light / Dark, persistence over reload.
  {
    const { ctx, page } = await newPage(browser, url, 1440, 'light');
    const initial = await bgColor(page);
    for (const [label, expected] of [[T.themeDark, 'dark'], [T.themeLight, 'light'], [T.themeSystem, 'light']] as const) {
      await page.getByRole('button', { name: T.theme }).click();
      await page.getByRole('radiogroup', { name: T.theme }).locator('label').filter({ hasText: label }).click();
      await sleep(250);
      const t = await htmlTheme(page);
      ok(`theme ${label}`, t === expected ? `OK (data-theme=${t})` : `BUG data-theme=${t}, expected ${expected}`);
      if (t !== expected) await bug(page, `theme-${label}`, `choosing ${label} gave data-theme=${t}`);
      await shot(page, `baseline/theme-${expected}-${label}.png`);
      await page.keyboard.press('Escape');
    }
    await page.getByRole('button', { name: T.theme }).click();
    await page.getByRole('radiogroup', { name: T.theme }).locator('label').filter({ hasText: T.themeDark }).click();
    await page.reload(); await page.waitForSelector('h1');
    const after = await htmlTheme(page);
    ok('theme persists after reload', after === 'dark' ? 'OK' : `BUG data-theme=${after}`);
    if (after !== 'dark') await bug(page, 'theme-persist', `dark theme lost after reload (data-theme=${after}, initial bg ${initial})`);
    await ctx.close();
  }

  for (const vw of [1440, 390]) {
    const { ctx, page } = await newPage(browser, url, vw, vw === 1440 ? 'light' : 'dark');
    if (await page.getByRole('button', { name: /Yazı boyutu/ }).count()) await bug(page, 'font-size-control-present', 'subtitle font-size control must be removed (ARCHITECTURE §12.13)');
    const src = page.getByLabel(T.source); const tgt = page.getByLabel(T.target);
    const langs = await src.locator('option').evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value));
    for (const code of langs) await src.selectOption(code);
    ok(`source select all ${langs.length} langs @${vw}`);
    await src.selectOption('tr'); await tgt.selectOption('en');
    await page.getByRole('button', { name: T.swap }).click();
    const s1 = await src.inputValue(); const t1 = await tgt.inputValue();
    if (s1 === 'en' && t1 === 'tr') ok(`swap @${vw}`); else await bug(page, 'swap', `swap gave ${s1}/${t1}`);
    await page.getByRole('button', { name: T.swap }).click();

    // Notes language: tr→en default is Türkçe; "both" is selectable; resets sensibly when the pair changes.
    const group = page.getByRole('radiogroup', { name: T.notesLanguage });
    const checkedLabel = async () => (await group.locator('input:checked').evaluate((e) => (e.closest('label') as HTMLElement).innerText)).trim();
    const def = await checkedLabel();
    ok(`notes language default tr→en @${vw}`, def === 'Türkçe' ? 'OK' : `BUG default is "${def}", expected Türkçe`);
    if (def !== 'Türkçe') await bug(page, 'notes-default', `default notes language for tr→en is "${def}", expected "Türkçe" (ARCHITECTURE §12.3)`);
    await pickNotesLanguage(page, T.both);
    ok(`notes language "both" @${vw}`, (await checkedLabel()) === T.both ? 'OK' : 'BUG not selected');
    await shot(page, `baseline/setup-notes-both-${vw}.png`);
    await tgt.selectOption('de');
    await src.selectOption('en');
    const afterPair = await checkedLabel();
    log(`notes language after changing pair to en→de: ${afterPair}`);
    await src.selectOption('tr'); await tgt.selectOption('en');

    await src.selectOption('en');
    const startBtn = startButton(page);
    const dis = await startBtn.isDisabled();
    const msg = await page.getByRole('status').filter({ hasText: /farklı dil/i }).first().textContent().catch(() => null);
    await shot(page, `baseline/setup-same-language-${vw}.png`);
    if (dis && msg) ok(`same-language validation @${vw}`, `OK ("${msg}")`); else await bug(page, 'same-lang', `start enabled with same languages (disabled=${dis})`);
    await src.selectOption('tr');

    const bi = page.getByLabel(T.bidirectional);
    await bi.uncheck({ force: true }); const off = !(await bi.isChecked());
    await bi.check({ force: true }); const on = await bi.isChecked();
    ok(`bidirectional toggle @${vw}`, on && off ? 'OK' : 'BUG');
    const mic = page.getByLabel(T.mic); const tab = page.getByLabel(T.tab);
    await mic.uncheck({ force: true }); await tab.uncheck({ force: true });
    if (await startBtn.isDisabled()) ok(`no-source validation @${vw}`); else await bug(page, 'no-source', 'start enabled with no audio source');
    await shot(page, `baseline/setup-no-sources-${vw}.png`);
    await mic.check({ force: true }); await tab.check({ force: true });
    await page.getByText(T.mic, { exact: true }).first().click();
    ok(`mic toggle via visible label @${vw}`, (await mic.isChecked()) === false ? 'OK' : 'BUG');
    await page.getByText(T.mic, { exact: true }).first().click();
    await shot(page, `baseline/setup-ready-${vw}.png`);
    if (vw === 390) { await assertSetupCtaClear(page, 'setup'); await shot(page, 'baseline/setup-390-cta-check.png'); }
    if (vw === 1440) { await page.reload(); await page.waitForSelector('h1'); await assertSkipLinkOverlays(page); }
    await ctx.close();
  }
}

/** Live session with live notes, end, final notes in both languages, downloads (1440 light + 390 dark). */
async function scenarioNotes(browser: Browser, url: string) {
  for (const [vw, scheme] of [[1440, 'light'], [1440, 'dark'], [390, 'light'], [390, 'dark']] as const) {
    const { ctx, page, w } = await newPage(browser, url, vw, scheme);
    const pipeline: number[] = [];
    page.on('websocket', (ws) => ws.on('framereceived', (f) => {
      try { const m = JSON.parse(String(f.payload)); if (m.type === 'translation.final' && typeof m.pipelineMs === 'number') pipeline.push(m.pipelineMs); } catch { /* binary */ }
    }));
    await page.getByLabel(T.source).selectOption('tr'); await page.getByLabel(T.target).selectOption('en');
    await pickNotesLanguage(page, T.both);
    const t0 = Date.now();
    if (!(await startLive(page))) { await bug(page, 'start-no-live', `session never became live (${vw})`); await ctx.close(); continue; }
    ok(`start @${vw}`, `OK (${Date.now() - t0}ms to live)`);
    await audit(page, `live-empty-${vw}`);
    await shot(page, `baseline/live-empty-${vw}-${scheme}.png`);

    const n = await waitSegments(page, 3, 40000);
    ok(`segments appear @${vw}`, n >= 3 ? `OK (${n})` : `BUG only ${n}`);
    if (n < 3) await bug(page, 'no-segments', `only ${n} segments after 40s with fake mic`);

    // Live notes panel (docked ≥ desktop, stacked/toggle on narrow screens).
    const liveBtn = page.getByRole('button', { name: T.liveNotes });
    const live = page.getByRole('region', { name: T.liveNotes });
    if (!(await live.count()) && await liveBtn.count()) await liveBtn.click();
    const draft = await live.getByText(/\[live\]|Mock live notes/).first().waitFor({ timeout: 20000 }).then(() => true).catch(() => false);
    ok(`live notes draft appears @${vw}`, draft ? 'OK' : 'BUG no draft within 20s');
    if (!draft) await bug(page, 'no-live-notes', 'live notes panel shows no draft within 20s (LIVE_NOTES_INTERVAL_MS=1000)');
    await shot(page, `baseline/live-notes-${vw}-${scheme}.png`);
    if (await liveBtn.count()) {
      const pressed = await liveBtn.getAttribute('aria-pressed');
      await liveBtn.click();
      const after = await liveBtn.getAttribute('aria-pressed');
      ok(`live notes toggle @${vw}`, pressed !== after ? 'OK' : 'BUG aria-pressed unchanged');
      if (pressed === after) await bug(page, 'live-notes-toggle', `aria-pressed stayed ${pressed}`);
      await shot(page, `baseline/live-notes-toggled-${vw}-${scheme}.png`);
      if (after === 'false') await liveBtn.click();
    }
    if (vw === 390) await assertDockClear(page, `${scheme}`);
    await audit(page, `live-${vw}`);

    // mute / unmute
    const micBtn = page.getByRole('button', { name: new RegExp(`^${T.mic}`) });
    if (await micBtn.count()) {
      const a = await micBtn.getAttribute('aria-pressed'); await micBtn.click();
      const b = await micBtn.getAttribute('aria-pressed'); await shot(page, `baseline/live-muted-${vw}-${scheme}.png`); await micBtn.click();
      const c = await micBtn.getAttribute('aria-pressed');
      const good = a === 'true' && b === 'false' && c === 'true';
      ok(`mute/unmute @${vw}`, good ? 'OK' : `BUG ${a}/${b}/${c}`);
      if (!good) await bug(page, 'mute', `aria-pressed sequence ${a}/${b}/${c}`);
    } else await bug(page, 'no-mic-button', 'mic control missing in live');

    // Download menu in live
    // At <48rem the label is display:none; fall back to the menu's own trigger so the scenario can continue (audit reports the missing name).
    await page.locator('.download-menu > button').click();
    const menu = page.getByRole('group', { name: 'İndirme seçenekleri' });
    const links = await menu.getByRole('link').count();
    ok(`download menu @${vw}`, links >= 2 ? `OK (${links} links)` : `BUG ${links} links`);
    if (links >= 2) await checkDownload(page, menu.getByRole('link').first(), `live-menu-md-${vw}`);
    await page.keyboard.press('Escape');

    // jump to newest line
    await waitSegments(page, 8, 60000);
    const log_ = page.getByRole('log', { name: T.transcriptLive });
    await log_.evaluate((e) => { e.scrollTop = 0; e.dispatchEvent(new Event('scroll')); }).catch(() => undefined);
    await sleep(300);
    const jump = page.getByRole('button', { name: T.jump });
    if (await jump.count()) {
      await jump.click();
      const atBottom = await log_.evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight < 60);
      ok(`jump-to-live @${vw}`, atBottom ? 'OK' : 'BUG');
      if (!atBottom) await bug(page, 'jump', 'jump button did not scroll to the newest line');
    } else ok(`jump-to-live @${vw}`, 'not reachable: transcript did not overflow');

    // stop → notes
    await stopButton(page).click();
    await sleep(150);
    await shot(page, `baseline/ending-${vw}-${scheme}.png`);
    const endedOk = await page.getByRole('heading', { name: T.ended }).waitFor({ timeout: 30000 }).then(() => true).catch(() => false);
    if (!endedOk) { await bug(page, 'no-end', 'ended heading not shown within 30s'); await ctx.close(); continue; }
    ok(`stop @${vw}`, 'OK');
    const focusOk = await page.evaluate(() => document.activeElement?.tagName === 'H1');
    ok(`focus on ended heading @${vw}`, focusOk ? 'OK' : 'BUG');
    if (!focusOk) await bug(page, 'focus-after-end', 'focus is not on the ended heading');
    await page.getByText(T.notesPending).first().waitFor({ timeout: 1500 }).then(() => shot(page, `baseline/ended-notes-pending-${vw}-${scheme}.png`)).catch(() => undefined);
    const final = await page.getByRole('heading', { name: T.keyPoints }).first().waitFor({ timeout: 30000 }).then(() => true).catch(() => false);
    if (!final) await bug(page, 'no-final-notes', 'final notes did not appear within 30s');
    // both columns (tr + en) are rendered
    await page.waitForFunction(() => document.querySelectorAll('.notes-column[lang]').length >= 2 && !document.querySelector('[aria-busy="true"].notes-sheet'), null, { timeout: 20000 }).catch(() => undefined);
    const cols = await page.locator('.notes-column[lang]').evaluateAll((e) => e.map((x) => x.getAttribute('lang')));
    ok(`notes columns @${vw}`, cols.join(',') === 'tr,en' ? 'OK (tr,en)' : `BUG ${cols.join(',')}`);
    if (cols.join(',') !== 'tr,en') await bug(page, 'notes-columns', `expected tr,en columns for "both", got ${cols.join(',')}`);
    for (const h of [T.keyPoints, T.decisions, T.actions, T.questions]) {
      if (!(await page.getByRole('heading', { name: h }).count())) await bug(page, `missing-section-${h}`, `notes section "${h}" missing`);
    }
    if (vw === 1440) await assertTaskColumnWide(page);
    await shot(page, `baseline/ended-${vw}-${scheme}.png`);
    await audit(page, `ended-${vw}`);

    // Notes language switch after the meeting
    for (const label of ['Türkçe', 'İngilizce', T.both]) {
      await pickNotesLanguage(page, label); await sleep(500);
      const cc = await page.locator('.notes-column[lang]').count();
      ok(`notes view "${label}" @${vw}`, cc >= 1 ? `OK (${cc} column(s))` : 'BUG no notes');
      await shot(page, `baseline/ended-view-${label}-${vw}-${scheme}.png`);
    }

    // item time link scrolls the transcript to its source segment
    const timeLink = page.getByRole('button', { name: /Dökümde .* konumuna git/ }).first();
    if (await timeLink.count()) {
      await timeLink.click(); await sleep(400);
      const focusedSeg = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset?.segmentId ?? null);
      ok(`source time link @${vw}`, focusedSeg ? 'OK' : 'BUG focus did not reach a segment');
      if (!focusedSeg) await bug(page, 'source-link', 'time link did not focus the source segment');
    } else log('no source time links in mock notes');

    await checkDownload(page, page.getByRole('link', { name: T.trMd }), `ended-md-${vw}`);
    await checkDownload(page, page.getByRole('link', { name: T.trTxt }), `ended-txt-${vw}`);
    const nd = page.getByRole('link', { name: T.notesDownload }).first();
    if (await nd.count()) await checkDownload(page, nd, `notes-md-${vw}`); else await bug(page, 'notes-download-missing', 'notes download link missing after notes are ready');
    await noGarbage(page, `ended-${vw}`);
    log(`latency: pipelineMs samples ${pipeline.join(',')}`);
    if (pipeline.length) findings.push({ scenario: scenarioName, slug: 'LATENCY-INFO', detail: `pipelineMs (${vw}) median=${[...pipeline].sort((a, b) => a - b)[Math.floor(pipeline.length / 2)]}` });

    await page.getByRole('button', { name: T.newMeeting }).click();
    const back = await startButton(page).waitFor({ timeout: 5000 }).then(() => true).catch(() => false);
    ok(`new meeting @${vw}`, back ? 'OK' : 'BUG');
    if (!back) await bug(page, 'new-session', 'new meeting did not return to setup');
    await guard(page, w, `session-${vw}`)();
    await ctx.close();
  }
}

async function scenarioTranslateFail(browser: Browser, url: string) {
  const { ctx, page, w } = await newPage(browser, url, 1440, 'light');
  await startLive(page);
  await waitSegments(page, 4, 60000);
  const retry = page.getByRole('log', { name: T.transcriptLive }).getByRole('button', { name: T.retry }).first();
  const has = await retry.waitFor({ timeout: 30000 }).then(() => true).catch(() => false);
  await shot(page, 'baseline/live-translation-failed-1440.png');
  if (!has) await bug(page, 'no-failed-translation', 'translateFailEvery=2 produced no failed translation with a retry button');
  else { await retry.click(); await sleep(1500); ok('translation retry', 'clicked'); await shot(page, 'baseline/live-translation-retry-1440.png'); }
  await stopButton(page).click();
  await page.getByRole('heading', { name: T.ended }).waitFor({ timeout: 30000 }).catch(() => undefined);
  await sleep(2000);
  await shot(page, 'baseline/ended-translation-failed-1440.png');
  await guard(page, w, 'tfail')();
  await ctx.close();
}

/** Final notes fail: draft fallback, Retry (POST /notes), downloads of the transcript still work. */
async function scenarioNotesFail(browser: Browser, url: string) {
  const { ctx, page } = await newPage(browser, url, 1440, 'light');
  await startLive(page);
  await waitSegments(page, 2, 40000);
  await page.getByRole('region', { name: T.liveNotes }).getByText(/\[live\]|Mock live notes/).first().waitFor({ timeout: 20000 }).catch(() => undefined);
  await stopButton(page).click();
  await page.getByRole('heading', { name: T.ended }).waitFor({ timeout: 30000 });
  const retry = page.getByRole('button', { name: T.regenerate });
  const has = await retry.waitFor({ timeout: 30000 }).then(() => true).catch(() => false);
  await shot(page, 'baseline/ended-notes-failed-1440.png');
  await audit(page, 'notes-failed');
  if (!has) await bug(page, 'no-notes-retry', 'notesError fault shows no "Notları tekrar oluştur" button');
  else {
    const fallback = await page.getByText(T.draftFallback).count();
    ok('draft fallback shown with failed notes', fallback ? 'OK' : 'BUG draft hidden (was live notes visible before?)');
    await retry.click(); await sleep(300);
    await shot(page, 'baseline/ended-notes-retrying-1440.png');
    await sleep(3000);
    const still = await retry.count();
    ok('notes retry', still ? 'clicked; fault persists (expected) → button shown again' : 'clicked; button gone');
    if (!still && !(await page.getByRole('heading', { name: T.keyPoints }).count())) await bug(page, 'notes-retry-limbo', 'after retry neither retry button nor notes are shown');
  }
  await checkDownload(page, page.getByRole('link', { name: T.trMd }), 'ended-md-after-notes-fail');
  await ctx.close();
}

/** Only the translated variant fails: primary notes stay, retry only in the second column. */
async function scenarioNotesTranslateFail(browser: Browser, url: string) {
  const { ctx, page } = await newPage(browser, url, 1440, 'light');
  await pickNotesLanguage(page, T.both);
  await startLive(page);
  await waitSegments(page, 2, 40000);
  await stopButton(page).click();
  await page.getByRole('heading', { name: T.ended }).waitFor({ timeout: 30000 });
  await page.getByRole('heading', { name: T.keyPoints }).first().waitFor({ timeout: 30000 }).catch(() => undefined);
  // The per-language retry button is labelled "Notları tekrar oluştur" (copy), not "Tekrar dene".
  const retry = page.locator('.notes-column[lang="en"]').getByRole('button', { name: /[Tt]ekrar/ });
  const has = await retry.waitFor({ timeout: 30000 }).then(() => true).catch(() => false);
  await shot(page, 'baseline/ended-notes-translate-failed-1440.png');
  await audit(page, 'notes-translate-failed');
  if (!has) await bug(page, 'no-translate-retry', 'notesTranslateError fault shows no retry in the second language column');
  const primaryOk = await page.locator('.notes-column[lang="tr"]').getByRole('heading', { name: T.keyPoints }).count();
  ok('primary notes unaffected by translation failure', primaryOk ? 'OK' : 'BUG primary notes missing');
  if (!primaryOk) await bug(page, 'primary-lost', 'primary (tr) notes not shown when the en translation failed');
  if (has) { await retry.click(); await sleep(2500); ok('translation retry click', 'clicked'); await shot(page, 'baseline/ended-notes-translate-retry-1440.png'); }
  await ctx.close();
}

/** Live notes keep failing: "paused" callout, transcript/translation unaffected. */
async function scenarioLiveNotesFail(browser: Browser, url: string) {
  const { ctx, page, w } = await newPage(browser, url, 1440, 'light');
  await startLive(page);
  await waitSegments(page, 2, 40000);
  const paused = await page.getByText(T.liveNotesPaused).first().waitFor({ timeout: 40000 }).then(() => true).catch(() => false);
  await shot(page, 'baseline/live-notes-paused-1440.png');
  ok('live notes paused callout', paused ? 'OK' : 'BUG not shown after repeated failures');
  if (!paused) await bug(page, 'no-paused-callout', 'liveNotesError did not produce the "paused" callout within 40s');
  const n = await segments(page).count();
  ok('transcript keeps flowing while live notes are down', n >= 2 ? `OK (${n})` : `BUG ${n}`);
  await stopButton(page).click();
  await page.getByRole('heading', { name: T.keyPoints }).first().waitFor({ timeout: 30000 }).then(() => ok('final notes despite live failure', 'OK')).catch(() => bug(page, 'no-final-after-live-fail', 'final notes missing after live notes failed'));
  if (w.consoleErrors.length) log(`console errors: ${w.consoleErrors.join(' | ')}`);
  await ctx.close();
}

/** UB-01 re-verification: after an STT drop no sentence appears twice in the transcript. */
async function scenarioSttDrop(browser: Browser, url: string) {
  const { ctx, page, w } = await newPage(browser, url, 1440, 'light');
  await startLive(page);
  await sleep(14000);
  await shot(page, 'baseline/live-after-stt-drop-1440.png');
  const banners = await page.getByRole('alert').allInnerTexts().catch(() => [] as string[]);
  log(`alerts: ${JSON.stringify(banners)}`);
  const dismiss = page.getByRole('button', { name: /bildirimini kapat/ }).first();
  if (await dismiss.count()) { await dismiss.click(); ok('banner dismiss', 'clicked'); }
  const texts = await segments(page).evaluateAll((els) => els.map((e) => (e.querySelector('[lang]')?.textContent ?? e.textContent ?? '').trim().slice(0, 60)));
  const dup = texts.filter((t, i) => t && texts.indexOf(t) !== i);
  ok('UB-01 no duplicate sentence after STT drop', dup.length ? `BUG duplicates: ${dup.join(' | ')}` : `OK (${texts.length} segments)`);
  if (dup.length) await bug(page, 'UB-01-duplicate', `duplicate transcript text after STT drop: ${dup.join(' | ')}`);
  await audit(page, 'stt-drop');
  await stopButton(page).click();
  await page.getByRole('heading', { name: T.ended }).waitFor({ timeout: 30000 }).catch(() => undefined);
  await sleep(1500);
  await shot(page, 'baseline/ended-after-stt-drop-1440.png');
  if (w.consoleErrors.length) log(`console errors: ${w.consoleErrors.join(' | ')}`);
  await ctx.close();
}

async function scenarioDenied(url: string) {
  const browser = await launch();
  const { ctx, page, w } = await newPage(browser, url, 1440, 'light', { deny: true, denyMic: true });
  await page.getByLabel(T.tab).uncheck({ force: true });
  await startButton(page).click();
  await sleep(3000);
  await shot(page, 'baseline/error-mic-denied-1440.png');
  const banners = await page.getByRole('alert').allInnerTexts();
  if (!banners.length) await bug(page, 'denied-no-banner', 'mic permission denied produced no alert');
  else ok('mic permission denied', `alert: ${banners[0]!.replace(/\n/g, ' ')}`);
  const tabOnly = page.getByRole('button', { name: T.tabOnly });
  if (await tabOnly.count()) {
    await tabOnly.click();
    const live = await stopButton(page).waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
    await shot(page, 'baseline/error-mic-denied-tab-only.png');
    ok('banner action "tab only"', live ? 'OK' : 'BUG no live session');
    if (!live) await bug(page, 'tab-only', 'tab-only action did not start a session');
    else if (await page.getByRole('button', { name: new RegExp(`^${T.mic}`) }).count()) await bug(page, 'tab-only-mic', 'mic control shown though the mic was denied');
  }
  await page.reload(); await page.waitForSelector('h1');
  await page.getByLabel(T.mic).check({ force: true }); await page.getByLabel(T.tab).uncheck({ force: true });
  await startButton(page).click(); await sleep(2500);
  const retry = page.getByRole('alert').getByRole('button', { name: T.retry });
  if (await retry.count()) { await retry.click(); await sleep(1500); ok('denied banner Retry', 'clicked'); await shot(page, 'baseline/error-mic-denied-after-action.png'); }
  await audit(page, 'denied');
  if (w.consoleErrors.length) log(`console errors: ${w.consoleErrors.join(' | ')}`);
  await ctx.close(); await browser.close();
}

async function scenarioKeyboard(browser: Browser, url: string) {
  const { ctx, page } = await newPage(browser, url, 1440, 'light');
  const trail: string[] = [];
  let noRing = 0;
  for (let i = 0; i < 22; i++) {
    await page.keyboard.press('Tab');
    const info = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const ringOf = (n: Element) => { const cs = getComputedStyle(n); return (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) || cs.boxShadow !== 'none'; };
      const sibling = el.closest('label')?.querySelector('.toggle__switch, .segmented__label');
      return { tag: el.tagName, label: el.getAttribute('aria-label') || el.innerText?.slice(0, 25) || el.id, ring: ringOf(el) || (sibling ? ringOf(sibling) : false) };
    });
    if (!info) continue;
    trail.push(`${info.tag}:${info.label}${info.ring ? '' : ' [NO RING]'}`);
    if (!info.ring) { noRing++; await shot(page, `raw-keyboard-focus-${i}.png`); }
  }
  log(`tab order: ${trail.join(' > ')}`);
  if (noRing) findings.push({ scenario: 'keyboard', slug: 'no-focus-ring', detail: `${noRing} focusable elements without a visible focus indicator: ${trail.filter((t) => t.includes('NO RING')).join(', ')}` });
  else ok('keyboard focus ring on setup', 'OK');

  // Radiogroups: arrow keys move the selection.
  const group = page.getByRole('radiogroup', { name: T.notesLanguage });
  await group.locator('input:checked').focus();
  await page.keyboard.press('ArrowRight');
  ok('notes language arrow key', (await group.locator('input:checked').evaluate((e) => (e.closest('label') as HTMLElement).innerText)).trim() !== 'Türkçe' ? 'OK' : 'BUG selection did not move');

  await page.getByLabel(T.mic).focus();
  const before = await page.getByLabel(T.mic).isChecked();
  await page.keyboard.press('Space');
  ok('Space toggles mic', (await page.getByLabel(T.mic).isChecked()) !== before ? 'OK' : 'BUG');
  await page.keyboard.press('Space');

  // Theme popover: opens, Escape closes and returns focus to the trigger.
  const themeBtn = page.getByRole('button', { name: T.theme });
  await themeBtn.focus(); await page.keyboard.press('Enter');
  const opened = await page.getByRole('radiogroup', { name: T.theme }).count();
  await page.keyboard.press('Escape');
  const closed = !(await page.getByRole('radiogroup', { name: T.theme }).count());
  const refocused = await themeBtn.evaluate((e) => e === document.activeElement);
  ok('theme popover keyboard', opened && closed && refocused ? 'OK' : `BUG opened=${opened} closed=${closed} refocused=${refocused}`);

  await startButton(page).focus(); await page.keyboard.press('Enter');
  const live = await stopButton(page).waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
  ok('Enter on Start begins the session', live ? 'OK' : 'BUG');
  await page.keyboard.press('Escape');
  await shot(page, 'baseline/keyboard-live.png');
  if (live) {
    await stopButton(page).focus(); await page.keyboard.press('Enter');
    await page.getByRole('heading', { name: T.ended }).waitFor({ timeout: 30000 }).catch(() => undefined);
    const onH1 = await page.evaluate(() => document.activeElement?.tagName === 'H1');
    ok('focus moves to ended heading', onH1 ? 'OK' : 'BUG');
    if (!onH1) findings.push({ scenario: 'keyboard', slug: 'focus-after-end', detail: 'focus after end is not on the heading' });
  }
  await ctx.close();
}

/** 320 / 390 px live + ended audit and end-to-end latency from translation.final.pipelineMs. */
async function scenarioNarrow(browser: Browser, url: string) {
  for (const [vw, scheme] of [[320, 'light'], [320, 'dark'], [390, 'light']] as const) {
    const { ctx, page, w } = await newPage(browser, url, vw, scheme);
    const pipeline: number[] = [];
    page.on('websocket', (ws) => ws.on('framereceived', (f) => {
      try { const m = JSON.parse(String(f.payload)); if (m.type === 'translation.final' && typeof m.pipelineMs === 'number') pipeline.push(m.pipelineMs); } catch { /* binary */ }
    }));
    await pickNotesLanguage(page, T.both);
    await startLive(page);
    await waitSegments(page, 4, 40000);
    await sleep(2500);
    await shot(page, `baseline/live-${vw}-${scheme}.png`);
    await audit(page, `live-${vw}-${scheme}`);
    await stopButton(page).click();
    await page.getByRole('heading', { name: T.keyPoints }).first().waitFor({ timeout: 30000 }).catch(() => undefined);
    await sleep(1500);
    await shot(page, `baseline/ended-${vw}-${scheme}-narrow.png`);
    await audit(page, `ended-${vw}-${scheme}`);
    const clipped = await page.evaluate(() => Array.from(document.querySelectorAll('table td, table th'))
      .map((c) => ({ t: (c as HTMLElement).innerText, sw: c.scrollWidth, cw: c.clientWidth })).filter((c) => c.sw > c.cw));
    if (clipped.length) await bug(page, `table-clip-${vw}`, `notes table cells clipped at ${vw}px: ${JSON.stringify(clipped)}`);
    ok(`narrow ${vw} ${scheme} live+ended`, 'audited');
    await guard(page, w, `narrow-${vw}`)();
    if (pipeline.length) findings.push({ scenario: scenarioName, slug: 'LATENCY-INFO', detail: `pipelineMs (${vw}): ${pipeline.join(',')} median=${[...pipeline].sort((a, b) => a - b)[Math.floor(pipeline.length / 2)]}` });
    await ctx.close();
  }
}

async function main() {
  const want = process.argv.slice(2);
  const all: Array<[string, object | undefined, (b: Browser, u: string) => Promise<void>]> = [
    ['main', undefined, scenarioMain],
    ['notes', undefined, scenarioNotes],
    ['translate-fail', { translateFailEvery: 2 }, scenarioTranslateFail],
    ['notes-fail', { notesError: 'NOTES_FAILED' }, scenarioNotesFail],
    ['notes-translate-fail', { notesTranslateError: 'NOTES_TRANSLATION_FAILED' }, scenarioNotesTranslateFail],
    ['live-notes-fail', { liveNotesError: 'NOTES_FAILED' }, scenarioLiveNotesFail],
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
  console.log(`\nDONE: ${findings.length} findings, written to data/ui-review/findings.json`);
  process.exit(0);
}
void main();
