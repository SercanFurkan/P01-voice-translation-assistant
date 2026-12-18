/**
 * Selector table for Microsoft Teams on the web (teams.microsoft.com, teams.live.com, teams.cloud.microsoft; new Teams client "v2").
 * Same rules as `../meet/selectors.ts`: attributes (`data-tid`) before obfuscated Fluent class hashes, several
 * independent strategies, and nothing here was recorded by us from a live call (V = reported verified live by that
 * project, U = unverified/older). `tools/meet-probe.js` exists to measure the real page.
 *
 * Sources (research 2026-12, public projects):
 *  - wanderingstan/vibeconf-app `packages/calls/providers/teams-selectors.js`, `teams-provider.js` (V, 2026-10-15/16):
 *    tile `[data-tid^="video-item-container-"]` with the display name after the prefix; speaking ring =
 *    `[data-tid="voice-level-stream-outline"]` whose computed `::before` opacity is 1 while the person talks (presence of
 *    the element means nothing: it is on every remote tile); the own tile has no ring; share stream
 *    `[data-stream-type="ScreenSharing"]` whose data-tid is the presenter's name; ring updates about once a second.
 *  - IsmaelMartinez/teams-for-linux `app/browser/tools/callParticipants.js` (V): the same outline and `::before`
 *    opacity > 0.5; name tag `[data-tid="participant-info-nametag"]`; tiles carry NO stable participant id; fallback name =
 *    first comma part of the tile's aria-label ("Dana Smith, video is on, ..."); status lines "Leaving...".
 *  - Vexa `core/meetings/modules/teams-capture/src/msteams-speakers.ts` (production): stream wrapper
 *    `[data-stream-type][data-tid]` carries the display name in data-tid; `vdi-frame-occlusion` class on the outline is NOT
 *    a speech indicator ("zero transitions in a 13 minute meeting"); name guards (control labels, clocks, machine tokens,
 *    placeholders such as "Unknown user"); roster rows `[data-tid="roster-participant"]` (U).
 *  - aws-samples/amazon-transcribe-live-meeting-assistant `content_scripts/providers/teams.js` (U, 2025): own tile
 *    `div[data-tid="myself-video"]`, own name `span[data-tid="me-control-displayname"]`.
 */

/** Teams SPA: there is no call-only URL, so the tracker runs on any Teams page and finds nothing outside a call. */
export const TEAMS_HOSTS = /^(?:teams\.microsoft\.com|teams\.live\.com|teams\.cloud\.microsoft)$/;

export const TILE_PREFIX = 'video-item-container-';
export const TILE_SELECTOR = `[data-tid^="${TILE_PREFIX}"]`;
export const STREAM_SELECTOR = '[data-stream-type][data-tid]';
export const NAMETAG_SELECTOR = '[data-tid="participant-info-nametag"]';
export const OUTLINE_SELECTOR = '[data-tid="voice-level-stream-outline"]';
export const SHARE_STREAM_SELECTOR = '[data-stream-type="ScreenSharing"]';
export const ROSTER_ROW_SELECTOR = '[data-tid="roster-participant"]';

export const SELF_TILE_SELECTOR = '[data-tid="myself-video"]';
export const SELF_NAME_SELECTOR = '[data-tid="me-control-displayname"]';

/** The ring is drawn by this pseudo-element; its computed opacity is 1 while talking. */
export const RING_PSEUDO = '::before';
export const RING_MIN_OPACITY = 0.5;

export const ARIA_SPEAKING_POSITIVE = /\b(?:is speaking|speaking|talking|konuşuyor)\b/i;
export const ARIA_SPEAKING_NEGATIVE = /\b(?:not speaking|not talking|konuşmuyor|muted)\b/i;
