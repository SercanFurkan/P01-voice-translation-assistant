import type { PlatformAdapter } from '../../adapter';
import { scanZoom } from './reader';
import { ZOOM_CALL_PATH, ZOOM_HOST } from './selectors';
import { createZoomSource } from './speaking';

/** Zoom web client: frames named by the avatar footer; speaking = the `--active` frame modifier (see selectors.ts). */
export const zoomAdapter: PlatformAdapter = {
  id: 'zoom',
  isCallUrl(href) {
    try {
      const u = new URL(href);
      return u.protocol === 'https:' && ZOOM_HOST.test(u.hostname) && ZOOM_CALL_PATH.test(u.pathname);
    } catch {
      return false;
    }
  },
  scan: (root, previousSelfPid) => scanZoom(root, previousSelfPid),
  createSource: () => createZoomSource(),
};
