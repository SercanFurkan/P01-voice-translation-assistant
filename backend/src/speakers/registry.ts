import { MAX_SPEAKER_NAME_LENGTH, type Speaker, type SpeakerId, type SpeakerOrigin } from '@p01/shared';
import type { Logger } from '../log';
import { normalizeSpeakerName } from './names';

/** Speakers per session (ARCHITECTURE §17.5); further new labels get no speakerId. */
export const MAX_SPEAKERS_PER_SESSION = 200;
/**
 * A new provider label must have accumulated this much FINAL audio in its stream (sum of the finals that carry it)
 * before it becomes a speaker. Stops stray labels on one-word finals ("Evet.") from creating phantom speakers.
 */
export const MIN_SPEAKER_AUDIO_MS = 1500;
/** Labels waiting for their audio are kept in memory only; this bounds them. */
const MAX_PENDING_LABELS = 1000;
/** Most ids one merge request may list in `from`. */
export const MAX_MERGE_FROM = 50;
/** A raw STT label longer than this is not a label (the speech package already ignores > 16). */
const MAX_RAW_LABEL_LENGTH = 64;

export const SPEAKER_ID_RE = /^spk-[1-9]\d{0,5}$/;

/**
 * Where a speaker's automatic identity came from; a reset to the automatic name returns to it. `platform` = a meeting
 * participant (ARCHITECTURE §16.5): such a speaker belongs to one participant id and is never re-attributed or merged
 * away by the post-meeting speaker pass.
 */
export type BaseOrigin = 'diarization' | 'channel' | 'platform';

/** A speaker as stored in speakers.json. */
export interface StoredSpeaker extends Speaker {
  baseOrigin: BaseOrigin;
}

/** Format of `speakers.json` (ARCHITECTURE §17.5). */
export interface SpeakersFile {
  version: 1;
  revision: number;
  speakers: StoredSpeaker[];
  /** "s<streamIndex>:<rawLabel>" -> speaker id. */
  bindings: Record<string, SpeakerId>;
}

export type RenameResult =
  | { ok: true; changed: boolean; speaker: Speaker }
  | { ok: false; code: 'not_found' | 'merged' | 'invalid_name'; reason: string };

export type MergeResult =
  | { ok: true; changed: boolean; root: Speaker }
  | {
      ok: false;
      /**
       * empty / too_many / malformed / self / cycle -> HTTP 400, not_found -> 404, already_merged -> 409
       * (a `from` speaker is already merged into a different root: merges are permanent).
       */
      code: 'empty' | 'too_many' | 'malformed' | 'self' | 'cycle' | 'not_found' | 'already_merged';
      reason: string;
    };

export interface BindResult {
  id: SpeakerId;
  /** True when this call allocated the speaker (the caller must persist and announce it). */
  created: boolean;
}

export interface RegistryOptions {
  maxSpeakers?: number;
  log?: Logger;
}

/** Automatic naming never overwrites something stronger: manual > platform > channel > diarization. */
const RANK: Record<SpeakerOrigin, number> = { diarization: 0, channel: 1, platform: 2, manual: 3 };

const BASE_ORIGINS: readonly string[] = ['diarization', 'channel', 'platform'];
const ORIGINS: readonly string[] = ['diarization', 'channel', 'platform', 'manual'];
const BINDING_KEY_RE = /^s\d+:.+$/;

function bindingKey(streamIndex: number, raw: string): string {
  return `s${streamIndex}:${raw}`;
}

function usableRaw(raw: unknown): raw is string {
  return typeof raw === 'string' && raw.length > 0 && raw.length <= MAX_RAW_LABEL_LENGTH;
}

function publicSpeaker(s: StoredSpeaker): Speaker {
  const out: Speaker = {
    id: s.id,
    ordinal: s.ordinal,
    label: s.label,
    displayName: s.displayName,
    origin: s.origin,
    mergedInto: s.mergedInto,
  };
  if (s.isLocalUser === true) out.isLocalUser = true;
  if (s.nameSource === 'self-intro') out.nameSource = 'self-intro';
  return out;
}

function ordinalOf(id: SpeakerId): number {
  return Number(id.slice('spk-'.length));
}

