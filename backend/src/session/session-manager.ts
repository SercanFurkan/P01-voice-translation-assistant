import { timingSafeEqual } from 'node:crypto';
import type { ConsentRecord, Glossary, LanguageCode, SessionConfigInput, SessionId, SpeakerId, SpeechServices } from '@p01/shared';
import type { AppConfig } from '../config';
import { AppError } from '../errors';
import type { Logger } from '../log';
import type { BookmarkService } from '../bookmarks/service';
import type { GlossaryRepository } from '../glossary/repository';
import type { SessionStore } from '../storage/session-store';
import type { MetricsSink } from '../metrics/types';
import { msUntilUtcMidnight, type UsageLedger } from '../usage/ledger';
import { Session, type SessionDeps, type SpeakerChangeResult } from './session';
import type { SessionView } from './view';
import type { ClientSink } from './types';

export interface SessionManagerDeps {
  config: AppConfig;
  services: SpeechServices;
  log: Logger;
  store: SessionStore;
  /** How long ended sessions stay in memory (REST falls back to disk afterwards). Default 1 h. */
  retentionMs?: number;
  /** Called when the primary final notes of a session become ready (auto share, ARCHITECTURE §19.5). */
  onPrimaryNotesReady?: SessionDeps['onPrimaryNotesReady'];
  /** Usage and cost records, minute limit and cost guard (ARCHITECTURE §21.6-21.8). Without it only the session limits apply. */
  usage?: UsageLedger;
  metrics?: MetricsSink;
  /** Glossaries of the database (ARCHITECTURE §22.2): `session.start` validates `config.glossaryId` against them. */
  glossaries?: Pick<GlossaryRepository, 'get'>;
  /** Bookmark rules and storage (§22.4); handed to every session. */
  bookmarks?: BookmarkService;
  /** True once the process drains (SIGTERM): no new sessions. */
  isDraining?: () => boolean;
  /** Clock for retryAfterMs (tests). Default Date.now. */
  now?: () => number;
}

/** Message of the INVALID_STATE error that start/resume answer while the account is being deleted. */
export const ACCOUNT_BEING_DELETED = 'This account is being deleted.';

export const ENDED_SESSION_RETENTION_MS = 3_600_000;

type NotesActionFailure = 'not_found' | 'shutting_down';
type RegenerateNotesResult = ReturnType<Session['regenerateNotes']> | NotesActionFailure;
type NotesLanguageResult = ReturnType<Session['requestNotesLanguage']> | NotesActionFailure;

export class SessionManager {
  private readonly sessions = new Map<SessionId, Session>();
  private readonly opening = new Map<SessionId, Promise<void>>();
  private readonly restoring = new Map<SessionId, Promise<Session | null>>();
  private readonly evictionTimers = new Map<SessionId, NodeJS.Timeout>();
  /** Ids of meetings being deleted: a restore already in flight drops its result instead of re-adding them. */
  private readonly forgotten = new Set<SessionId>();
  private shuttingDown = false;
  /** Accounts being deleted: no session may start or resume for them (ARCHITECTURE §20.12). */
  private readonly blockedUsers = new Set<string>();

  constructor(private readonly deps: SessionManagerDeps) {}

  get(id: SessionId): Session | undefined {
    return this.sessions.get(id);
  }

  /** Ids of the sessions held in memory (any state). Used by the past-meetings list to report live states. */
  loadedIds(): Set<SessionId> {
    return new Set(this.sessions.keys());
  }

