import type { SpeakingSource } from '../../adapter';
import type { Activity, RawSpeaking, RosterScan } from '../../roster';
import { ACTIVE_FRAME_SELECTOR, MIRROR_STUCK_MS, ROW_SPEAKING_ICON_SELECTOR } from './selectors';

type Id = 'frame' | 'rowIcon' | 'mirror';

/** More than half of the tiles at once (needs 3+ people to judge). */
const tooMany = (n: number, people: number) => people >= 3 && n > Math.max(2, Math.ceil(people / 2));

/**
 * Zoom speaking strategies:
 *  - frame (primary): the thumbnail/gallery frame carries the `--active` BEM modifier (verified live for thumbnails);
 *  - rowIcon (primary): the participants-pane row shows the speaking icon (verified live; pane must be open);
 *  - mirror (fallback): the large tile names the dominant speaker. It keeps showing the last speaker in silence, so it is
 *    used only until a primary signal has proven itself, and a person it shows for 30 s without change is dropped.
 */
export function createZoomSource(): SpeakingSource {
  let primaryProven = false;
  let mirrorPid: string | null = null;
  let mirrorSince = 0;
  return {
    detect(scan: RosterScan, now: number): RawSpeaking {
      const frame: string[] = [];
      const rowIcon: string[] = [];
      for (const p of scan.people) {
        if (p.elements.some((el) => el.hasAttribute('class') && el.matches(ACTIVE_FRAME_SELECTOR))) frame.push(p.pid);
        if (p.elements.some((el) => el.querySelector(ROW_SPEAKING_ICON_SELECTOR))) rowIcon.push(p.pid);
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
      take('frame', frame);
      take('rowIcon', rowIcon);
      if (speaking.size > 0) primaryProven = true;

      const mirror = scan.mirrorName ? scan.people.find((p) => p.name?.toLowerCase() === scan.mirrorName!.toLowerCase()) : undefined;
      if (mirror?.pid !== mirrorPid) {
        mirrorPid = mirror?.pid ?? null;
        mirrorSince = now;
      }
      if (!primaryProven && !ambiguous && mirror && now - mirrorSince < MIRROR_STUCK_MS) take('mirror', [mirror.pid]);
      return { speaking, via, ambiguous: ambiguous && speaking.size === 0 };
    },
  };
}
