import type { PlatformAdapter } from '../../adapter';
import { scanTeams } from './reader';
import { TEAMS_HOSTS } from './selectors';
import { createTeamsSource } from './speaking';

/** Microsoft Teams web: tiles named by data-tid; speaking = the ring's computed `::before` opacity (see selectors.ts). */
export const teamsAdapter: PlatformAdapter = {
  id: 'teams',
  isCallUrl(href) {
    try {
      const u = new URL(href);
      return u.protocol === 'https:' && TEAMS_HOSTS.test(u.hostname);
    } catch {
      return false;
    }
  },
  scan: (root, previousSelfPid) => scanTeams(root, previousSelfPid),
  createSource: ({ getStyle }) => createTeamsSource(getStyle),
};