  /**
   * Prepare the deletion of a meeting (ARCHITECTURE §20.11). Returns 'live' (and changes nothing) while the
   * in-memory session is active, detached or ending. Otherwise disposes the in-memory session (aborting running
   * notes calls), clears its eviction timer, drops it from the map and makes a restore in flight discard its result.
   */
  async forget(id: SessionId): Promise<'live' | 'ok'> {
    const session = this.sessions.get(id);
    if (session && !session.hasEnded) return 'live';
    const opening = this.opening.get(id);
    if (opening) return 'live';
    // From now on no restore may re-add the session, until the caller calls unforget (success or failure).
    this.forgotten.add(id);
    const inFlight = this.restoring.get(id);
    const restored = inFlight ? await inFlight.catch(() => null) : null;
    // A restore that finished just before the flag was set registered its session (and eviction timer): drop it too.
    const doomed = new Set<Session>([session, restored, this.sessions.get(id)].filter((s): s is Session => s !== undefined && s !== null));
    const timer = this.evictionTimers.get(id);
    if (timer) clearTimeout(timer);
    this.evictionTimers.delete(id);
    this.sessions.delete(id);
    await Promise.all([...doomed].map((s) => s.dispose()));
    // Writes still queued in the store must land BEFORE the caller removes the folder, or they would recreate it.
    await this.deps.store.flush(id);
    this.deps.store.forget(id); // failed-init view and dirty flag must not outlive the meeting (no resurrection)
    return 'ok';
  }

  /** Ends the protection of {@link forget}; call it when the deletion is over (also when it failed). */
  unforget(id: SessionId): void {
    this.forgotten.delete(id);
  }

  /** Refuse start and resume for the user until {@link unblockUser}. */
  blockUser(userId: string): void {
    this.blockedUsers.add(userId);
  }

  unblockUser(userId: string): void {
    this.blockedUsers.delete(userId);
  }

  /** Is any in-memory session of the user still running (active, detached, ending) or starting? */
  hasLiveSessionOf(userId: string): boolean {
    for (const s of this.sessions.values()) if (s.ownerId === userId && !s.hasEnded) return true;
    return false;
  }

  /** Live session or one rebuilt from disk; null if unknown. */
  async find(id: SessionId): Promise<SessionView | null> {
    const live = this.sessions.get(id);
    if (live) return live.view();
    return this.deps.store.load(id);
  }

  /**
   * Re-attach a connection to a session (session.resume). Throws an AppError (all fatal for the connection):
   * SESSION_NOT_FOUND for unknown ids or a wrong token for a missing session, RESUME_REJECTED for a wrong token,
   * SESSION_ENDED if the session is over.
   */
  resume(sessionId: SessionId, resumeToken: string, sink: ClientSink, canAccess: (ownerId: string | null) => boolean = () => true): Session {
    this.requireRunning();
    const found = this.sessions.get(sessionId);
    // Another user's session is reported exactly like an unknown one (§14.4).
    const session = found && canAccess(found.ownerId) ? found : undefined;
    if (!session) throw new AppError('SESSION_NOT_FOUND', 'Session not found. It may have been lost when the server restarted.');
    // After the ownership check, so another user's id still answers SESSION_NOT_FOUND.
    if (session.ownerId && this.blockedUsers.has(session.ownerId)) throw new AppError('INVALID_STATE', ACCOUNT_BEING_DELETED);
    const a = Buffer.from(resumeToken);
    const b = Buffer.from(session.resumeToken);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new AppError('RESUME_REJECTED', 'Resume token rejected.');
    if (session.state !== 'active' && session.state !== 'detached') {
      throw new AppError('SESSION_ENDED', 'The session has already ended.');
    }
    session.attach(sink);
    this.deps.metrics?.sessionResumed();
    session.log.info('session resumed');
    return session;
  }

  /** POST /notes. */
  async regenerateNotes(id: SessionId): Promise<RegenerateNotesResult> {
    if (this.shuttingDown) return 'shutting_down';
    const session = await this.getOrRestore(id);
    if (this.shuttingDown) return 'shutting_down';
    return session ? session.regenerateNotes() : 'not_found';
  }

  /** POST /notes/:lang. `language` is unvalidated input: anything but the session's source/target is "unsupported". */
  async requestNotesLanguage(id: SessionId, language: string): Promise<NotesLanguageResult> {
    if (this.shuttingDown) return 'shutting_down';
    const session = await this.getOrRestore(id);
    if (this.shuttingDown) return 'shutting_down';
    return session ? session.requestNotesLanguage(language as LanguageCode) : 'not_found';
  }

