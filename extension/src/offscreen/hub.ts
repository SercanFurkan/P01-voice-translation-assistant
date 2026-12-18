import type { PanelEvent, PanelPortMessage } from '../messages';

export interface PortLike {
  postMessage(message: PanelPortMessage): void;
  onDisconnect: { addListener(cb: () => void): void };
}

/** Upper bound of cached events (a 4 h meeting has a few thousand segments; partials are collapsed). */
export const MAX_CACHED_EVENTS = 20_000;

/**
 * Fan-out from the offscreen document to any open side panels, plus a cache so a reopened panel rebuilds its
 * state: the last session.started/snapshot and every event since, with consecutive partials collapsed.
 */
export class PanelHub {
  private events: PanelEvent[] = [];
  private readonly ports = new Set<PortLike>();

  attach(port: PortLike): void {
    this.ports.add(port);
    port.onDisconnect.addListener(() => this.ports.delete(port));
    port.postMessage({ type: 'replay', events: [...this.events] });
  }

  publish(event: PanelEvent): void {
    if (event.kind === 'server' && (event.msg.type === 'session.started' || event.msg.type === 'session.snapshot')) {
      // A fresh full state: earlier server events are no longer needed (keep local phase/warnings).
      this.events = this.events.filter((e) => e.kind !== 'server');
    }
    const last = this.events[this.events.length - 1];
    if (
      event.kind === 'server' && event.msg.type === 'transcript.partial' &&
      last?.kind === 'server' && last.msg.type === 'transcript.partial' && last.msg.segmentId === event.msg.segmentId
    ) {
      this.events[this.events.length - 1] = event;
    } else if (!(event.kind === 'server' && event.msg.type === 'pong')) {
      this.events.push(event);
      if (this.events.length > MAX_CACHED_EVENTS) this.events.splice(0, this.events.length - MAX_CACHED_EVENTS);
    }
    for (const p of this.ports) {
      try {
        p.postMessage({ type: 'event', event });
      } catch {
        this.ports.delete(p);
      }
    }
  }

  /** New meeting: forget the previous one. */
  reset(): void {
    this.events = [];
    // Open panels drop the previous meeting (e.g. the ended screen) right away.
    for (const p of this.ports) {
      try {
        p.postMessage({ type: 'replay', events: [] });
      } catch {
        this.ports.delete(p);
      }
    }
  }

  get portCount(): number {
    return this.ports.size;
  }
}
