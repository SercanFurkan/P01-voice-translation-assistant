import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PlatformAdapter } from '../src/meet/adapter';
import type { MeetParticipant, SpeakingEdge } from '../src/meet/contract';
import { MeetTracker } from '../src/meet/tracker';

export function loadPlatformFixture(dir: string, name: string): void {
  document.body.innerHTML = readFileSync(join(__dirname, 'fixtures', dir, name), 'utf8');
}

/** Tracker + manual clock for platforms that are read by polling only. `lit` = elements whose ring/indicator is "on". */
export function pollHarness(adapter: PlatformAdapter, getStyle: (el: Element, pseudo?: string) => { opacity?: string } = () => ({ opacity: '0' })) {
  let t = 1_000_000;
  const roster: MeetParticipant[][] = [];
  const edges: SpeakingEdge[] = [];
  const logs: string[] = [];
  const tracker = new MeetTracker({
    adapter,
    root: document,
    now: () => t,
    getStyle,
    onParticipants: (p) => roster.push(p),
    onSpeaking: (e) => edges.push(...e),
    log: (l) => logs.push(l),
  });
  tracker.start();
  return {
    tracker,
    roster,
    edges,
    logs,
    get now() {
      return t;
    },
    run(ms: number) {
      for (let i = 0; i < ms / 200; i++) {
        t += 200;
        tracker.tick();
      }
    },
    startsOf: (pid: string) => edges.filter((e) => e.pid === pid && e.speaking),
    stopsOf: (pid: string) => edges.filter((e) => e.pid === pid && !e.speaking),
  };
}
