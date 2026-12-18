import { MAX_PARTICIPANTS, type MeetParticipant } from './contract';

/** First/last time of a signal that is active now (wall clock ms). */
export interface Activity {
  since: number;
  last: number;
}

/** One person as the page renders them (a camera tile, the same person twice, a roster row). */
export interface PersonGroup {
  pid: string;
  /** Cleaned display name; null if no strategy produced a usable one. */
  name: string | null;
  /** The name is just the platform's label for "me" ("You", "Siz"), not a real name. */
  nameIsBareLabel: boolean;
  /** Platform-specific strategy ids that flagged this person as self (may be empty). */
  selfSignals: Set<string>;
  /** At least one video tile (not only a roster row). */
  hasTile: boolean;
  elements: Element[];
}

export interface RosterScan {
  people: PersonGroup[];
  /** Participant id of the local participant, or null if no signal pointed to exactly one person. */
  selfPid: string | null;
  /** Elements that are a screen-share/presentation tile (never a person). */
  shareElements: Element[];
  /** Zoom only: the name shown on the large tile that follows the dominant speaker (it keeps showing the last one). */
  mirrorName?: string | null;
}

export type StrategyId = string;

/** What the strategies agree on right now: who looks like speaking, with first/last activity time. */
export interface RawSpeaking {
  speaking: Map<string, Activity>;
  /** Strategy ids that produced at least one speaking person this tick. */
  via: StrategyId[];
  /** A strategy lit up too many tiles at once (layout change, not speech): the tick must not change state. */
  ambiguous: boolean;
}

/**
 * Self: the first strategy (in the given order) that points to exactly ONE person decides. Two candidates means the
 * signal is not about "me" alone, so it is skipped (fail-closed). If nothing decides, the previous self is kept while that
 * person is still in the call (the marker can render late and disappear briefly).
 */
export function resolveSelfPid(people: readonly PersonGroup[], order: readonly string[], previousSelfPid: string | null): string | null {
  for (const strategy of order) {
    const candidates = people.filter((g) => g.selfSignals.has(strategy));
    if (candidates.length === 1) return candidates[0]!.pid;
  }
  if (previousSelfPid !== null && people.some((g) => g.pid === previousSelfPid)) return previousSelfPid;
  return null;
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

let pidSalt: string | null = null;

/**
 * Random per-page-load salt for name-derived ids. Without it the id would be an unsalted 32-bit hash of the lowercase name
 * (reversible with a name list). It lives only in memory of this content script: stable while the tab stays on the call,
 * new after a reload (the server sees that as a roster replace).
 */
export function currentPidSalt(): string {
  if (pidSalt === null) {
    const bytes = new Uint8Array(12);
    globalThis.crypto.getRandomValues(bytes);
    pidSalt = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return pidSalt;
}

/** Tests only: pin or reset the salt. */
export function setPidSalt(salt: string | null): void {
  pidSalt = salt;
}

/** 32-bit FNV-1a, hex. Not a security hash: it only makes an opaque, stable id out of a (salted) display name. */
function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/**
 * Opaque id for platforms whose DOM has no participant id (Teams, Zoom web): a hash of the display name, plus the
 * occurrence number when two people share a name. It is stable while the person stays in the call under that name,
 * is salted per page load, and is never the name itself. A rename or a second same-named person looks like a leave and a join.
 */
export function namePid(prefix: string, name: string, occurrence: number): string {
  return `${prefix}:${fnv1a(`${currentPidSalt()}\u0000${name.toLowerCase()}`)}${occurrence > 0 ? `-${occurrence + 1}` : ''}`;
}

/** One element that names a person (a tile or a roster row). */
export interface NamedElement {
  name: string;
  el: Element;
  surface: 'tile' | 'row';
  /** The platform's own id for the person, when the DOM has one (never a name). */
  explicitId?: string | null;
  nameIsBareLabel?: boolean;
  selfSignals?: readonly string[];
}

/**
 * Groups name-bearing elements into people. Same name on a tile and a row = one person; two tiles with the same name =
 * two people (in DOM order), and the k-th row of a name belongs to the k-th tile of that name.
 */
export function groupByName(prefix: string, entries: readonly NamedElement[]): PersonGroup[] {
  const tiles = new Map<string, NamedElement[]>();
  const rows = new Map<string, NamedElement[]>();
  for (const e of entries) {
    const key = e.name.toLowerCase();
    const map = e.surface === 'tile' ? tiles : rows;
    const list = map.get(key);
    if (list) list.push(e);
    else map.set(key, [e]);
  }
  const people: PersonGroup[] = [];
  const keys = [...new Set([...tiles.keys(), ...rows.keys()])];
  for (const key of keys) {
    const t = tiles.get(key) ?? [];
    const r = rows.get(key) ?? [];
    const count = Math.max(t.length, r.length);
    for (let k = 0; k < count; k++) {
      const members = [t[k], r[k]].filter((m): m is NamedElement => m !== undefined);
      const first = members[0]!;
      const explicit = members.map((m) => m.explicitId).find((id): id is string => !!id);
      const selfSignals = new Set<string>();
      for (const m of members) for (const s of m.selfSignals ?? []) selfSignals.add(s);
      people.push({
        pid: explicit ?? namePid(prefix, first.name, k),
        name: first.name,
        nameIsBareLabel: members.every((m) => m.nameIsBareLabel === true),
        selfSignals,
        hasTile: t[k] !== undefined,
        elements: members.map((m) => m.el),
      });
    }
  }
  return people;
}
