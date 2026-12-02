/**
 * Headless responsive check of every screen over a matrix of real browser inner sizes. NOT part of
 * `npm test` (vitest only picks up test/**\/*.test.ts).
 *
 *   npm run e2e:responsive -w tests                          full matrix, own servers (mock mode forced)
 *   npm run e2e:responsive -w tests -- --sizes 1536x730,390x844 --only landing
 *   npm run e2e:responsive -w tests -- --base http://localhost:5173   use servers that already run
 *   Other flags: --only landing|resize|pages|app, --dpr 1.5, --shots <dir>
 *
 * Servers are started as plain node processes (no npm/.cmd shims, so killing them works on Windows),
 * with MOCK_MODE=true and a temporary DATA_DIR: no paid API is called.
 *
 * The hand-off check reads the rendered WebGL pixels: black bezel must be visible on all four sides of
 * the DOM card. It shares no maths with the app, so it also catches both sides being wrong together.
 * Exit code: 0 = no findings, 1 = findings.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

interface Size { w: number; h: number; touch?: boolean }
const SIZES: Size[] = [
  // 16 inch laptops (1920x1200 at 125%, 2560x1600 at 150%, 1920x1200 at 150%, MacBook Pro 16, 1080p)
  { w: 1536, h: 730 }, { w: 1707, h: 900 }, { w: 1280, h: 650 }, { w: 1728, h: 960 }, { w: 1920, h: 1030 },
  // other computers and ultrawide
  { w: 1366, h: 620 }, { w: 1440, h: 900 }, { w: 1600, h: 760 }, { w: 2560, h: 1300 }, { w: 3440, h: 1300 },
  // tablets (768x1024 runs as a desktop window: its scrollbar used to flip the 768px breakpoint)
  { w: 768, h: 1024 }, { w: 1024, h: 768, touch: true }, { w: 820, h: 1180, touch: true },
  // the shortest windows that still pin the story (480px) and the features (600px)
  { w: 800, h: 480 }, { w: 1024, h: 600 },
  // phones, portrait and landscape
  { w: 320, h: 568, touch: true }, { w: 360, h: 740, touch: true }, { w: 390, h: 844, touch: true },
  { w: 430, h: 932, touch: true }, { w: 844, h: 390, touch: true }, { w: 667, h: 375, touch: true },
];

const args = process.argv.slice(2);
const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const wanted = flag('--sizes')?.split(',');
const only = flag('--only');
const dpr = Number(flag('--dpr') ?? 1);
const shotDir = flag('--shots');
if (shotDir) mkdirSync(shotDir, { recursive: true });
const sizes = SIZES.filter((s) => !wanted || wanted.includes(`${s.w}x${s.h}`));
const runs = (part: string) => !only || only.split(',').includes(part);

const findings: string[] = [];
let checks = 0;
function check(ok: boolean, where: string, detail: string) {
  checks++;
  if (ok) return;
  findings.push(`${where}: ${detail}`);
  console.log(`  FAIL ${where}: ${detail}`);
}
async function shot(page: Page, name: string) {
  if (!shotDir) return;
  // Only for people to look at: a slow software-rendered screenshot must not end the run, but it is reported.
  await page
    .screenshot({ path: join(shotDir, `${name}.png`), timeout: 20_000 })
    .catch((error: Error) => console.log(`  no screenshot ${name}: ${error.message.slice(0, 60)}`));
}

/* ---------------------------------------------------------------- servers */

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitFor(url: string, child: ChildProcess) {
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error(`server for ${url} exited with ${child.exitCode}`);
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no answer from ${url}`);
}

async function startServers(): Promise<{ base: string; stop(): Promise<void> }> {
  const [api, web] = [await freePort(), await freePort()];
  const base = `http://127.0.0.1:${web}`;
  const dataDir = mkdtempSync(join(tmpdir(), 'minuvo-responsive-'));
  const children: ChildProcess[] = [];
  const stop = async () => {
    await Promise.all(
      children.map((c) =>
        c.exitCode !== null || c.signalCode !== null
          ? undefined
          : new Promise<void>((resolve) => {
              c.once('exit', () => resolve());
              c.kill();
            }),
      ),
    );
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  try {
    const backend = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
      cwd: join(ROOT, 'backend'),
      stdio: 'ignore',
      env: {
        ...process.env,
        MOCK_MODE: 'true',
        DATA_DIR: dataDir,
        HOST: '127.0.0.1',
        PORT: String(api),
        ALLOWED_ORIGINS: base,
        LIVE_NOTES: 'true',
        LIVE_NOTES_INTERVAL_MS: '1000',
        LIVE_NOTES_MIN_NEW_SEGMENTS: '1',
      },
    });
    children.push(backend);
    const vite = spawn(
      process.execPath,
      [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), '--host', '127.0.0.1', '--port', String(web), '--strictPort'],
      { cwd: join(ROOT, 'frontend'), stdio: 'ignore', env: { ...process.env, BACKEND_URL: `http://127.0.0.1:${api}` } },
    );
    children.push(vite);
    await waitFor(`http://127.0.0.1:${api}/api/config`, backend);
    await waitFor(base, vite);
    return { base, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

/* ---------------------------------------------------------------- checks */

/** Overflow, clipped text and (on touch layouts) small targets, for whatever screen is showing. */
async function audit(page: Page, where: string, touch = false) {
  const r = await page.evaluate((isTouch) => {
    const doc = document.documentElement;
    const label = (el: Element) => `${el.tagName.toLowerCase()}.${(el.getAttribute('class') ?? '').split(' ')[0]}`;
    const skip = '.lp-canvas-host, .lp-stage__backdrop, .pill-nav__measure, .visually-hidden, [data-card]:not([data-active="true"])';
    const outside = new Set<string>();
    const clipped = new Set<string>();
    for (const el of document.querySelectorAll<HTMLElement>('body *')) {
      if (el.closest(skip) && !(el.closest('[data-card]') && getComputedStyle(el.closest('[data-card]')!).opacity === '1')) continue;
      const box = el.getBoundingClientRect();
      const css = getComputedStyle(el);
      if (box.width <= 1 || box.height <= 1 || css.visibility === 'hidden') continue;
      if (box.left < -1 || box.right > doc.clientWidth + 1) {
        outside.add(`${label(el)} ${Math.round(box.left)}..${Math.round(box.right)}`);
      }
      const clips = css.overflowX === 'hidden' || css.overflowX === 'clip';
      const hasText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent?.trim());
      if (clips && hasText && css.textOverflow !== 'ellipsis' && !el.closest('.pill-nav') && el.scrollWidth > el.clientWidth + 1) {
        clipped.add(`${label(el)} ${el.scrollWidth}>${el.clientWidth}`);
      }
    }
    const small = new Set<string>();
    if (isTouch) {
      const targets =
        'button, summary, select, [role="menuitem"], a.mn-button, .pill-nav a, .lp-footer nav a, input:not([type="checkbox"]):not([type="radio"]), .nls__option, .sf-segmented__option';
      for (const el of document.querySelectorAll<HTMLElement>(targets)) {
        if (el.closest('.pill-nav__measure') || el.closest('[aria-hidden="true"]')) continue;
        const box = el.getBoundingClientRect();
        if (box.width < 1 || getComputedStyle(el).visibility === 'hidden') continue;
        if (box.height < 43.5 || box.width < 43.5) {
          small.add(`${label(el)} "${(el.getAttribute('aria-label') ?? el.innerText).trim().slice(0, 24)}" ${Math.round(box.width)}x${Math.round(box.height)}`);
        }
      }
    }
    const list = (s: Set<string>) => [...s].slice(0, 6).join('; ');
    return {
      overflow: doc.scrollWidth - doc.clientWidth,
      outside: list(outside),
      clipped: list(clipped),
      small: list(small),
    };
  }, touch);
  check(r.overflow <= 0, where, `page scrolls sideways by ${r.overflow}px`);
  check(!r.outside, where, `outside the viewport: ${r.outside}`);
  check(!r.clipped, where, `clipped text: ${r.clipped}`);
  if (touch) check(!r.small, where, `touch targets under 44px: ${r.small}`);
}