/**
 * The speakers of one session (pure, no I/O). Keeps STT labels apart per stream (Soniox restarts its numbering
 * on every new stream), allocates speakers, applies renames and merges, and reads/writes the speakers.json shape.
 * Every effective change bumps `revision`; a no-op never does.
 */
export class SpeakerRegistry {
  private readonly speakers = new Map<SpeakerId, StoredSpeaker>();
  private readonly bindings = new Map<string, SpeakerId>();
  private _revision = 0;
  private nextOrdinal = 1;
  private capWarned = false;
  /** Meeting participant id -> speaker (§16.5). Memory only: sessions never resume across a restart. */
  private readonly platformBindings = new Map<string, SpeakerId>();
  /** Platform speaker -> key of the page name it was last seen with (memory only, §16.5). */
  private readonly platformPageKeys = new Map<SpeakerId, string>();
  /** Final audio (ms) of labels that are not speakers yet, by binding key. Not persisted. */
  private readonly pendingAudio = new Map<string, number>();
  private readonly maxSpeakers: number;
  private readonly log: Logger | undefined;

  constructor(options: RegistryOptions = {}) {
    this.maxSpeakers = options.maxSpeakers ?? MAX_SPEAKERS_PER_SESSION;
    this.log = options.log;
  }

  get revision(): number {
    return this._revision;
  }

  get size(): number {
    return this.speakers.size;
  }

  /** All speakers (merged ones included), ordinal order, as copies. */
  list(): Speaker[] {
    return [...this.speakers.values()].sort((a, b) => a.ordinal - b.ordinal).map(publicSpeaker);
  }

  get(id: SpeakerId): Speaker | undefined {
    const s = this.speakers.get(id);
    return s ? publicSpeaker(s) : undefined;
  }

  /** The id of the root speaker `id` resolves to; undefined for an unknown id. */
  root(id: SpeakerId): SpeakerId | undefined {
    return this.rootOf(id)?.id;
  }

  /* ---- STT label binding ---- */

  /**
   * The speaker for a raw STT label of a stream. A label that is already bound returns its speaker. A new label is
   * allocated only once the finals that carried it add up to MIN_SPEAKER_AUDIO_MS (`audioMs` = this final's
   * duration, counted including this call); until then the result is null and the segment has no speakerId (earlier
   * segments are never rewritten). Without `audioMs` the label is allocated at once. Null is also returned for an
   * unusable label or when the cap is reached (one warn log).
   */
  bindFinal(streamIndex: number, raw: string, audioMs?: number): BindResult | null {
    if (!usableRaw(raw)) return null;
    const key = bindingKey(streamIndex, raw);
    const existing = this.bindings.get(key);
    if (existing) return { id: existing, created: false };
    if (audioMs !== undefined) {
      const total = (this.pendingAudio.get(key) ?? 0) + Math.max(0, audioMs);
      if (total < MIN_SPEAKER_AUDIO_MS) {
        if (this.pendingAudio.has(key) || this.pendingAudio.size < MAX_PENDING_LABELS) this.pendingAudio.set(key, total);
        return null;
      }
    }
    const created = this.allocate('diarization', (n) => `Speaker ${n}`);
    if (!created) return null;
    this.pendingAudio.delete(key);
    this.bindings.set(key, created.id);
    return { id: created.id, created: true };
  }

  /** The speaker already bound to a raw label of a stream; never allocates (partials). */
  lookup(streamIndex: number, raw: string): SpeakerId | null {
    if (!usableRaw(raw)) return null;
    return this.bindings.get(bindingKey(streamIndex, raw)) ?? null;
  }

  /**
   * A new diarization speaker without a provider binding (post-meeting speaker pass, ARCHITECTURE §17.13). Same
   * cap, ordinals and labels as {@link bindFinal}. Null at the cap.
   */
  allocateSpeaker(): Speaker | null {
    const created = this.allocate('diarization', (n) => `Speaker ${n}`);
    return created ? publicSpeaker(created) : null;
  }

  /**
   * Drop every name that came from a self-introduction (they are re-detected after a re-attribution). Manual,
   * platform and channel names are kept. Returns whether anything changed.
   */
  clearSelfIntroNames(): boolean {
    let changed = false;
    for (const s of this.speakers.values()) {
      if (s.nameSource !== 'self-intro') continue;
      delete s.nameSource;
      if (s.origin === 'diarization') s.displayName = null;
      changed = true;
    }
    if (changed) this._revision++;
    return changed;
  }

