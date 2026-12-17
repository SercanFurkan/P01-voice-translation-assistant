import type { Activity, RawSpeaking, RosterScan } from '../../roster';
import type { SpeakingSource } from '../../adapter';
import {
  ARIA_SPEAKING_NEGATIVE,
  ARIA_SPEAKING_POSITIVE,
  OUTLINE_SELECTOR,
  RING_MIN_OPACITY,
  RING_PSEUDO,
} from './selectors';

type GetStyle = (el: Element, pseudo?: string) => { opacity?: string };
type Id = 'ring' | 'aria';

/** More than half of the tiles at once (needs 3+ tiles to judge). */
const tooMany = (n: number, people: number) => people >= 3 && n > Math.max(2, Math.ceil(people / 2));

/**
 * Teams speaking strategies:
 *  - ring (primary): the speaking outline's `::before` computed opacity > 0.5 (verified live by two projects);
 *  - aria (explicit, only if a label says so).
 * The `vdi-frame-occlusion` class is deliberately NOT used: two projects measured it as unrelated to speech. The same "more than half lit = layout, not speech" guard as Meet applies.
 */
export function createTeamsSource(getStyle: GetStyle): SpeakingSource {
  return {
    detect(scan: RosterScan, now: number): RawSpeaking {
      const ring: string[] = [];
      const aria: string[] = [];
      for (const p of scan.people) {
        let ringOn = false;
        let ariaOn = false;
        for (const el of p.elements) {
          for (const outline of Array.from(el.querySelectorAll(OUTLINE_SELECTOR))) {
            try {
              const opacity = Number.parseFloat(getStyle(outline, RING_PSEUDO).opacity ?? '');
              if (Number.isFinite(opacity) && opacity > RING_MIN_OPACITY) ringOn = true;
            } catch {
              /* style unreadable: no signal */
            }
          }
          for (const h of [el, ...Array.from(el.querySelectorAll('[aria-label]'))]) {
            const label = h.getAttribute('aria-label') ?? '';
            if (ARIA_SPEAKING_POSITIVE.test(label) && !ARIA_SPEAKING_NEGATIVE.test(label)) ariaOn = true;
          }
        }
        if (ringOn) ring.push(p.pid);
        if (ariaOn) aria.push(p.pid);
      }
      const speaking = new Map<string, Activity>();
      const via: string[] = [];
      let ambiguous = false;
      const take = (id: Id, pids: string[]): void => {
        if (pids.length === 0) return;
        if (tooMany(pids.length, scan.people.length)) {
          ambiguous = true;
          return;
        }
        via.push(id);
        for (const pid of pids) speaking.set(pid, { since: now, last: now });
      };
      take('ring', ring);
      take('aria', aria);
      return { speaking, via, ambiguous: ambiguous && speaking.size === 0 };
    },
  };
}