const box = (page: Page, selector: string) =>
  page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  }, selector);

/** Which sides of `card` show the black bezel (a dark run of at least 3 px) in the rendered page. */
async function bezelSides(page: Page, card: { left: number; top: number; right: number; bottom: number }) {
  const png = (await page.screenshot({ scale: 'css' })).toString('base64');
  return page.evaluate(
    async ([data, c]) => {
      const img = new Image();
      img.src = `data:image/png;base64,${data}`;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      const px = ctx.getImageData(0, 0, img.width, img.height).data;
      const cx = Math.round((c.left + c.right) / 2);
      const cy = Math.round((c.top + c.bottom) / 2);
      const scan = (sx: number, sy: number, dx: number, dy: number) => {
        let run = 0;
        let x = Math.round(sx);
        let y = Math.round(sy);
        while (x >= 0 && y >= 0 && x < img.width && y < img.height) {
          const i = (y * img.width + x) * 4;
          run = px[i]! < 60 && px[i + 1]! < 60 && px[i + 2]! < 60 ? run + 1 : 0;
          if (run >= 3) return true;
          x += dx;
          y += dy;
        }
        return false;
      };
      return {
        left: scan(c.left - 1, cy, -1, 0),
        right: scan(c.right + 1, cy, 1, 0),
        top: scan(cx, c.top - 1, 0, -1),
        bottom: scan(cx, c.bottom + 1, 0, 1),
      };
    },
    [png, card] as const,
  );
}