  /**
   * The speaker of a meeting participant (§16.5), created on first use with the participant's name (origin
   * `platform`). An existing one is only looked up; names follow through {@link autoName}. Null at the cap.
   */
  platformSpeaker(pid: string, name: string | null, reuse?: { pageKey: string; unique: boolean }): BindResult | null {
    const existing = this.platformBindings.get(pid);
    if (existing && this.speakers.has(existing)) {
      if (reuse) this.setPlatformPageKey(existing, reuse.pageKey);
      return { id: existing, created: false };
    }
    // Teams / Zoom ids can change for the same person (view switch, hashed names): a new id whose page name no other
    // current participant shows joins the platform speaker most recently seen with that name (or the speaker it was
    // merged into: the user said they are one person).
    if (reuse?.unique === true) {
      const keys = [...this.platformPageKeys];
      for (let i = keys.length - 1; i >= 0; i--) {
        const [id, key] = keys[i]!;
        if (key !== reuse.pageKey) continue;
        const root = this.rootOf(id);
        if (!root) continue;
        this.platformBindings.set(pid, root.id);
        this.setPlatformPageKey(root.id, reuse.pageKey);
        return { id: root.id, created: false };
      }
    }
    const created = this.allocate('platform', (n) => `Speaker ${n}`);
    if (!created) return null;
    const check = name === null ? null : normalizeSpeakerName(name);
    if (check?.ok) created.displayName = check.name;
    created.origin = 'platform';
    this.platformBindings.set(pid, created.id);
    if (reuse) this.setPlatformPageKey(created.id, reuse.pageKey);
    return { id: created.id, created: true };
  }

  /** The speaker already bound to a participant id, or null. */
  platformSpeakerOf(pid: string): SpeakerId | null {
    return this.platformBindings.get(pid) ?? null;
  }

  /** Remember the page name a participant's speaker is shown with now (roster updates); the latest one is seen last. */
  setPlatformPageKey(id: SpeakerId, pageKey: string): void {
    if (!this.speakers.has(id)) return;
    // Re-insert: Map order = order of last sighting, so reuse can prefer the most recently seen speaker.
    this.platformPageKeys.delete(id);
    this.platformPageKeys.set(id, pageKey);
  }

  /** Participant id -> speaker id of every bound participant. */
  platformBound(): Array<[pid: string, id: SpeakerId]> {
    return [...this.platformBindings];
  }

  /** Ids of the speakers that stand for a meeting participant (base origin `platform`). */
  platformSpeakerIds(): Set<SpeakerId> {
    return new Set([...this.speakers.values()].filter((s) => s.baseOrigin === 'platform').map((s) => s.id));
  }

  /** The synthetic "Me" / "Others" speaker if it exists already; never allocates. */
  channelSpeakerOf(which: 'me' | 'others'): SpeakerId | null {
    const label = which === 'me' ? 'Me' : 'Others';
    for (const s of this.speakers.values()) if (s.baseOrigin === 'channel' && s.label === label) return s.id;
    return null;
  }

  /** The synthetic "Me" / "Others" speaker (channel mode, ARCHITECTURE §17.7), created on first use. */
  channelSpeaker(which: 'me' | 'others'): BindResult | null {
    const label = which === 'me' ? 'Me' : 'Others';
    for (const s of this.speakers.values()) {
      if (s.baseOrigin === 'channel' && s.label === label) return { id: s.id, created: false };
    }
    const created = this.allocate('channel', () => label);
    if (!created) return null;
    if (which === 'me') created.isLocalUser = true;
    return { id: created.id, created: true };
  }

  /* ---- user and automatic changes ---- */

