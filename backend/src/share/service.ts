import { randomUUID } from 'node:crypto';
import type { ExportJob, LanguageCode, MeetingNotes } from '@p01/shared';
import type { AppConfig } from '../config';
import type { Database } from '../db/database';
import { ExportError } from '../integrations/errors';
import type { IntegrationService } from '../integrations/service';
import type { Logger } from '../log';
import type { SessionView } from '../session/view';
import { deliver } from './delivery';
import { DestinationStore, type DestinationRow, type DestinationTarget } from './destinations';
import { EgressClient, type EgressOptions } from './egress';
import { buildSlackMessage } from './slack';
import { buildWebhookPayload, signedWebhook } from './webhook';

export interface ShareServiceOptions {
  db: Database;
  config: AppConfig;
  integrations: IntegrationService;
  log: Logger;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  egress?: EgressOptions;
}

/** What the notes coordinator reports when the primary final notes become ready. */
export interface PrimaryNotesReady {
  sessionId: string;
  ownerId: string | null;
  notes: MeetingNotes;
  view: () => SessionView;
}

/** Everything about sharing (ARCHITECTURE §19). Needs the integrations key; unusable while `enabled` is false. */
export class ShareService {
  readonly egressOptions: EgressOptions;
  readonly egress: EgressClient;
  /** Null while integrations (the encryption key) are disabled. */
  readonly destinations: DestinationStore | null;

  constructor(private readonly options: ShareServiceOptions) {
    this.egressOptions = options.egress ?? {};
    this.egress = new EgressClient(this.egressOptions);
    const key = options.integrations.encryptionKey;
    this.destinations = key ? new DestinationStore(options.db, key, options.now) : null;
  }

  get enabled(): boolean {
    return this.destinations !== null;
  }

  /** Public link of a session in the web app (`PUBLIC_BASE_URL`, else the local server). */
  sessionUrl(sessionId: string): string {
    const { config } = this.options;
    const base = config.publicBaseUrl ?? `http://localhost:${config.port}`;
    return `${base}/app/sessions/${sessionId}`;
  }

  /**
   * Records a delivery and queues its job. Automatic deliveries are deduplicated by (destination, session, notes
   * `generatedAt`): returns null when this notes version was already delivered.
   */
  deliver(input: { userId: string; view: SessionView; destination: DestinationRow; notes: MeetingNotes; trigger: 'auto' | 'manual' }): ExportJob | null {
    const { db, integrations, now } = this.options;
    const deliveryId = randomUUID();
    try {
      db.prepare(
        "INSERT INTO share_deliveries (id, destination_id, session_id, notes_generated_at, trigger, status, attempts, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?)",
      ).run(deliveryId, input.destination.id, input.view.sessionId, input.notes.generatedAt, input.trigger, now(), now());
    } catch (err) {
      if (input.trigger === 'auto' && err instanceof Error && /UNIQUE constraint failed/.test(err.message)) return null;
      throw err;
    }
    return integrations.jobs.submitTask({
      userId: input.userId,
      sessionId: input.view.sessionId,
      destination: input.destination.kind,
      run: (jobId) => this.runDelivery(jobId, deliveryId, input),
    });
  }

  private async runDelivery(
    jobId: string,
    deliveryId: string,
    input: { userId: string; view: SessionView; destination: DestinationRow; notes: MeetingNotes },
  ): Promise<{ url?: string }> {
    const { db, now, sleep, log } = this.options;
    const update = (status: 'done' | 'failed', httpStatus: number | null, attempts: number): void => {
      db.prepare('UPDATE share_deliveries SET job_id = ?, status = ?, http_status = ?, attempts = ?, updated_at = ? WHERE id = ?').run(jobId, status, httpStatus, attempts, now(), deliveryId);
    };
    db.prepare('UPDATE share_deliveries SET job_id = ? WHERE id = ?').run(jobId, deliveryId);

    const target: DestinationTarget | null = this.destinations?.target(input.userId, input.destination.id) ?? null;
    if (!target) {
      update('failed', null, 0);
      throw new ExportError('EXPORT_FAILED', 'The destination is no longer available.', false);
    }
    const url = this.sessionUrl(input.view.sessionId);
    const request =
      target.kind === 'slack_webhook'
        ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(buildSlackMessage(input.notes, url)) }
        : signedWebhook(buildWebhookPayload(input.view, input.notes, url), target.secret ?? '', now());

    const outcome = await deliver({ egress: this.egress, sleep, log: log.child({ jobId }) }, target.id, target.url, request);
    update(outcome.ok ? 'done' : 'failed', outcome.httpStatus, outcome.attempts);
    log.info('share delivery finished', { destinationId: target.id, sessionId: input.view.sessionId, status: outcome.ok ? 'done' : 'failed', attempts: outcome.attempts, ...(outcome.httpStatus ? { statusCode: outcome.httpStatus } : {}) });
    if (outcome.ok) return {};
    const detail =
      outcome.reason === 'blocked'
        ? 'The destination address is not allowed.'
        : outcome.httpStatus !== null && outcome.reason === 'status'
          ? `The destination answered HTTP ${outcome.httpStatus}.`
          : 'The destination could not be reached.';
    throw new ExportError('EXPORT_FAILED', `Delivery failed. ${detail}`, outcome.retryable, outcome.httpStatus ?? undefined);
  }

  /**
   * Hook of the notes coordinator (primary final notes ready, once per generation): every `autoSend` destination of
   * the owner whose `lang` is unset or the primary language gets one delivery. Anonymous sessions never send.
   */
  onPrimaryNotesReady(event: PrimaryNotesReady): void {
    if (!event.ownerId || !this.destinations) return;
    try {
      const matching = this.destinations
        .autoSend(event.ownerId)
        .filter((d) => d.lang === null || d.lang === (event.notes.language as LanguageCode));
      if (matching.length === 0) return;
      const view = event.view();
      for (const destination of matching) this.deliver({ userId: event.ownerId, view, destination, notes: event.notes, trigger: 'auto' });
    } catch (err) {
      this.options.log.error('auto share failed', { sessionId: event.sessionId, errName: err instanceof Error ? err.name : 'unknown' });
    }
  }
}