async function openLanding(browser: Browser, base: string, size: Size) {
  const context = await browser.newContext({
    viewport: { width: size.w, height: size.h },
    deviceScaleFactor: dpr,
    hasTouch: size.touch,
    isMobile: size.touch,
  });
  // tsx wraps named functions with __name(); page.evaluate bodies need it defined in the page.
  await context.addInitScript('window.__name = (f) => f;');
  const page = await context.newPage();
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await settle(page);
  return { context, page };
}

/** Waits for the scene (or its static replacement), fonts and the nav intro. */
async function settle(page: Page) {
  await page.waitForFunction(
    () => document.querySelector('.lp[data-motion="static"]') || document.querySelector('.lp-canvas-host[data-ready="true"]'),
    undefined,
    { timeout: 90_000 },
  );
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForTimeout(1200);
}

const isStory = (page: Page) => page.evaluate(() => document.querySelector('.lp')?.getAttribute('data-motion') === 'story');

const scrollStage = (page: Page, progress: number) =>
  page.evaluate((p) => {
    const stage = document.querySelector<HTMLElement>('.lp-stage')!;
    const sticky = document.querySelector<HTMLElement>('.lp-stage__sticky')!;
    window.scrollTo(0, (stage.offsetHeight - sticky.offsetHeight) * p);
  }, progress);

