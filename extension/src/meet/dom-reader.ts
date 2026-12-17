import { MAX_PARTICIPANTS, sanitizeName, sanitizePid, type MeetParticipant } from './contract';
import {
  ICON_CLASS_PATTERN,
  JUNK_NAME_PATTERN,
  LIST_ROW_ROLE,
  MEDIA_ID_ATTRIBUTE,
  NAME_ATTRIBUTES,
  NAME_CLASS_SELECTORS,
  NAME_LEAF_SELECTOR,
  PID_ATTRIBUTES,
  SELF_CONTROL_SELECTOR,
  SELF_ICON_LIGATURES,
  SELF_LABELS,
  SHARE_NAME_PATTERN,
  SHARE_PID_PATTERN,
  TILE_SELECTOR,
} from './selectors';

/** Which independent signal marked a person as the local participant. */
export type SelfStrategy = 'control' | 'attr' | 'label';

/** One person as Meet renders them (a camera tile, the same person in a spotlight/filmstrip, a People-list row). */
export interface PersonGroup {
  pid: string;
  /** Cleaned display name; null if no strategy produced a usable one. */
  name: string | null;
  /** The name is just Meet's label for "me" ("You", "Siz"), not a real name. */
  nameIsBareLabel: boolean;
  /** Strategies that flagged this person as self (may be empty). */
  selfSignals: Set<SelfStrategy>;
  /** At least one camera tile (not only a People-list row). */
  hasTile: boolean;
  elements: Element[];
}

export interface RosterScan {
  people: PersonGroup[];
  /** Participant id of the local participant, or null if no signal pointed to exactly one person. */
  selfPid: string | null;
  /** Elements that are a screen-share/presentation tile (never a person). */
  shareElements: Element[];
}

const SELF_LABEL_SET = new Set<string>(SELF_LABELS);
const SELF_SUFFIX = new RegExp(`\\s*[(\\[]\\s*(?:${SELF_LABELS.join('|')})\\s*[)\\]]\\s*$`, 'iu');

/** Participant id of a tile element (first attribute with a usable value). */
export function pidOf(el: Element): string | null {
  for (const attr of PID_ATTRIBUTES) {
    const pid = sanitizePid(el.getAttribute(attr));
    if (pid) return pid;
  }
  return null;
}

function isListRow(el: Element): boolean {
  return el.getAttribute('role') === LIST_ROW_ROLE;
}

function isIconSpan(span: Element): boolean {
  if (span.querySelector('i')) return true;
  if (span.closest('i')) return true;
  return ICON_CLASS_PATTERN.test(span.getAttribute('class') ?? '');
}

interface NameRead {
  name: string | null;
  /** The whole text is Meet's label for "me". */
  bareLabel: boolean;
  /** The text had a trailing "(You)". */
  selfSuffix: boolean;
}

/** Cleans a raw label: sanitises, strips the "(You)" suffix, rejects junk. */
export function cleanName(raw: string | null | undefined): NameRead {
  let text = sanitizeName(raw);
  if (!text) return { name: null, bareLabel: false, selfSuffix: false };
  const selfSuffix = SELF_SUFFIX.test(text);
  if (selfSuffix) text = text.replace(SELF_SUFFIX, '').trim();
  if (!text) return { name: null, bareLabel: false, selfSuffix };
  if (JUNK_NAME_PATTERN.test(text)) return { name: null, bareLabel: false, selfSuffix: false };
  return { name: text, bareLabel: SELF_LABEL_SET.has(text.toLowerCase()), selfSuffix };
}

/** Name strategies in order: leaf span.notranslate, name attributes, obfuscated class, aria-label. */
export function readName(el: Element): NameRead {
  for (const span of Array.from(el.querySelectorAll(NAME_LEAF_SELECTOR))) {
    if (isIconSpan(span)) continue;
    const read = cleanName(span.textContent);
    if (read.name) return read;
  }
  for (const attr of NAME_ATTRIBUTES) {
    const holder = el.hasAttribute(attr) ? el : el.querySelector(`[${attr}]`);
    const read = cleanName(holder?.getAttribute(attr));
    if (read.name) return read;
  }
  for (const selector of NAME_CLASS_SELECTORS) {
    const holder = el.querySelector(selector);
    const read = cleanName(holder?.textContent);
    if (read.name) return read;
  }
  return cleanName(el.getAttribute('aria-label'));
}

function hasSelfControl(el: Element): boolean {
  if (el.querySelector(SELF_CONTROL_SELECTOR) || el.matches(SELF_CONTROL_SELECTOR)) return true;
  for (const icon of Array.from(el.querySelectorAll('i'))) {
    if ((SELF_ICON_LIGATURES as readonly string[]).includes((icon.textContent ?? '').trim())) return true;
  }
  return false;
}

function hasSelfAttribute(el: Element): boolean {
  const holder = el.hasAttribute('data-self-name') ? el : el.querySelector('[data-self-name]');
  return holder !== null;
}