  /**
   * Set (string) or reset (null) the display name. A string makes the origin `manual`; null returns to the base
   * origin so automatic naming may apply again. A merged speaker cannot be renamed (rename its target).
   */
  rename(id: SpeakerId, name: string | null): RenameResult {
    const s = this.speakers.get(id);
    if (!s) return { ok: false, code: 'not_found', reason: 'Unknown speaker.' };
    if (s.mergedInto !== null) return { ok: false, code: 'merged', reason: 'The speaker was merged; rename the speaker it was merged into.' };
    let displayName: string | null;
    let origin: SpeakerOrigin;
    if (name === null) {
      displayName = null;
      origin = s.baseOrigin;
    } else {
      const check = normalizeSpeakerName(name);
      if (!check.ok) return { ok: false, code: 'invalid_name', reason: check.reason };
      displayName = check.name;
      origin = 'manual';
    }
    if (s.displayName === displayName && s.origin === origin) return { ok: true, changed: false, speaker: publicSpeaker(s) };
    s.displayName = displayName;
    s.origin = origin;
    delete s.nameSource;
    this._revision++;
    return { ok: true, changed: true, speaker: publicSpeaker(s) };
  }

  /**
   * Automatic name (platform / channel hints). Never overwrites a stronger origin (manual is never touched), never
   * applies to a merged or unknown speaker or to an invalid name. Returns whether anything changed.
   */
  autoName(id: SpeakerId, name: string, origin: 'platform' | 'channel'): boolean {
    const s = this.speakers.get(id);
    if (!s || s.mergedInto !== null) return false;
    if (RANK[origin] < RANK[s.origin]) return false;
    const check = normalizeSpeakerName(name);
    if (!check.ok) return false;
    if (s.displayName === check.name && s.origin === origin) return false;
    s.displayName = check.name;
    s.origin = origin;
    delete s.nameSource;
    this._revision++;
    return true;
  }

  /**
   * Name from the speaker's own introduction (ARCHITECTURE §17.12). Resolves merges. Only a speaker without a name
   * (origin not manual/platform/channel) takes it; origin stays unchanged so a later manual rename wins. A second,
   * different introduction on an automatically named speaker gives "A / B" (max two names). Returns whether anything changed.
   */
  selfIntroName(id: SpeakerId, name: string): boolean {
    const s = this.rootOf(id);
    if (!s || s.origin === 'manual' || s.origin === 'channel' || s.baseOrigin === 'channel') return false;
    const check = normalizeSpeakerName(name);
    if (!check.ok) return false;
    let next: string;
    if (s.displayName === null) {
      if (s.origin !== 'diarization') return false;
      next = check.name;
    } else if (s.nameSource === 'self-intro') {
      const parts = s.displayName.split(' / ');
      if (parts.length >= 2 || parts.some((p) => p.toLowerCase() === check.name.toLowerCase())) return false;
      next = `${s.displayName} / ${check.name}`;
      if ([...next].length > MAX_SPEAKER_NAME_LENGTH) return false;
    } else {
      return false;
    }
    s.displayName = next;
    s.nameSource = 'self-intro';
    this._revision++;
    return true;
  }

  /** Mark the root of `id` as the local user (the person at this device) and clear the mark elsewhere. */
  markLocalUser(id: SpeakerId): boolean {
    const target = this.rootOf(id);
    if (!target) return false;
    let changed = false;
    for (const s of this.speakers.values()) {
      const want = s.id === target.id;
      if ((s.isLocalUser === true) !== want) {
        if (want) s.isLocalUser = true;
        else delete s.isLocalUser;
        changed = true;
      }
    }
    if (changed) this._revision++;
    return changed;
  }