/** End of the laptop story: the card is settled, unclipped, in view and (wide) inside the bezel. */
async function checkHandoff(page: Page, where: string) {
  await scrollStage(page, 1);
  await page
    .waitForFunction(() => Number(getComputedStyle(document.querySelector('.lp-caption')!).opacity) > 0.995, undefined, { timeout: 20_000 })
    .catch(() => check(false, where, 'the hand-off card never appeared'));
  await page.waitForTimeout(1200);
  const card = (await box(page, '.lp-caption'))!;
  const stage = (await box(page, '.lp-stage__sticky'))!;
  const nav = (await box(page, '.pill-nav'))!;
  const at = `card ${[card.left, card.top, card.right, card.bottom].map(Math.round).join(',')}`;
  check(card.left >= 0 && card.right <= stage.right && card.bottom <= stage.bottom, where, `hand-off ${at} leaves the stage`);
  check(card.top >= nav.bottom, where, `hand-off ${at} is under the nav (${Math.round(nav.bottom)})`);
  const inner = await page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('.lp-caption')!;
    const outer = el.getBoundingClientRect();
    const spill: string[] = [];
    for (const child of el.querySelectorAll('*')) {
      const r = child.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      if (r.left < outer.left || r.right > outer.right + 1 || r.top < outer.top || r.bottom > outer.bottom + 1) {
        spill.push(child.className || child.tagName);
      }
    }
    const boxOf = (sel: string) => el.querySelector(sel)?.getBoundingClientRect();
    const notes = boxOf('.lp-notes-mini');
    const people = [...el.querySelectorAll('.lp-person')].map((p) => p.getBoundingClientRect()).filter((r) => r.width > 0);
    const overlap = Boolean(notes && notes.width > 0 && people.some((p) => p.right > notes.left && p.bottom > notes.top && p.left < notes.right));
    const lines = [...el.querySelectorAll('.lp-caption__line')].filter((l) => l.getBoundingClientRect().height > 0);
    const sizes = [...el.querySelectorAll('.lp-orig, .lp-trans')]
      .filter((t) => t.getBoundingClientRect().height > 0)
      .map((t) => parseFloat(getComputedStyle(t).fontSize));
    return { spill: [...new Set(spill)].slice(0, 5).join(', '), overlap, lines: lines.length, minFont: Math.min(...sizes) };
  });
  check(!inner.spill, where, `card content leaves the card: ${inner.spill}`);
  check(!inner.overlap, where, 'participants run under the notes column');
  check(inner.lines >= 1 && inner.minFont >= 14, where, `card shows ${inner.lines} caption lines at ${inner.minFont}px`);

  const wide = await page.evaluate(() => matchMedia('(min-aspect-ratio: 1/1)').matches);
  if (wide) {
    const sides = await bezelSides(page, card);
    const missing = Object.entries(sides).filter(([, seen]) => !seen).map(([side]) => side);
    check(missing.length === 0, where, `card spills out of the laptop screen (no bezel visible: ${missing.join(', ')}; ${at})`);
  }
}

async function checkFeatures(page: Page, where: string, id: string) {
  for (let i = 0; i < 4; i++) {
    const pinned = await page.evaluate((n) => {
      const section = document.querySelector<HTMLElement>('.lp-features')!;
      const sticky = getComputedStyle(document.querySelector('.lp-features__sticky')!).position === 'sticky';
      const top = section.getBoundingClientRect().top + window.scrollY;
      if (sticky) window.scrollTo(0, top + ((section.offsetHeight - window.innerHeight) * (n + 0.5)) / 4);
      else document.querySelector(`[data-feature="${n}"]`)!.scrollIntoView({ block: 'center' });
      return sticky;
    }, i);
    await page.waitForTimeout(900);
    if (i === 2) await shot(page, `${id}-features`);
    await audit(page, `${where} features ${i + 1}`);
    if (!pinned) continue;
    const nav = (await box(page, '.pill-nav'))!;
    const list = (await box(page, '.lp-features__left'))!;
    const card = (await box(page, '.lp-feat-card[data-active="true"]'))!;
    const height = await page.evaluate(() => window.innerHeight);
    for (const [name, b] of [['list', list], ['card', card]] as const) {
      check(b.top >= nav.bottom - 0.5 && b.bottom <= height, where, `pinned feature ${i + 1} ${name} ${Math.round(b.top)}..${Math.round(b.bottom)} does not fit ${Math.round(nav.bottom)}..${height}`);
    }
    const stacked = card.left < list.right - 1 && card.top < list.bottom - 1;
    check(!stacked, where, `pinned feature ${i + 1}: the card covers the list`);
  }
}