  /** PATCH /speakers/:speakerId. `name` is unvalidated input for the registry (null = reset). */
  async renameSpeaker(id: SessionId, speakerId: SpeakerId, name: string | null): Promise<SpeakerChangeResult | NotesActionFailure> {
    if (this.shuttingDown) return 'shutting_down';
    const session = await this.getOrRestore(id);
    if (this.shuttingDown) return 'shutting_down';
    return session ? session.renameSpeaker(speakerId, name) : 'not_found';
  }

  /** POST /speakers/merge. */
  async mergeSpeakers(id: SessionId, from: readonly SpeakerId[], into: SpeakerId): Promise<SpeakerChangeResult | NotesActionFailure> {
    if (this.shuttingDown) return 'shutting_down';
    const session = await this.getOrRestore(id);
    if (this.shuttingDown) return 'shutting_down';
    return session ? session.mergeSpeakers(from, into) : 'not_found';
  }

  /**
   * The live session, or one rebuilt read-only from disk (ended / interrupted sessions) and kept in memory
   * like any ended session. Null if unknown or still running in another process.
   */
  private async getOrRestore(id: SessionId): Promise<Session | null> {
    if (this.forgotten.has(id)) return null;
    const live = this.sessions.get(id);
    if (live) return live;
    const pending = this.restoring.get(id);
    if (pending) return pending;
    const job = (async () => {
      const view = await this.deps.store.load(id);
      if (!view || this.shuttingDown || this.forgotten.has(id)) return null;
      const again = this.sessions.get(id);
      if (again) return again;
      const session = Session.restore(view, this.deps);
      session.onTerminal = (s) => this.scheduleEviction(s);
      this.sessions.set(id, session);
      this.scheduleEviction(session);
      return session;
    })().finally(() => this.restoring.delete(id));
    this.restoring.set(id, job);
    return job;
  }

