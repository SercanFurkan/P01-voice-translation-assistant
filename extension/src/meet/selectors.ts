/**
 * Selector table for the Google Meet web client. Meet's DOM is not a public API: markup changes every few weeks and
 * class names are obfuscated. Rules for this table:
 *  - attributes and structure first, obfuscated class tokens last;
 *  - every entry says where it comes from and how sure we are (V = reported verified in a live call by that project,
 *    U = unverified/older). Nothing here was recorded by us from a live call: `tools/meet-probe.js` exists to do that;
 *  - several independent strategies per question, so one rotating token does not blind everything.
 *
 * Sources (research 2026-12, public projects; link them when updating this table):
 *  - tomelliot/all-ears `browser/lib/identity/meet.ts`, `meet-speaking-dom.ts` (V, 2026-07/08): tile root carries
 *    `data-participant-id` and `data-requested-participant-id` (value `spaces/<space>/devices/<n>`); several elements
 *    (video tile, People-list row) can carry the same id; name = text-only leaf `span.notranslate` (skip spans that
 *    wrap an icon `<i>`); `data-self-name` and tile `aria-label` were empty on that build; "(You)" marks the People row;
 *    self-only icons `frame_person` / `visual_effects`; speaking = bursts of class mutations (~100 ms) inside the tile.
 *  - Natively-AI-assistant `natively-browser/src/meet-dom.ts` (V, 2026-09-27): camera tile =
 *    `[data-participant-id][data-tile-media-id]` with equal ids, a screen share is a second tile with its own media id;
 *    voice indicator `[jsname="QgSmzd"]` switches classes several times a second while talking; self-only controls
 *    `[jsname="nsKqzb"]`, `[jsname="Ac69Jc"]`.
 *  - xav-ie/scribe `extension/src/speaker/meet.ts` (V, 2026-10): the meter is a leaf, text-less `<div>` whose `class`
 *    mutates ~7 times a second while talking; name wrapper `[data-tooltip-id][data-tooltip-anchor-boundary-type]
 *    span.notranslate`; Meet may pop the call into a Document Picture-in-Picture window (not handled here).
 *  - Vexa `core/meetings/modules/gmeet-capture/src/gmeet-speakers.ts` (production, older): tile `div[data-participant-id]`,
 *    name `span.notranslate` then `[data-self-name]`, self = `[data-self-name]`, known speaking classes
 *    `Oaajhc HX2H7 wEsLMd OgVli` (obfuscated, rotate), junk names `Google Participant (`, `spaces/`, `devices/`.
 *  - ukma-fin-ssdm-2026/Whadio issue 181 (U): a tile speaks when `[jsname="QgSmzd"]` lacks the class `gjg47c`.
 *  - lavox-app/lavox, envisioning/starlings-source (U): `data-is-speaking`, `data-speaking`, aria-label
 *    "<name> is speaking", `[data-participant-name]`, `[role="listitem"]` rows in the participants panel.
 */

/** A tile or People-list row. First attribute that holds a value is the participant id. */
export const PID_ATTRIBUTES = ['data-participant-id', 'data-requested-participant-id'] as const;
export const TILE_SELECTOR = PID_ATTRIBUTES.map((a) => `[${a}]`).join(',');

/** A camera tile has the same id here as in its participant id; a screen-share tile has its own media id. */
export const MEDIA_ID_ATTRIBUTE = 'data-tile-media-id';

/** People-list row (exists only while/after the panel is open; also how participants outside the grid show up). */
export const LIST_ROW_ROLE = 'listitem';

/** Ids that name a presentation, not a person (unverified shape; media-id mismatch is the primary signal). */
export const SHARE_PID_PATTERN = /(?:^|[/_-])(?:presentation|screenshare|screen[-_]?share|share)(?:[/_-]|$)/i;
/** Localised suffix Meet adds to the name of a presentation tile. */
export const SHARE_NAME_PATTERN = /\(\s*(?:presenting|presentation|sunum(?: yapıyor)?)\s*\)\s*$|'s (?:presentation|screen)$/i;

/** Name strategies, most reliable first. */
export const NAME_ATTRIBUTES = ['data-self-name', 'data-participant-name'] as const;
export const NAME_LEAF_SELECTOR = 'span.notranslate';
/** Obfuscated, last resort. */
export const NAME_CLASS_SELECTORS = ['.zWGUib'] as const;
/** Spans that draw icons (their text is a ligature name such as "devices"). */
export const ICON_CLASS_PATTERN = /material-(?:icons|symbols)|google-symbols|google-material-icons/i;
/** Never a person's name. */
export const JUNK_NAME_PATTERN = /^(?:Google Participant \(|spaces\/|devices\/)|\bspaces\/|\bdevices\/\d/;

/** Labels Meet shows for the local participant (own tile) in the UI languages we expect. Compared case-insensitively. */
export const SELF_LABELS = ['you', 'siz', 'sen', 'du', 'tú', 'tu', 'vous', 'voi', 'você', 'voce', 'ty', 'вы', 'ты'] as const;

/** Self-only controls (reframe, effects) rendered in the local tile only. */
export const SELF_CONTROL_SELECTOR = '[jsname="nsKqzb"], [jsname="Ac69Jc"]';
/** Material icon ligatures that exist only in the local tile (not UI copy, so language independent). */
export const SELF_ICON_LIGATURES = ['frame_person', 'visual_effects'] as const;

/* ---- speaking ---- */

/** Explicit attributes (some builds): any of these = a semantic, non-obfuscated signal. */
export const SPEAKING_TRUE_ATTRIBUTES = ['data-is-speaking', 'data-speaking'] as const;
export const AUDIO_LEVEL_ATTRIBUTE = 'data-audio-level';
/** aria-label that says somebody is speaking / not speaking (English and Turkish). */
export const ARIA_SPEAKING_POSITIVE = /\b(?:is speaking|konuşuyor)\b/i;
export const ARIA_SPEAKING_NEGATIVE = /\b(?:not speaking|isn't speaking|konuşmuyor)\b/i;

/** Voice indicator / audio meter hook (a jsname, generated but stable for months). */
export const METER_SELECTOR = '[jsname="QgSmzd"]';
/** Class token on the meter while it is silent (reported for one build; used only if seen in this build). */
export const METER_SILENT_CLASS = 'gjg47c';
/** Obfuscated speaking classes (older builds). Last resort. */
export const KNOWN_SPEAKING_CLASSES = ['Oaajhc', 'HX2H7', 'wEsLMd', 'OgVli'] as const;

/* ---- timing (ms) ---- */

/** Poll interval of the speaking state. */
export const POLL_MS = 200;
/** A speaker must be seen this long before a start edge is sent; a silence this long before a stop edge. */
export const START_DEBOUNCE_MS = 150;
export const STOP_DEBOUNCE_MS = 400;

/** Class-mutation burst rules (meter animates about every 100 ms while talking). */
export const METER_WINDOW_MS = 600;
export const METER_MIN_MUTATIONS = 2;
export const LEAF_WINDOW_MS = 600;
export const LEAF_MIN_MUTATIONS = 3;
export const TILE_WINDOW_MS = 500;
export const TILE_MIN_MUTATIONS = 4;
