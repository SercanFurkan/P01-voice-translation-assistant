import type { PlatformAdapter } from '../../adapter';
import { isMeetCallUrl } from '../../contract';
import { ChurnTracker } from './churn';
import { pidOf, scanRoster } from './reader';
import { TILE_SELECTOR } from './selectors';
import { SpeakingDetector } from './speaking';

/** Google Meet: tiles carry a participant id; speaking = class-mutation bursts on the voice meter (see selectors.ts). */
export const meetAdapter: PlatformAdapter = {
  id: 'meet',
  isCallUrl: isMeetCallUrl,
  scan: (root, previousSelfPid) => scanRoster(root, previousSelfPid),
  createSource() {
    const churn = new ChurnTracker();
    const detector = new SpeakingDetector(churn);
    return {
      detect: (scan, now) => detector.detect(scan, now),
      note: (target, pid, now) => churn.note(target, pid, now),
      forget: (pid) => churn.forget(pid),
      prune: (now) => churn.prune(now),
    };
  },
  locateTile(target, shareElements) {
    const tile = target.closest?.(TILE_SELECTOR);
    if (!tile || shareElements.has(tile)) return null;
    return pidOf(tile);
  },
};
