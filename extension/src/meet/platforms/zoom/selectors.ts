/**
 * Selector table for the Zoom web client (app.zoom.us/wc/..., also <vanity>.zoom.us/wc/...). Same rules as `../meet/selectors.ts`: structure and BEM
 * class names that Zoom keeps (they are not hashed) before anything else; nothing here was recorded by us from a live
 * call (V = reported verified live by that project, U = unverified/older). `tools/meet-probe.js` measures the real page.
 *
 * Sources (research 2026-12, public projects):
 *  - saurabhav88/EnviousWispr `ZoomWebSpeakerReader.swift` (V, Chrome 2026-10-28): in Speaker view each participant has
 *    one thumbnail `.speaker-bar-container__video-frame`; the talker's frame also has
 *    `.speaker-bar-container__video-frame--active`; the large `.speaker-active-container__video-frame` repeats the
 *    talker; the name is the text under `.video-avatar__avatar-footer` (else `.video-avatar__avatar-name`); only
 *    thumbnails are people; nested frames must not leak names.
 *  - wanderingstan/vibeconf-app `packages/calls/providers/zoom-selectors.js` (V, 2026-10-16): participants pane
 *    `#participants-ul` / `.participants-li`, `.participants-item__display-name`, row aria-label "Name (Host, me), audio
 *    muted, ..." (self = `\((?:[^)]*,\s*)?me\)`), per-person speaking = `.participants-icon__voip-speaking-icon` inside the
 *    row (needs the pane open; rises ~2.5 s before the caption); share = `video-player[media-type="share"]`,
 *    `#sharee-container`; `video-player` carries `node-id` (the Zoom user id, U for camera tiles).
 *  - Vexa `core/meetings/modules/zoom-capture/src/zoom-speakers.ts` (production): active containers
 *    `.speaker-active-container__video-frame`, `.speaker-bar-container__video-frame--active`,
 *    `[class*="single-"][class*="-container__video-frame"]` (the large tile follows the dominant speaker and keeps showing
 *    the last one in silence: not a level, so fallback only), footer `.video-avatar__avatar-footer`.
 */

export const ZOOM_HOST = /^(?:[a-z0-9-]+\.)?zoom\.us$/;
export const ZOOM_CALL_PATH = /^\/wc\/[^/]+(?:\/|$)/;

/** Thumbnail / gallery frames: one per participant. Base class tokens (the `--active` token is separate). */
export const FRAME_CLASSES = ['speaker-bar-container__video-frame', 'gallery-video-container__video-frame'] as const;
export const FRAME_SELECTOR = FRAME_CLASSES.map((c) => `.${c}`).join(',');
/** Modifier on the frame of whoever talks (BEM modifier, stable across builds so far; gallery view is unverified). */
export const ACTIVE_FRAME_SELECTOR = '[class*="video-frame--active"]';

/** The large tile that repeats the dominant speaker (speaker view) and its Vexa-reported variants. */
export const MIRROR_SELECTOR = '.speaker-active-container__video-frame,[class*="single-"][class*="-container__video-frame"]';

export const NAME_FOOTER_SELECTOR = '.video-avatar__avatar-footer';
export const NAME_BADGE_SELECTOR = '.video-avatar__avatar-name';
/** Zoom's user id on a video element (U for camera tiles). */
export const NODE_ID_SELECTOR = 'video-player[node-id]';
/** Presentation / "you are viewing X's screen" surfaces (never a person). */
export const SHARE_SELECTOR = 'video-player[media-type="share"],#sharee-container';

export const ROW_SELECTOR = '#participants-ul .participants-li,.participants-li';
export const ROW_NAME_SELECTOR = '.participants-item__display-name';
export const ROW_SPEAKING_ICON_SELECTOR = '.participants-icon__voip-speaking-icon';
/** "Ada Example (Host, me), audio muted" : trailing role/me group. */
export const ROW_SELF_PATTERN = /\((?:[^)]*,\s*)?me\)/i;
export const ROW_ROLE_SUFFIX = /\s*\((?:(?:host|co-host)(?:,\s*me)?|me)\)\s*$/i;

/** A mirror that shows the same person this long without a change is not a live level any more. */
export const MIRROR_STUCK_MS = 30_000;
