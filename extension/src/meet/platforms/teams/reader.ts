import { sanitizeName } from '../../contract';
import { cleanLabel, isPlausibleName, STATUS_LINE } from '../../names';
import { groupByName, resolveSelfPid, type NamedElement, type RosterScan } from '../../roster';
import {
  NAMETAG_SELECTOR,
  OUTLINE_SELECTOR,
  ROSTER_ROW_SELECTOR,
  SELF_NAME_SELECTOR,
  SELF_TILE_SELECTOR,
  SHARE_STREAM_SELECTOR,
  STREAM_SELECTOR,
  TILE_PREFIX,
  TILE_SELECTOR,
} from './selectors';

const SELF_ORDER = ['marker', 'displayname', 'label'] as const;

function lines(el: Element | null): string[] {
  const text = (el as HTMLElement | null)?.innerText ?? el?.textContent ?? '';
  return text.split('\n').map((l) => l.trim()).filter(Boolean);
}

/** A tile with its raw name candidates in order of trust. */
function nameCandidates(tile: Element): string[] {
  const out: string[] = [];
  const dataTid = tile.getAttribute('data-tid') ?? '';
  if (dataTid.startsWith(TILE_PREFIX)) out.push(dataTid.slice(TILE_PREFIX.length));
  const stream = tile.matches(STREAM_SELECTOR) ? tile : tile.querySelector(STREAM_SELECTOR);
  if (stream && !stream.matches(SHARE_STREAM_SELECTOR)) out.push(stream.getAttribute('data-tid') ?? '');
  const tag = lines(tile.querySelector(NAMETAG_SELECTOR))[0];
  if (tag) out.push(tag);
  const label = (tile.closest('[aria-label]') ?? tile).getAttribute('aria-label');
  if (label) out.push(label.split(',')[0] ?? '');
  return out;
}

function readTileName(tile: Element): { name: string | null; bareLabel: boolean; selfSuffix: boolean } {
  for (const raw of nameCandidates(tile)) {
    const c = cleanLabel(raw);
    if (!c.name || !isPlausibleName(c.name)) continue;
    // A tile in transition shows "Leaving..." instead of the name.
    if (STATUS_LINE.test(c.name)) continue;
    return c;
  }
  return { name: null, bareLabel: false, selfSuffix: false };
}

/** Tiles: containers named by data-tid, plus the parent of any speaking outline that has no such container. */
function findTiles(root: Document): Element[] {
  const tiles = Array.from(root.querySelectorAll(TILE_SELECTOR));
  const set = new Set(tiles);
  for (const outline of Array.from(root.querySelectorAll(OUTLINE_SELECTOR))) {
    if (tiles.some((t) => t.contains(outline))) continue;
    const parent = outline.parentElement;
    if (parent && !set.has(parent)) {
      set.add(parent);
      tiles.push(parent);
    }
  }
  return tiles;
}

/** Reads who is in the Teams call: stage tiles (and roster rows if the people pane is open). Pure DOM read. */
export function scanTeams(root: Document, previousSelfPid: string | null): RosterScan {
  const selfName = sanitizeName(root.querySelector(SELF_NAME_SELECTOR)?.textContent);
  const selfNameLower = selfName.toLowerCase();
  const entries: NamedElement[] = [];

  for (const tile of findTiles(root)) {
    const read = readTileName(tile);
    if (!read.name) continue;
    const signals: string[] = [];
    if (tile.matches(SELF_TILE_SELECTOR) || tile.querySelector(SELF_TILE_SELECTOR) || tile.closest(SELF_TILE_SELECTOR)) signals.push('marker');
    if (selfNameLower && read.name.toLowerCase() === selfNameLower) signals.push('displayname');
    if (read.bareLabel || read.selfSuffix) signals.push('label');
    entries.push({ name: read.name, el: tile, surface: 'tile', nameIsBareLabel: read.bareLabel, selfSignals: signals });
  }
  for (const row of Array.from(root.querySelectorAll(ROSTER_ROW_SELECTOR))) {
    const raw = (row.getAttribute('aria-label') ?? lines(row)[0] ?? '').split(',')[0] ?? '';
    const c = cleanLabel(raw);
    if (!c.name || !isPlausibleName(c.name) || STATUS_LINE.test(c.name)) continue;
    const signals: string[] = [];
    if (selfNameLower && c.name.toLowerCase() === selfNameLower) signals.push('displayname');
    if (c.bareLabel || c.selfSuffix) signals.push('label');
    entries.push({ name: c.name, el: row, surface: 'row', nameIsBareLabel: c.bareLabel, selfSignals: signals });
  }

  const people = groupByName('teams', entries);
  return {
    people,
    selfPid: resolveSelfPid(people, SELF_ORDER, previousSelfPid),
    shareElements: Array.from(root.querySelectorAll(SHARE_STREAM_SELECTOR)),
  };
}