  /**
   * Merge `from` into the root of `into`, permanently (ARCHITECTURE §17.5). Validates everything first, then
   * applies atomically: nothing changes on an error. Chains stay flat. Idempotent for speakers that already have
   * the target root.
   */
  merge(from: readonly SpeakerId[], into: SpeakerId): MergeResult {
    const fail = (code: Extract<MergeResult, { ok: false }>['code'], reason: string): MergeResult => ({ ok: false, code, reason });
    if (from.length === 0) return fail('empty', '"from" must list at least one speaker.');
    if (from.length > MAX_MERGE_FROM) return fail('too_many', `"from" may list at most ${MAX_MERGE_FROM} speakers.`);
    if (![...from, into].every((id) => typeof id === 'string' && SPEAKER_ID_RE.test(id))) {
      return fail('malformed', 'Malformed speaker id.');
    }
    const sources = [...new Set(from)];
    if (sources.includes(into)) return fail('self', 'A speaker cannot be merged into itself.');
    const target = this.speakers.get(into);
    if (!target || sources.some((id) => !this.speakers.has(id))) return fail('not_found', 'Unknown speaker.');
    const root = this.rootOf(into)!;
    if (sources.includes(root.id)) return fail('cycle', 'The target speaker was already merged into one of the sources.');
    if (sources.some((id) => this.rootOf(id)!.id !== root.id && this.speakers.get(id)!.mergedInto !== null)) {
      return fail('already_merged', 'A source speaker was already merged into a different speaker; merges are permanent.');
    }

    const moving = sources.map((id) => this.speakers.get(id)!).filter((s) => this.rootOf(s.id)!.id !== root.id);
    if (moving.length === 0) return { ok: true, changed: false, root: publicSpeaker(root) };

    for (const s of moving) {
      // Everything that pointed at s now points at the root, so chains stay flat (A->B then B->C gives A->C).
      for (const other of this.speakers.values()) if (other.mergedInto === s.id) other.mergedInto = root.id;
      s.mergedInto = root.id;
    }
    // A manual name of a merged source beats a root that only has a self-introduction name.
    const manualDonor = moving.find((s) => s.origin === 'manual' && s.displayName !== null);
    if (manualDonor && root.nameSource === 'self-intro') {
      root.displayName = manualDonor.displayName;
      root.origin = 'manual';
      delete root.nameSource;
    } else if (root.displayName === null) {
      const donor = moving.find((s) => s.displayName !== null);
      if (donor) {
        root.displayName = donor.displayName;
        root.origin = donor.origin;
        if (donor.nameSource) root.nameSource = donor.nameSource;
      }
    }
    if (moving.some((s) => s.isLocalUser === true)) root.isLocalUser = true;
    // The flag lives on the root only.
    for (const s of moving) delete s.isLocalUser;
    this._revision++;
    return { ok: true, changed: true, root: publicSpeaker(root) };
  }

  /* ---- persistence ---- */

  toFile(): SpeakersFile {
    return {
      version: 1,
      revision: this._revision,
      speakers: [...this.speakers.values()].sort((a, b) => a.ordinal - b.ordinal).map((s) => ({ ...publicSpeaker(s), baseOrigin: s.baseOrigin })),
      bindings: Object.fromEntries(this.bindings),
    };
  }

  /**
   * Rebuild a registry from a (possibly damaged) speakers.json. `referencedIds` are the speaker ids found in
   * segments: an id missing from the file (crash between two writes) is synthesized as a `diarization` speaker.
   * Chains and cycles are flattened / broken, bad entries are dropped. Any repair bumps the revision and logs a
   * warning (ids and counts only).
   */
  static fromFile(file: unknown, referencedIds: Iterable<SpeakerId> = [], options: RegistryOptions = {}): SpeakerRegistry {
    const reg = new SpeakerRegistry(options);
    let repairs = 0;
    const raw = typeof file === 'object' && file !== null ? (file as Partial<Record<keyof SpeakersFile, unknown>>) : {};
    if (file !== undefined && file !== null && (typeof file !== 'object' || raw.version !== 1)) repairs++;

    const rawSpeakers = Array.isArray(raw.speakers) ? raw.speakers : [];
    for (const entry of rawSpeakers) {
      const s = parseStored(entry);
      if (!s || reg.speakers.has(s.id)) {
        repairs++;
        continue;
      }
      reg.speakers.set(s.id, s);
    }
    for (const id of referencedIds) {
      if (typeof id !== 'string' || !SPEAKER_ID_RE.test(id) || reg.speakers.has(id)) continue;
      const n = ordinalOf(id);
      reg.speakers.set(id, { id, ordinal: n, label: `Speaker ${n}`, displayName: null, origin: 'diarization', mergedInto: null, baseOrigin: 'diarization' });
      repairs++;
    }

    repairs += reg.repairChains();

    if (typeof raw.bindings === 'object' && raw.bindings !== null && !Array.isArray(raw.bindings)) {
      for (const [key, id] of Object.entries(raw.bindings as Record<string, unknown>)) {
        if (BINDING_KEY_RE.test(key) && typeof id === 'string' && reg.speakers.has(id)) reg.bindings.set(key, id);
        else repairs++;
      }
    }
    let maxOrdinal = 0;
    for (const s of reg.speakers.values()) maxOrdinal = Math.max(maxOrdinal, s.ordinal);
    reg.nextOrdinal = maxOrdinal + 1;
    const stored = raw.revision;
    reg._revision = typeof stored === 'number' && Number.isInteger(stored) && stored >= 0 ? stored : 0;
    if (repairs > 0) {
      reg._revision++;
      options.log?.warn('speakers file repaired on load', { repairs, speakers: reg.speakers.size });
    }
    return reg;
  }