  /** Forget an ended session after the retention time (waits while its notes are still being generated). */
  private scheduleEviction(session: Session): void {
    const existing = this.evictionTimers.get(session.id);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.evictionTimers.delete(session.id);
      if (!session.hasEnded) return;
      if (session.notes.isBusy) {
        this.scheduleEviction(session);
        return;
      }
      session.dispose();
      this.sessions.delete(session.id);
      this.deps.store.forget(session.id);
    }, this.deps.retentionMs ?? ENDED_SESSION_RETENTION_MS);
    timer.unref();
    this.evictionTimers.set(session.id, timer);
  }

  /** End every running session (server shutdown), wait for the disk, release everything. */
  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    const all = [...this.sessions.values()];
    await Promise.all(all.map(async (session) => {
      const opening = this.opening.get(session.id);
      try {
        if (opening) await opening;
      } catch {
        return; // start() already disposes the failed session
      }
      await session.end('server_shutdown');
    }));
    const disposals = all.map((s) => s.dispose()); // cancels notes calls that are still running
    await Promise.all([...disposals, ...all.map((s) => s.settled())]);
    for (const t of this.evictionTimers.values()) clearTimeout(t);
    this.evictionTimers.clear();
    await Promise.all(all.map((s) => this.deps.store.flush(s.id)));
  }

  /** Sessions that still hold upstream resources. */
  runningCount(): number {
    let n = 0;
    for (const s of this.sessions.values()) if (s.state === 'active' || s.state === 'detached' || s.state === 'ending') n++;
    return n;
  }

  /** Gauges for the metrics snapshot: in-memory sessions by running state. */
  stateCounts(): { active: number; detached: number; ending: number } {
    const counts = { active: 0, detached: 0, ending: 0 };
    for (const s of this.sessions.values()) {
      if (s.state === 'active' || s.state === 'detached' || s.state === 'ending') counts[s.state]++;
    }
    return counts;
  }

  /** Create + open a session for a connection. Rejects with an ErrorInfo-shaped error; nothing is left registered. */
  async start(
    input: SessionConfigInput,
    sink: ClientSink,
    ownerId: string | null = null,
    consent: ConsentRecord | null = null,
    ownerName: string | null = null,
  ): Promise<Session> {
    this.requireRunning();
    if (this.deps.isDraining?.()) throw new AppError('INVALID_STATE', 'The server is shutting down.', true);
    if (ownerId !== null && this.blockedUsers.has(ownerId)) throw new AppError('INVALID_STATE', ACCOUNT_BEING_DELETED);
    const glossary = this.findGlossary(input.glossaryId, ownerId);
    this.checkLimits(ownerId);
    const session = new Session(input, sink, this.deps);
    session.setGlossary(glossary);
    session.ownerId = ownerId;
    session.ownerName = ownerName;
    session.consent = consent;
    session.onTerminal = (s) => {
      this.deps.metrics?.sessionEnded(s.endedReason ?? 'unknown');
      this.scheduleEviction(s);
    };
    this.sessions.set(session.id, session);
    const opening = session.open();
    this.opening.set(session.id, opening);
    try {
      await opening;
    } catch (err) {
      this.sessions.delete(session.id);
      session.dispose();
      throw err;
    } finally {
      this.opening.delete(session.id);
    }
    this.deps.metrics?.sessionStarted();
    session.log.info('session started', {
      source: session.config.sourceLanguage,
      target: session.config.targetLanguage,
      bidirectional: session.config.bidirectional,
    });
    return session;
  }

  /**
   * The glossary of `session.start` (ARCHITECTURE §22.2): unknown ids and other users' glossaries are the same fatal
   * NOT_FOUND. Ownerless glossaries (anonymous local mode) belong to everyone while AUTH_REQUIRED=false.
   */
  private findGlossary(glossaryId: string | undefined, ownerId: string | null): Glossary | null {
    if (glossaryId === undefined) return null;
    const glossary = this.deps.glossaries?.get(glossaryId) ?? null;
    const allowed = glossary !== null && (glossary.ownerId !== null ? glossary.ownerId === ownerId : !this.deps.config.authRequired);
    if (!glossary || !allowed) throw new AppError('NOT_FOUND', 'Glossary not found.');
    return glossary;
  }

  /** Number of running sessions (active, detached, ending) of an owner. */
  private runningOf(ownerId: string): number {
    let n = 0;
    for (const s of this.sessions.values()) {
      if (s.ownerId === ownerId && (s.state === 'active' || s.state === 'detached' || s.state === 'ending')) n++;
    }
    return n;
  }

  /**
   * Admission checks of session.start in the order of ARCHITECTURE §21.6: server limit, user session limit, cost
   * guard, user minutes. Throws the refusal (also counted in the metrics and logged without the user).
   */
  private checkLimits(ownerId: string | null): void {
    const { config, usage } = this.deps;
    const now = (this.deps.now ?? Date.now)();
    const refuse = (code: 'SESSION_LIMIT_REACHED' | 'USAGE_LIMIT_REACHED' | 'CAPACITY_REACHED', message: string, retryable: boolean, retryAfterMs?: number): never => {
      this.deps.metrics?.sessionRefused(code);
      this.deps.log.info(`session refused ${code}`);
      throw new AppError(code, message, retryable, retryAfterMs);
    };
    if (this.runningCount() >= config.sessionLimit) {
      refuse('SESSION_LIMIT_REACHED', 'The server is busy. Try again in a few minutes.', true);
    }
    if (ownerId !== null) {
      const running = this.runningOf(ownerId);
      if (running >= config.userSessionLimit) {
        refuse('SESSION_LIMIT_REACHED', `You already have ${running} meetings running. End one first.`, false);
      }
    }
    if (usage?.costLimitReached()) {
      refuse('CAPACITY_REACHED', "Minuvo has reached today's capacity. New meetings can start after 00:00 UTC.", true, msUntilUtcMidnight(now));
    }
    if (usage && ownerId !== null && config.userDailyMinutes !== null && usage.userMinutesToday(ownerId) >= config.userDailyMinutes) {
      refuse('USAGE_LIMIT_REACHED', 'Daily meeting time used up. It resets at 00:00 UTC.', true, msUntilUtcMidnight(now));
    }
  }

  private requireRunning(): void {
    if (this.shuttingDown) throw new AppError('INVALID_STATE', 'The server is shutting down.', true);
  }
}
