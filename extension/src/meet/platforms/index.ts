import type { PlatformAdapter } from '../adapter';
import { meetAdapter } from './meet/adapter';
import { teamsAdapter } from './teams/adapter';
import { zoomAdapter } from './zoom/adapter';

/** Every platform the content script can read. Order does not matter: call URLs do not overlap. */
export const ALL_ADAPTERS: readonly PlatformAdapter[] = [meetAdapter, teamsAdapter, zoomAdapter];