  /* ---- internals ---- */

  private rootOf(id: SpeakerId): StoredSpeaker | undefined {
    let cur = this.speakers.get(id);
    for (let hops = 0; cur && cur.mergedInto !== null && hops < MAX_SPEAKERS_PER_SESSION + 1; hops++) {
      const next = this.speakers.get(cur.mergedInto);
      if (!next) return cur;
      cur = next;
    }
    return cur;
  }

  private allocate(origin: BaseOrigin, label: (ordinal: number) => string): StoredSpeaker | null {
    if (this.speakers.size >= this.maxSpeakers) {
      if (!this.capWarned) {
        this.capWarned = true;
        this.log?.warn('speaker limit reached, new labels get no speakerId', { limit: this.maxSpeakers });
      }
      return null;
    }
    const n = this.nextOrdinal++;
    const speaker: StoredSpeaker = { id: `spk-${n}`, ordinal: n, label: label(n), displayName: null, origin, mergedInto: null, baseOrigin: origin };
    this.speakers.set(speaker.id, speaker);
    this._revision++;
    return speaker;
  }

  /** Make every mergedInto point at a root: drop dangling/self pointers, break cycles, flatten chains. Returns repairs. */
  private repairChains(): number {
    let repairs = 0;
    for (const s of this.speakers.values()) {
      if (s.mergedInto === null) continue;
      if (s.mergedInto === s.id || !this.speakers.has(s.mergedInto)) {
        s.mergedInto = null;
        repairs++;
        continue;
      }
      const seen = new Set<SpeakerId>([s.id]);
      let cur = this.speakers.get(s.mergedInto)!;
      let cyclic = false;
      while (cur.mergedInto !== null) {
        if (seen.has(cur.id)) {
          cyclic = true;
          break;
        }
        seen.add(cur.id);
        const next = this.speakers.get(cur.mergedInto);
        if (!next) break;
        cur = next;
      }
      if (cyclic) {
        s.mergedInto = null; // the speaker the walk started from becomes the root of the broken cycle
        repairs++;
      } else if (s.mergedInto !== cur.id) {
        s.mergedInto = cur.id;
        repairs++;
      }
    }
    return repairs;
  }
}

function parseStored(entry: unknown): StoredSpeaker | null {
  if (typeof entry !== 'object' || entry === null) return null;
  const e = entry as Record<string, unknown>;
  if (typeof e.id !== 'string' || !SPEAKER_ID_RE.test(e.id)) return null;
  const n = ordinalOf(e.id);
  const origin = typeof e.origin === 'string' && ORIGINS.includes(e.origin) ? (e.origin as SpeakerOrigin) : 'diarization';
  const baseOrigin: BaseOrigin =
    typeof e.baseOrigin === 'string' && BASE_ORIGINS.includes(e.baseOrigin) ? (e.baseOrigin as BaseOrigin) : origin === 'channel' ? 'channel' : 'diarization';
  const nameCheck = e.displayName === null || e.displayName === undefined ? null : normalizeSpeakerName(e.displayName);
  const speaker: StoredSpeaker = {
    id: e.id,
    ordinal: n, // the id is the source of truth: "spk-<n>" with n = ordinal
    label: typeof e.label === 'string' && e.label !== '' ? e.label : `Speaker ${n}`,
    displayName: nameCheck && nameCheck.ok ? nameCheck.name : null,
    origin,
    mergedInto: typeof e.mergedInto === 'string' ? e.mergedInto : null,
    baseOrigin,
  };
  if (e.isLocalUser === true) speaker.isLocalUser = true;
  if (e.nameSource === 'self-intro' && speaker.displayName !== null && origin !== 'manual') speaker.nameSource = 'self-intro';
  return speaker;
}