/** Share tile test for one element given all elements with the same id. */
function isShareElement(el: Element, pid: string, siblings: Element[]): boolean {
  if (SHARE_PID_PATTERN.test(pid)) return true;
  const media = el.getAttribute(MEDIA_ID_ATTRIBUTE);
  if (media && media !== pid) {
    // Only a share if the same person also has a normal camera tile (equal ids); else we cannot tell.
    return siblings.some((o) => o !== el && o.getAttribute(MEDIA_ID_ATTRIBUTE) === pid);
  }
  return false;
}

/**
 * Reads who is in the call from the DOM: one group per participant id, screen-share tiles excluded, self resolved
 * with a fail-closed "exactly one candidate" rule per strategy. Pure function of the DOM; no side effects.
 */
export function scanRoster(root: ParentNode, previousSelfPid: string | null = null): RosterScan {
  const byPid = new Map<string, Element[]>();
  for (const el of Array.from(root.querySelectorAll(TILE_SELECTOR))) {
    const pid = pidOf(el);
    if (!pid) continue;
    const list = byPid.get(pid);
    if (list) list.push(el);
    else byPid.set(pid, [el]);
  }

  const shareElements: Element[] = [];
  const groups: PersonGroup[] = [];
  for (const [pid, all] of byPid) {
    const elements = all.filter((el) => {
      if (isShareElement(el, pid, all)) {
        shareElements.push(el);
        return false;
      }
      return true;
    });
    if (elements.length === 0) continue;
    // Camera tiles before list rows: the tile's name is the better source.
    const tiles = elements.filter((el) => el.hasAttribute(MEDIA_ID_ATTRIBUTE) || !isListRow(el));
    const rows = elements.filter((el) => !tiles.includes(el));
    // First usable name wins, but a real name beats Meet's bare "You" label (the People row says "Ada (You)").
    let name: string | null = null;
    let nameIsBareLabel = false;
    let nameHasSuffix = false;
    for (const el of [...tiles, ...rows]) {
      const read = readName(el);
      if (!read.name) continue;
      if (name === null || (nameIsBareLabel && !read.bareLabel)) {
        name = read.name;
        nameIsBareLabel = read.bareLabel;
        nameHasSuffix = read.selfSuffix;
      } else if (read.selfSuffix) {
        nameHasSuffix = true;
      }
      if (!nameIsBareLabel) break;
    }
    // A presentation tile with its own id is named like "Ada (Presenting)": not a person.
    if (name && SHARE_NAME_PATTERN.test(name)) {
      shareElements.push(...elements);
      continue;
    }
    const selfSignals = new Set<SelfStrategy>();
    for (const el of elements) {
      if (hasSelfControl(el)) selfSignals.add('control');
      if (hasSelfAttribute(el)) selfSignals.add('attr');
      if (nameIsBareLabel || nameHasSuffix) selfSignals.add('label');
      else if (cleanName(el.textContent).selfSuffix) selfSignals.add('label'); // "(You)" in a row but not in the name node
    }
    groups.push({ pid, name, nameIsBareLabel, selfSignals, hasTile: tiles.length > 0, elements });
  }

  // A row-only person with the same name as a tile person is that person under another id shape: drop the duplicate.
  const tileNames = new Map<string, number>();
  for (const g of groups) {
    if (g.hasTile && g.name) tileNames.set(g.name.toLowerCase(), (tileNames.get(g.name.toLowerCase()) ?? 0) + 1);
  }
  const people = groups.filter((g) => g.hasTile || !g.name || !tileNames.has(g.name.toLowerCase()));

  // Self: first strategy with exactly one candidate decides; sticky if nothing decides but the last one still exists.
  let selfPid: string | null = null;
  for (const strategy of ['control', 'attr', 'label'] as const) {
    const candidates = people.filter((g) => g.selfSignals.has(strategy));
    if (candidates.length === 1) {
      selfPid = candidates[0]!.pid;
      break;
    }
  }
  if (selfPid === null && previousSelfPid !== null && people.some((g) => g.pid === previousSelfPid)) selfPid = previousSelfPid;

  return { people, selfPid, shareElements };
}

/** The roster as sent to the server: named people only, self first, at most MAX_PARTICIPANTS, stable order. */
export function toParticipants(scan: RosterScan): MeetParticipant[] {
  const out: MeetParticipant[] = [];
  for (const g of scan.people) {
    const isSelf = g.pid === scan.selfPid;
    if (!g.name) continue;
    // "You" is only a name for the self tile; elsewhere it is an unresolved label, not a person.
    if (g.nameIsBareLabel && !isSelf) continue;
    out.push({ pid: g.pid, name: g.name, isSelf });
  }
  out.sort((a, b) => Number(b.isSelf) - Number(a.isSelf));
  return out.slice(0, MAX_PARTICIPANTS);
}
