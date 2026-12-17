// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { load, tile } from './meet-helpers';
import { loadPlatformFixture } from './platform-helpers';

const SOURCE = readFileSync(join(__dirname, '..', 'tools', 'meet-probe.js'), 'utf8');

function setUrl(url: string): void {
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(url);
}

describe('tools/meet-probe.js is read-only', () => {
  it('contains no way to send data out or to change the page', () => {
    const code = SOURCE.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const forbidden = [
      /\bfetch\s*\(/, /XMLHttpRequest/, /sendBeacon/, /WebSocket/, /postMessage/, /EventSource/, /importScripts/, /\bimport\s*\(/,
      /\.click\s*\(/, /\.focus\s*\(/, /dispatchEvent/, /\.submit\s*\(/, /scroll(To|By|IntoView)/,
      /\.(appendChild|append|prepend|insertBefore|insertAdjacentHTML|insertAdjacentElement|replaceWith|remove|removeChild)\s*\(/,
      /\.(setAttribute|removeAttribute|toggleAttribute|setAttributeNS)\s*\(/,
      /\.(innerHTML|outerHTML|textContent|innerText|className|value)\s*=[^=]/, /\.style\b/, /classList\.(add|remove|toggle|replace)/,
      /localStorage|sessionStorage|indexedDB|document\.cookie|navigator\.clipboard|chrome\./, /\beval\s*\(|new Function/,
      /window\.\w+\s*=[^=]/, /globalThis\.\w+\s*=[^=]/,
    ];
    for (const re of forbidden) expect(code, String(re)).not.toMatch(re);
  });

  it('is valid plain JavaScript that does nothing on a non-meeting page except say so', () => {
    setUrl('https://example.org/');
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    (0, eval)(SOURCE);
    const line = String(log.mock.calls.at(-1)?.[0]);
    log.mockRestore();
    expect(line).toContain('MINUVO_PROBE_JSON');
    expect(JSON.parse(line.replace('MINUVO_PROBE_JSON ', ''))).toMatchObject({ platform: 'unknown' });
  });
});

describe('meet probe run', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setUrl('https://meet.google.com/abc-defg-hij');
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('prints one JSON with structure and per-strategy series, no names, no real ids, ', async () => {
    load('grid-meter.html');
    tile(101).setAttribute('aria-label', 'More options for Ada Example');
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    (0, eval)(SOURCE);

    const meter = tile(101).querySelector('.Hj1YDf')!;
    for (let i = 0; i < 110; i++) {
      // Ada's meter animates for 5 s while the others stay still.
      if (i < 25) meter.setAttribute('class', i % 2 ? 'Hj1YDf' : 'Hj1YDf tok' + (i % 3));
      await vi.advanceTimersByTimeAsync(200);
    }
    const printed = lines.find((l) => l.startsWith('MINUVO_PROBE_JSON '));
    expect(printed).toBeDefined();
    const text = printed!.replace('MINUVO_PROBE_JSON ', '');
    const result = JSON.parse(text);

    expect(result).toMatchObject({ platform: 'meet', sampleMs: 200 });
    expect(Object.keys(result.participantTags)).toHaveLength(4);
    expect(result.structure).toHaveLength(4);
    const adaTag = Object.entries(result.participantTags).find(([, v]) => (v as { initial: string }).initial === 'A')![0];
    expect(result.seriesPerTag[adaTag].meterMutations.length).toBeGreaterThan(5);
    expect(result.summaryPerTag[adaTag].meterMutations.samplesActive).toBeGreaterThan(5);
    expect(result.topAnimatedElements[0]).toMatchObject({ tile: adaTag, tag: 'div' });
    expect(Object.keys(result.topAnimatedElements[0].tokensAdded).length).toBeGreaterThan(0);
    const adaStructure = result.structure.find((s: { tag: string }) => s.tag === adaTag);
    expect(adaStructure.ariaLabels).toHaveProperty('More options for <NAME>');
    expect(adaStructure.mediaIdEqualsPid).toBe(true);
    expect(adaStructure.attrs['data-participant-id']).toBe('spaces/<ID:3>/devices/<N>');

    for (const secret of ['Ada', 'Bora', 'Cem', 'Example', 'AAA']) expect(text, secret).not.toContain(secret);
    expect(adaStructure.attrs['aria-label']).toBe('More options for <NAME>');
  });

  it('does not touch the DOM (serialised page identical apart from the test’s own mutations)', async () => {
    load('grid-meter.html');
    const snapshot = document.body.innerHTML;
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    (0, eval)(SOURCE);
    await vi.advanceTimersByTimeAsync(21_000);
    expect(document.body.innerHTML).toBe(snapshot);
  });
});

describe('teams probe run', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setUrl('https://teams.microsoft.com/v2/');
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('detects the platform, tags tiles without ids, prints no names and does not touch the DOM', async () => {
    loadPlatformFixture('teams', 'stage-grid.html');
    const snapshot = document.body.innerHTML;
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    (0, eval)(SOURCE);
    await vi.advanceTimersByTimeAsync(21_000);
    const text = lines.find((l) => l.startsWith('MINUVO_PROBE_JSON '))!.replace('MINUVO_PROBE_JSON ', '');
    const result = JSON.parse(text);
    expect(result.platform).toBe('teams');
    expect(Object.keys(result.participantTags)).toHaveLength(4);
    expect(result.structure[0].attrs['data-tid']).toBe('video-item-container-<NAME>');
    expect(result.structure.some((s: { flagElements: Record<string, number> }) => (s.flagElements.ringOpacity ?? 0) > 0)).toBe(true);
    expect(result.selfLikeTags.length).toBeGreaterThan(0);
    for (const secret of ['Ada', 'Bora', 'Cem', 'Hasan', 'Example']) expect(text, secret).not.toContain(secret);
    expect(document.body.innerHTML).toBe(snapshot);
  });
});

describe('zoom probe run', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setUrl('https://app.zoom.us/wc/123456789/join');
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('detects the platform, records the --active frame and the pane icon, prints no names, does not touch the DOM', async () => {
    loadPlatformFixture('zoom', 'participants-pane.html');
    document.querySelector('.speaker-bar-container__video-frame')!.classList.add('speaker-bar-container__video-frame--active');
    const snapshot = document.body.innerHTML;
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    (0, eval)(SOURCE);
    await vi.advanceTimersByTimeAsync(21_000);
    const text = lines.find((l) => l.startsWith('MINUVO_PROBE_JSON '))!.replace('MINUVO_PROBE_JSON ', '');
    const result = JSON.parse(text);
    expect(result.platform).toBe('zoom');
    expect(Object.keys(result.participantTags).sort()).toEqual(['P1', 'P2', 'P3']); // Ada, Hasan, Dara (tile and row share a tag)
    const series = Object.values(result.seriesPerTag).flatMap((s) => Object.keys(s as object));
    expect(series).toContain('activeFrame');
    expect(series).toContain('rowSpeakingIcon');
    for (const secret of ['Ada', 'Dara', 'Hasan', 'Example']) expect(text, secret).not.toContain(secret);
    expect(document.body.innerHTML).toBe(snapshot);
  });
});

