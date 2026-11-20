import type { SessionConfigInput, SessionId, SpeechServices } from '@p01/shared';
import type { AppConfig } from '../config';
import { AppError } from '../errors';
import type { Logger } from '../log';
import type { SessionStore } from '../storage/session-store';
import { Session } from './session';
import type { SessionView } from './view';
import type { ClientSink } from './types';

/** Soft limit of concurrently running sessions per server. */
export const MAX_CONCURRENT_SESSIONS = 5;

export interface SessionManagerDeps {
  config: AppConfig;
  services: SpeechServices;
  log: Logger;
  store: SessionStore;
}

export class SessionManager {
  private readonly sessions = new Map<SessionId, Session>();

  constructor(private readonly deps: SessionManagerDeps) {}

  get(id: SessionId): Session | undefined {
    return this.sessions.get(id);
  }

  /** Live session or one rebuilt from disk; null if unknown. */
  async find(id: SessionId): Promise<SessionView | null> {
    const live = this.sessions.get(id);
    if (live) return live.view();
    return this.deps.store.load(id);
  }

  /** Sessions that still hold upstream resources. */
  runningCount(): number {
    let n = 0;
    for (const s of this.sessions.values()) if (s.state === 'active' || s.state === 'detached' || s.state === 'ending') n++;
    return n;
  }

  /** Create + open a session for a connection. Rejects with an ErrorInfo-shaped error; nothing is left registered. */
  async start(input: SessionConfigInput, sink: ClientSink): Promise<Session> {
    if (this.runningCount() >= MAX_CONCURRENT_SESSIONS) {
      throw new AppError('SESSION_LIMIT_REACHED', `At most ${MAX_CONCURRENT_SESSIONS} sessions can run at once.`);
    }
    const session = new Session(input, sink, this.deps);
    this.sessions.set(session.id, session);
    try {
      await session.open();
    } catch (err) {
      this.sessions.delete(session.id);
      session.dispose();
      throw err;
    }
    session.log.info('session started', {
      source: session.config.sourceLanguage,
      target: session.config.targetLanguage,
      bidirectional: session.config.bidirectional,
    });
    return session;
  }
}
