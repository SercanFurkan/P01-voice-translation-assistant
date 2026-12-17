import { sanitizePid } from '../../contract';
import { cleanLabel, isPlausibleName, STATUS_LINE } from '../../names';
import { groupByName, resolveSelfPid, type NamedElement, type RosterScan } from '../../roster';
import {
  FRAME_CLASSES,
  FRAME_SELECTOR,
  MIRROR_SELECTOR,
  NAME_BADGE_SELECTOR,
  NAME_FOOTER_SELECTOR,
  NODE_ID_SELECTOR,
  ROW_NAME_SELECTOR,
  ROW_ROLE_SUFFIX,
  ROW_SELECTOR,
  ROW_SELF_PATTERN,
  SHARE_SELECTOR,
} from './selectors';

const SELF_ORDER = ['row', 'label'] as const;

function textOf(el: Element | null | undefined): string {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** A node's own subtree without descending into nested thumbnail frames (their names are not this person's). */
function ownNodes(frame: Element, selector: string): Element[] {
  return Array.from(frame.querySelectorAll(selector)).filter((n) => {
    const nearest = n.closest(FRAME_SELECTOR);
    return nearest === frame || nearest === null || !frame.contains(nearest);
  });
}

function frameName(frame: Element): string {
  for (const selector of [NAME_FOOTER_SELECTOR, NAME_BADGE_SELECTOR]) {
    for (const node of ownNodes(frame, selector)) {
      const span = node.querySelector('span');
      const text = textOf(span) || textOf(node);
      if (text) return text;
    }
  }
  return '';
}

function isFrame(el: Element): boolean {
  return FRAME_CLASSES.some((c) => el.classList.contains(c));
}

/** Zoom's own id for a person on a tile (`video-player node-id`), if the page has one. */
function nodeId(frame: Element): string | null {
  const id = sanitizePid(ownNodes(frame, NODE_ID_SELECTOR)[0]?.getAttribute('node-id'));
  return id ? `zoom:${id}` : null;
}

/**
 * Reads who is in the Zoom web call: thumbnail/gallery frames (people), the large speaker tile (only as a name source when
 * nothing else shows that name) and the participants pane rows if it is open. Pure DOM read.
 */
export function scanZoom(root: Document, previousSelfPid: string | null): RosterScan {
  const entries: NamedElement[] = [];

  for (const frame of Array.from(root.querySelectorAll(FRAME_SELECTOR))) {
    if (!isFrame(frame)) continue;
    const c = cleanLabel(frameName(frame));
    if (!c.name || !isPlausibleName(c.name) || STATUS_LINE.test(c.name)) continue;
    entries.push({
      name: c.name,
      el: frame,
      surface: 'tile',
      explicitId: nodeId(frame),
      nameIsBareLabel: c.bareLabel,
      selfSignals: c.bareLabel || c.selfSuffix ? ['label'] : [],
    });
  }

  for (const row of Array.from(root.querySelectorAll(ROW_SELECTOR))) {
    const aria = row.getAttribute('aria-label') ?? '';
    const shown = textOf(row.querySelector(ROW_NAME_SELECTOR));
    // aria-label: "Name (Host, me), audio muted, video off": the name is everything before the first ", " outside parens.
    const fromAria = aria.replace(/\([^)]*\)/g, (m) => m.replace(/,/g, '\u0000')).split(',')[0]?.replace(/\u0000/g, ',') ?? '';
    const raw = (shown || fromAria).replace(ROW_ROLE_SUFFIX, '');
    const c = cleanLabel(raw);
    if (!c.name || !isPlausibleName(c.name)) continue;
    const isSelf = ROW_SELF_PATTERN.test(aria) || ROW_SELF_PATTERN.test(shown) || c.selfSuffix;
    entries.push({ name: c.name, el: row, surface: 'row', nameIsBareLabel: c.bareLabel, selfSignals: isSelf ? ['row'] : [] });
  }

  // The large speaker tile: a name source when no thumbnail/row shows that name (e.g. a layout without thumbnails), and the
  // state of the "dominant speaker" fallback.
  const known = new Set(entries.map((e) => e.name.toLowerCase()));
  let mirrorName: string | null = null;
  for (const mirror of Array.from(root.querySelectorAll(MIRROR_SELECTOR))) {
    const c = cleanLabel(frameName(mirror));
    if (!c.name || !isPlausibleName(c.name) || STATUS_LINE.test(c.name)) continue;
    mirrorName ??= c.name;
    if (known.has(c.name.toLowerCase())) continue;
    known.add(c.name.toLowerCase());
    entries.push({ name: c.name, el: mirror, surface: 'row', nameIsBareLabel: c.bareLabel });
  }

  const people = groupByName('zoom', entries);
  return {
    people,
    selfPid: resolveSelfPid(people, SELF_ORDER, previousSelfPid),
    shareElements: Array.from(root.querySelectorAll(SHARE_SELECTOR)),
    mirrorName,
  };
}
