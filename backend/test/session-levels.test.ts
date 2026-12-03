import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Translator } from '@p01/shared';
import { createLogger } from '../src/log';
import { openHarness, tick, type Harness } from './helpers/fakes';

const instantTranslator: Translator = {
  model: 'instant',
  async translate(req) {
    return { segmentId: req.segmentId, text: req.text, targetLanguage: req.targetLanguage, model: 'instant', latencyMs: 1 };
  },
};
const both = (over: Parameters<typeof openHarness>[0] = {}) =>
  openHarness({ translator: instantTranslator, ...over });

/** Session with both sources; the audio timeline is advanced by writing silence. */
async function bothSources(over: Parameters<typeof openHarness>[0] = {}): Promise<Harness> {
  const h = await both(over);
  (h.session.config as { audioSources: Array<'mic' | 'tab'> }).audioSources = ['mic', 'tab'];
  return h;
}
const advance = (h: Harness, ms: number) => h.session.writeAudio(new Uint8Array(ms * 32));
const levels = (h: Harness, fromMs: number, n: number, mic: number, tab: number) =>
  h.session.addLevels({ fromMs, frameMs: 100, mic: Array(n).fill(mic), tab: Array(n).fill(tab) });
const finals = (h: Harness) => h.sink.ofType('transcript.final').map((m) => m.segment);

describe('session: levels feed segment.source', () => {
  it('sets mic / tab / mixed per final from the levels', async () => {
    const h = await bothSources();
    advance(h, 9000);
    levels(h, 0, 30, -25, -80); // 0-3 s local
    levels(h, 3000, 30, -80, -25); // 3-6 s remote
    levels(h, 6000, 30, -25, -27); // 6-9 s overlap
    h.stt.current.final('Merhaba.', 'tr', 0, 3000);
    h.stt.current.final('Hello.', 'en', 3000, 6000);
    h.stt.current.final('Both.', 'en', 6000, 9000);
    h.stt.current.final('No levels.', 'en', 9000, 10000);
    expect(finals(h).map((s) => s.source)).toEqual(['mic', 'tab', 'mixed', 'mixed']);
    h.session.dispose();
  });

  it('without levels the segments stay mixed and no speakers appear', async () => {
    const h = await bothSources();
    h.stt.current.final('Merhaba.', 'tr', 0, 3000);
    expect(finals(h)[0]!.source).toBe('mixed');
    expect(finals(h)[0]).not.toHaveProperty('speakerId');
    expect(h.session.speakers.list()).toEqual([]);
    h.session.dispose();
  });

  it('a single-source session ignores levels', async () => {
    const h = await openHarness();
    advance(h, 3000);
    levels(h, 0, 30, -80, -25);
    h.stt.current.final('Merhaba.', 'tr', 0, 3000);
    expect(finals(h)[0]!.source).toBe('mic');
    expect(h.session.speakers.list()).toEqual([]);
    h.session.dispose();
  });

  it('rejects broken timelines and keeps the session healthy', async () => {
    const h = await bothSources();
    advance(h, 1000);
    expect(levels(h, 0, 10, -25, -80)).toBeNull();
    expect(levels(h, 500, 5, -25, -80)).toBe('order');
    expect(levels(h, 50_000, 5, -25, -80)).toBe('ahead');
    h.session.dispose();
  });
});

describe('session: channel speakers (diarization off)', () => {
  it('creates Me and Others lazily; mixed gets no speaker; speakers.update precedes the final', async () => {
    const h = await bothSources();
    advance(h, 9000);
    levels(h, 0, 30, -25, -80);
    levels(h, 3000, 30, -80, -25);
    levels(h, 6000, 30, -25, -27);
    h.stt.current.final('Merhaba.', 'tr', 0, 3000);
    h.stt.current.final('Hello.', 'en', 3000, 6000);
    h.stt.current.final('Both.', 'en', 6000, 9000);
    const [a, b, c] = finals(h);
    const speakers = h.session.speakers.list();
    expect(speakers.map((s) => [s.label, s.origin, s.isLocalUser ?? false])).toEqual([
      ['Me', 'channel', true],
      ['Others', 'channel', false],
    ]);
    expect(a!.speakerId).toBe(speakers[0]!.id);
    expect(b!.speakerId).toBe(speakers[1]!.id);
    expect(c).not.toHaveProperty('speakerId');
    const types = h.sink.messages.map((m) => m.type);
    expect(types.indexOf('speakers.update')).toBeLessThan(types.indexOf('transcript.final'));
    h.session.dispose();
  });
});

describe('session: local user (diarization on)', () => {
  it('marks the mic-dominant speaker after >= 20 s, announces it, leaves names alone', async () => {
    const h = await bothSources({ config: { diarization: true } });
    advance(h, 60_000);
    levels(h, 0, 50, -25, -80);
    levels(h, 5000, 50, -25, -80);
    levels(h, 10_000, 50, -25, -80);
    levels(h, 15_000, 50, -25, -80);
    levels(h, 20_000, 50, -80, -25);
    h.stt.current.final('One.', 'en', 0, 10_000, '1');
    h.stt.current.final('Two.', 'en', 10_000, 19_000, '1');
    expect(h.session.speakers.list().some((s) => s.isLocalUser)).toBe(false);
    h.stt.current.final('Three.', 'en', 20_000, 25_000, '2');
    h.stt.current.final('Four.', 'en', 20_000, 22_000, '1');
    const list = h.session.speakers.list();
    expect(list.filter((s) => s.isLocalUser)).toHaveLength(1);
    expect(list.find((s) => s.isLocalUser)!.id).toBe(finals(h)[0]!.speakerId);
    expect(list.every((s) => s.displayName === undefined || s.displayName === null)).toBe(true);
    expect(h.sink.ofType('speakers.update').at(-1)!.speakers.some((s) => s.isLocalUser)).toBe(true);
    h.session.dispose();
  });
});

describe('levels are never stored or logged', () => {
  it('no log line and no file on disk mentions levels', async () => {
    const lines: string[] = [];
    const log = createLogger({ level: 'debug', sink: (l) => lines.push(l) });
    const h = await bothSources({ log });
    advance(h, 3000);
    levels(h, 0, 30, -27, -83);
    levels(h, 0, 30, -27, -83); // rejected: order
    h.stt.current.final('Merhaba.', 'tr', 0, 3000);
    await h.session.end('user');
    await h.session.settled();
    await tick();
    expect(lines.join('\n')).not.toMatch(/-27|-83|audio\.levels|"mic":\[|levels/i);
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else files.push(p);
      }
    };
    walk(h.deps.config.dataDir);
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) expect(readFileSync(f, 'utf8')).not.toMatch(/levels|"tab":\[/i);
    h.session.dispose();
  });
});
