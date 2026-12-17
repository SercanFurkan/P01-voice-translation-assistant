import type { MeetingPlatform } from './contract';
import type { RawSpeaking, RosterScan } from './roster';

/** Platform-specific half of the speaking detection (what lights up, how to read it). */
export interface SpeakingSource {
  detect(scan: RosterScan, now: number): RawSpeaking;
  /** A `class` change inside a person's tile (only called when the adapter has `locateTile`). */
  note?(target: Element, pid: string, now: number): void;
  /** The person left the call: drop what was remembered about them. */
  forget?(pid: string): void;
  /** Called now and then to drop stale memory. */
  prune?(now: number): void;
}

/**
 * One meeting platform's page reader. Everything that differs between Meet, Teams and Zoom lives behind this interface
 * (selectors, names, self, what "speaking" looks like); the tracker, the debouncers and the offscreen side are shared.
 */
export interface PlatformAdapter {
  readonly id: MeetingPlatform;
  /** The tab is in (or joining) a call of this platform: the tracker may run. */
  isCallUrl(href: string): boolean;
  /** Who is in the call right now. Pure read of the DOM. */
  scan(root: Document, previousSelfPid: string | null): RosterScan;
  /** A fresh detector for one tracker run. `getStyle` is `getComputedStyle` (injectable for tests). */
  createSource(env: { getStyle: (el: Element, pseudo?: string) => { opacity?: string } }): SpeakingSource;
  /**
   * Set when the platform animates its indicator by changing classes: maps a mutated node to the person's id (null =
   * not inside a person tile or inside a share tile). The tracker then observes class mutations and feeds `note`.
   */
  locateTile?(target: Element, shareElements: WeakSet<Element>): string | null;
}