async function landing(browser: Browser, base: string, size: Size) {
  const id = `${size.w}x${size.h}`;
  const where = `landing ${id}`;
  const { context, page } = await openLanding(browser, base, size);
  const nav = (await box(page, '.pill-nav'))!;
  const h1 = (await box(page, '.lp-hero h1'))!;
  const lede = (await box(page, '.lp-lede'))!;
  const hero = (await box(page, '.lp-hero'))!;
  await shot(page, `${id}-hero`);
  await audit(page, `${where} hero`, size.touch);
  check(h1.top >= nav.bottom, where, `headline (${Math.round(h1.top)}) is under the nav (${Math.round(nav.bottom)})`);
  check(h1.bottom <= lede.top, where, 'headline covers the subline');
  // Story: the closed laptop (its hinge) starts at 88% of the height (portrait: 90% on tablets, 92% on phones). Stacked: a thin edge.
  const story = await isStory(page);
  const laptopTop = story ? hero.top + (hero.bottom - hero.top) * (size.w >= size.h ? 0.88 : size.w >= 700 ? 0.9 : 0.92) : hero.bottom - 18;
  check(lede.bottom + 8 <= laptopTop, where, `subline (${Math.round(lede.bottom)}) touches the laptop edge (${Math.round(laptopTop)})`);

  if (story) {
    for (const p of [0.3, 0.62]) {
      await scrollStage(page, p);
      await page.waitForTimeout(p === 0.62 ? 2600 : 1400);
      const lead = (await box(page, '.lp-lead h2'))!;
      check(lead.top >= nav.bottom, `${where} at ${p}`, `lead line (${Math.round(lead.top)}) is under the nav (${Math.round(nav.bottom)})`);
      await audit(page, `${where} at ${p}`);
    }
    await shot(page, `${id}-open`);
    await checkHandoff(page, `${where} hand-off`);
    await shot(page, `${id}-handoff`);
  } else {
    await page.evaluate(() => document.querySelector('.lp-laptop')!.scrollIntoView());
    await page.waitForTimeout(400);
    await shot(page, `${id}-open`);
    await page.evaluate(() => document.querySelector('.lp-caption')!.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(400);
    await audit(page, `${where} stacked card`);
    await shot(page, `${id}-handoff`);
  }
  await checkFeatures(page, where, id);
  for (const beat of ['works', 'export', 'close']) {
    await page.evaluate((b) => document.querySelector(`[data-beat="${b}"]`)!.scrollIntoView(), beat);
    await page.waitForTimeout(1600);
    await audit(page, `${where} ${beat}`);
    await shot(page, `${id}-${beat}`);
  }
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForTimeout(500);
  await audit(page, `${where} footer`, size.touch);
  const toggle = page.locator('.pill-nav__toggle');
  if (await toggle.isVisible().catch(() => false)) {
    await toggle.click();
    await page.waitForTimeout(900);
    await audit(page, `${where} open menu`, size.touch);
    const panel = (await box(page, '.pill-nav__panel')) ?? { bottom: 0 };
    check(panel.bottom <= size.h, where, `open menu ends at ${Math.round(panel.bottom)}, below the viewport, and cannot be scrolled`);
    await shot(page, `${id}-menu`);
  }
  await context.close();
}

/** Resizes in the middle of the laptop story; the card and the 3D screen must stay together. */
async function resizes(browser: Browser, base: string) {
  const cases: Array<[Size, Size]> = [
    [{ w: 1920, h: 1030 }, { w: 1280, h: 650 }],
    [{ w: 1280, h: 650 }, { w: 1920, h: 1030 }],
    [{ w: 1440, h: 900 }, { w: 768, h: 1024 }],
    [{ w: 820, h: 1180, touch: true }, { w: 1180, h: 820, touch: true }],
    [{ w: 1180, h: 820, touch: true }, { w: 820, h: 1180, touch: true }],
    [{ w: 390, h: 844, touch: true }, { w: 844, h: 390, touch: true }],
    [{ w: 844, h: 390, touch: true }, { w: 390, h: 844, touch: true }],
  ];
  for (const [from, to] of cases) {
    const where = `resize ${from.w}x${from.h} to ${to.w}x${to.h}`;
    console.log(where);
    const { context, page } = await openLanding(browser, base, from);
    if (await isStory(page)) await scrollStage(page, 0.95);
    await page.waitForTimeout(1800);
    await page.setViewportSize({ width: to.w, height: to.h });
    await page.waitForTimeout(1500);
    await settle(page);
    await audit(page, where);
    if (await isStory(page)) await checkHandoff(page, where);
    await shot(page, `resize-${from.w}x${from.h}-${to.w}x${to.h}`);
    await context.close();
  }
}

const PASSWORD = 'responsive-check-1';

async function pages(browser: Browser, base: string, size: Size) {
  const id = `${size.w}x${size.h}`;
  const context = await browser.newContext({ viewport: { width: size.w, height: size.h }, deviceScaleFactor: dpr, hasTouch: size.touch, isMobile: size.touch });
  await context.addInitScript('window.__name = (f) => f;');
  const page = await context.newPage();
  for (const [name, path] of [['signup', '/signup'], ['login', '/login'], ['not-found', '/no-such-page']] as const) {
    await page.goto(base + path);
    await page.waitForSelector('h1');
    await page.waitForTimeout(500);
    await audit(page, `${name} ${id}`, size.touch);
    const submit = page.locator('.auth-card .mn-button').last();
    await submit.scrollIntoViewIfNeeded();
    const b = await submit.boundingBox();
    check(Boolean(b && b.y >= 0 && b.y + b.height <= size.h + 1), `${name} ${id}`, 'the main button cannot be scrolled into view');
    await shot(page, `${id}-${name}`);
  }
  await context.close();
}

/** One mock meeting per input type; every size of that type is checked on each screen. */
async function app(browser: Browser, base: string, touch: boolean) {
  const group = sizes.filter((s) => Boolean(s.touch) === touch);
  if (group.length === 0) return;
  const context = await browser.newContext({
    viewport: { width: group[0]!.w, height: group[0]!.h },
    deviceScaleFactor: dpr,
    hasTouch: touch,
    isMobile: touch,
    permissions: ['microphone'],
  });
  await context.addInitScript('window.__name = (f) => f;');
  const page = await context.newPage();
  const each = async (name: string, extra?: (where: string) => Promise<void>) => {
    for (const s of group) {
      const id = `${s.w}x${s.h}`;
      await page.setViewportSize({ width: s.w, height: s.h });
      await page.waitForTimeout(350);
      await audit(page, `${name} ${id}`, touch);
      await extra?.(`${name} ${id}`);
      await shot(page, `${id}-${name}`);
    }
  };

  await page.goto(`${base}/signup`);
  await page.getByLabel('Name', { exact: true }).fill('Responsive check with a long name');
  await page.getByLabel('Email').fill('responsive@example.com');
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.waitForURL('**/app');
  await page.waitForSelector('h1');
  await each('home');
  await page.locator('.app-menu__trigger').click();
  await each('home-menu');
  await page.keyboard.press('Escape');

  await page.goto(`${base}/app/new`);
  const start = page.getByRole('button', { name: 'Start meeting' });
  await start.waitFor();
  await page.waitForTimeout(800);
  await each('setup', async (where) => {
    await start.scrollIntoViewIfNeeded();
    const b = await start.boundingBox();
    const h = page.viewportSize()!.height;
    check(Boolean(b && b.y >= 0 && b.y + b.height <= h + 1), where, 'Start meeting cannot be scrolled into view');
  });

  // Microphone only: headless chromium has no tab picker.
  const tab = page.getByLabel('Meeting tab');
  if ((await tab.count()) && (await tab.isEnabled()) && (await tab.isChecked())) await tab.uncheck({ force: true });
  await start.scrollIntoViewIfNeeded();
  await start.click();
  const stop = page.getByRole('button', { name: 'End and summarize' });
  await stop.waitFor({ timeout: 30_000 });
  await page.waitForFunction(() => document.querySelectorAll('.ts-row').length >= 4, undefined, { timeout: 60_000 });

  const live = async (where: string) => {
    await page.locator('.ts-scroll').evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await page.waitForTimeout(250);
    await page.evaluate(() => window.scrollTo(0, 0));
    const r = await page.evaluate(() => {
      const b = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
      const rows = document.querySelectorAll('.ts-row');
      const last = rows[rows.length - 1]!.getBoundingClientRect();
      const bars = document.querySelector('.controls')!;
      const cut = [...bars.querySelectorAll('button')].filter((btn) => {
        const x = btn.getBoundingClientRect();
        const hit = document.elementFromPoint(x.left + x.width / 2, x.top + x.height / 2);
        return x.bottom > window.innerHeight + 1 || x.top < 0 || !hit || !btn.contains(hit);
      });
      return {
        lastBottom: last.bottom,
        scrollBottom: b('.ts-scroll').bottom,
        scrollHeight: b('.ts-scroll').height,
        controlsTop: b('.controls').top,
        cut: cut.map((c) => c.getAttribute('aria-label') ?? c.textContent).join(', '),
      };
    });
    check(r.scrollBottom <= r.controlsTop + 1, where, `transcript (${Math.round(r.scrollBottom)}) runs behind the controls (${Math.round(r.controlsTop)})`);
    check(r.lastBottom <= r.controlsTop + 1, where, `last line (${Math.round(r.lastBottom)}) is behind the controls (${Math.round(r.controlsTop)})`);
    check(r.scrollHeight >= 88, where, `only ${Math.round(r.scrollHeight)}px of transcript is visible`);
    check(!r.cut, where, `controls not reachable: ${r.cut}`);
  };
  await each('live', live);
  const largeText = page.getByRole('button', { name: 'Larger text' });
  await largeText.click();
  await each('live-large', live);
  await largeText.click();
  const notes = page.getByRole('button', { name: 'Live notes' });
  if (await notes.count()) {
    await notes.click();
    await each((await notes.getAttribute('aria-pressed')) === 'true' ? 'live-notes' : 'live-notes-closed', live);
  } else {
    check(false, `live (${touch ? 'touch' : 'desktop'})`, 'the live notes button is missing, so that layout was not checked');
  }

  await stop.click();
  await page.getByRole('heading', { name: 'Meeting finished' }).waitFor({ timeout: 60_000 });
  await page.locator('.dl-export button').first().waitFor({ timeout: 60_000 });
  await page.waitForTimeout(800);
  await each('ended', async (where) => {
    const buttons = page.locator('.dl .mn-button, .dl-export .mn-button');
    const height = page.viewportSize()!.height;
    for (let i = 0; i < (await buttons.count()); i++) {
      await buttons.nth(i).scrollIntoViewIfNeeded();
      const b = await buttons.nth(i).boundingBox();
      check(Boolean(b && b.y >= -1 && b.y + b.height <= height + 1), where, `export button ${i + 1} cannot be scrolled into view`);
    }
    await page.evaluate(() => window.scrollTo(0, 0));
  });
  await page.locator('.ended__transcript summary').click();
  await page.locator('.app-menu__trigger').click();
  await each('ended-menu');
  await context.close();
}

/* ---------------------------------------------------------------- run */

const external = flag('--base');
const servers = external ? { base: external.replace(/\/+$/, ''), stop: async () => undefined } : await startServers();
const MEDIA = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'];
// Only the landing needs (software) WebGL; with it, screenshots of the live view time out.
const WEBGL = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
async function withBrowser(flags: string[], run: (browser: Browser) => Promise<void>) {
  // Real Windows browsers have a 15px scrollbar that media queries include and the layout does not.
  const browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ['--hide-scrollbars'], args: flags });
  try {
    await run(browser);
  } finally {
    await browser.close();
  }
}
try {
  if (runs('landing') || (runs('resize') && !wanted)) {
    await withBrowser(WEBGL, async (browser) => {
      for (const size of runs('landing') ? sizes : []) {
        console.log(`landing ${size.w}x${size.h}${size.touch ? ' (touch)' : ''}`);
        await landing(browser, servers.base, size);
      }
      if (runs('resize') && !wanted) await resizes(browser, servers.base);
    });
  }
  if (runs('pages') || runs('app')) {
    await withBrowser(MEDIA, async (browser) => {
      for (const size of runs('pages') ? sizes : []) await pages(browser, servers.base, size);
      for (const touch of runs('app') ? [false, true] : []) {
        console.log(`app (${touch ? 'touch' : 'desktop'})`);
        await app(browser, servers.base, touch);
      }
    });
  }
} finally {
  await servers.stop();
}

console.log(`\n${checks} checks, ${findings.length} findings`);
for (const finding of findings) console.log(`- ${finding}`);
// A run that checked nothing (a typo in --sizes or --only) must not look green.
process.exitCode = findings.length > 0 || checks === 0 ? 1 : 0;
