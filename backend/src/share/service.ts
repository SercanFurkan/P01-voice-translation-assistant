import { randomUUID } from 'node:crypto';
import type { EmailShareRequest, ExportJob, LanguageCode, MeetingNotes } from '@p01/shared';
import type { AuthService } from '../auth/service';
import type { AppConfig } from '../config';
import type { Database } from '../db/database';
import { buildExportDocument } from '../export/doc-model';
import { exportFilename } from '../export/format';
import { renderNotesDocument, selectNotes } from '../export/notes-md';
import { renderTranscriptFiles } from '../export/bundle';
import { PdfQueueFullError, PdfTimeoutError } from '../export/pdf-renderer';
import type { ExportService } from '../export/service';
import { exportSpeakerDirectory, speakerIndex } from '../speakers/resolve';
import { ExportError } from '../integrations/errors';
import type { IntegrationService } from '../integrations/service';
import type { Logger } from '../log';
import type { SessionView } from '../session/view';
import { deliver } from './delivery';
import { DestinationStore, type DestinationRow, type DestinationTarget } from './destinations';
import { EgressClient, type EgressOptions } from './egress';
import { renderEmail } from './email/content';
import { EmailLog, recipientHasher, type EmailLimitResult } from './email/limits';
import { EmailSendError, type EmailAttachment, type EmailSender } from './email/sender';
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
  exports: ExportService;
  auth: AuthService;
  /** Null: email is disabled (no SMTP_URL). */
  emailSender: EmailSender | null;
  /** Loads the session when a delivery starts (memory first, then disk). */
  findSession: (sessionId: string) => Promise<SessionView | null>;
}

/** Queued + running Slack/webhook deliveries allowed per user (§19.8). */
export const MAX_QUEUED_DELIVERIES_PER_USER = 30;

/** A queued delivery keeps only ids: the session view is loaded when it starts. */
export interface DeliveryInput {
  userId: string;
  sessionId: string;
  destination: DestinationRow;
  /** Notes variant to send and the `generatedAt` of the notes that triggered the delivery. */
  language: LanguageCode;
  generatedAt: string;
  trigger: 'auto' | 'manual';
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
  readonly emailLog: EmailLog | null;

  constructor(private readonly options: ShareServiceOptions) {
    this.egressOptions = options.egress ?? {};
    this.egress = new EgressClient(this.egressOptions);
    const key = options.integrations.encryptionKey;
    this.destinations = key ? new DestinationStore(options.db, key, options.now) : null;
    this.emailLog = key
      ? new EmailLog(options.db, recipientHasher(key), options.now, { perHour: options.config.sharing.emailRatePerHour, perDay: options.config.sharing.emailRatePerDay })
      : null;
  }

  get enabled(): boolean {
    return this.destinations !== null;
  }

  get emailEnabled(): boolean {
    return this.enabled && this.options.emailSender !== null;
  }

  /** True when the user already has {@link MAX_QUEUED_DELIVERIES_PER_USER} deliveries queued or running. */
  deliveriesFull(userId: string): boolean {
    return this.options.integrations.jobStore.countPendingDeliveries(userId) >= MAX_QUEUED_DELIVERIES_PER_USER;
  }

  /** Limits of the email share for this user and session (ARCHITECTURE §19.3). */
  checkEmailLimits(userId: string, sessionId: string): EmailLimitResult {
    return this.emailLog!.check(userId, sessionId);
  }

  /** Deletes the delivery records of a meeting (ARCHITECTURE §20.11). Messages already delivered stay where they are. */
  deleteDeliveriesForSession(sessionId: string): number {
    return Number(this.options.db.prepare('DELETE FROM share_deliveries WHERE session_id = ?').run(sessionId).changes);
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
  deliver(input: DeliveryInput): ExportJob | null {
    const { db, integrations, now } = this.options;
    if (input.trigger === 'auto' && this.deliveriesFull(input.userId)) {
      // Never throw into the notes path: the user sees a failed, retryable job instead.
      return integrations.deliveryJobs.submitFailed(
        { userId: input.userId, sessionId: input.sessionId, destination: input.destination.kind },
        new ExportError('EXPORT_FAILED', 'Too many deliveries are waiting; try again later.', true),
      );
    }
    const deliveryId = randomUUID();
    try {
      db.prepare(
        "INSERT INTO share_deliveries (id, destination_id, session_id, notes_generated_at, trigger, status, attempts, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?)",
      ).run(deliveryId, input.destination.id, input.sessionId, input.generatedAt, input.trigger, now(), now());
    } catch (err) {
      if (input.trigger === 'auto' && err instanceof Error && /UNIQUE constraint failed/.test(err.message)) return null;
      throw err;
    }
    return integrations.deliveryJobs.submitTask({
      userId: input.userId,
      sessionId: input.sessionId,
      destination: input.destination.kind,
      run: (jobId) => this.runDelivery(jobId, deliveryId, input),
    });
  }

  private async runDelivery(
    jobId: string,
    deliveryId: string,
    input: DeliveryInput,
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
    // The session is loaded now, not when the delivery was queued (a queued delivery holds only ids).
    const view = await this.options.findSession(input.sessionId);
    const notes = view?.finalNotes.find((n) => n.language === input.language);
    if (!view || !notes) {
      update('failed', null, 0);
      throw new ExportError('EXPORT_FAILED', view ? 'The notes are no longer available.' : 'The session is no longer available.', false);
    }
    const url = this.sessionUrl(input.sessionId);
    const request =
      target.kind === 'slack_webhook'
        ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(buildSlackMessage(notes, url, speakerIndex(view.speakers))) }
        : signedWebhook(buildWebhookPayload(view, notes, url), target.secret ?? '', now());

    const outcome = await deliver({ egress: this.egress, sleep, log: log.child({ jobId }) }, target.id, target.url, request);
    update(outcome.ok ? 'done' : 'failed', outcome.httpStatus, outcome.attempts);
    log.info('share delivery finished', { destinationId: target.id, sessionId: input.sessionId, status: outcome.ok ? 'done' : 'failed', attempts: outcome.attempts, ...(outcome.httpStatus ? { statusCode: outcome.httpStatus } : {}) });
    if (outcome.ok) return {};
    const detail =
      outcome.reason === 'blocked'
        ? 'The destination address is not allowed.'
        : outcome.httpStatus !== null && outcome.reason === 'status'
          ? `The destination answered HTTP ${outcome.httpStatus}.`
          : 'The destination could not be reached.';
    throw new ExportError('EXPORT_FAILED', `Delivery failed. ${detail}`, outcome.retryable, outcome.httpStatus ?? undefined);
  }

  /** Logs the send, builds the mail at job start and sends it. The caller has validated the request and the limits. */
  queueEmail(input: { userId: string; view: SessionView; request: EmailShareRequest }): ExportJob {
    const { integrations } = this.options;
    const logId = this.emailLog!.begin(input.userId, input.view.sessionId, input.request.to);
    return integrations.jobs.submitTask({
      userId: input.userId,
      sessionId: input.view.sessionId,
      destination: 'email',
      run: async (jobId) => {
        try {
          await this.sendEmail(input);
          this.emailLog!.finish(logId, jobId, 'sent');
          return {};
        } catch (err) {
          this.emailLog!.finish(logId, jobId, 'failed');
          if (err instanceof EmailSendError) {
            // Only the code: the original error text can hold the SMTP host, user or server reply.
            this.options.log.warn('email send failed', { jobId, smtpCode: err.code });
            throw new ExportError('EXPORT_FAILED', 'Email could not be sent.', err.retryable);
          }
          if (err instanceof PdfTimeoutError || err instanceof PdfQueueFullError) throw new ExportError('EXPORT_FAILED', 'The PDF could not be rendered. Try again.', true);
          if (err instanceof ExportError) throw err;
          this.options.log.error('email job failed unexpectedly', { jobId, errName: err instanceof Error ? err.name : 'unknown' });
          throw new ExportError('EXPORT_FAILED', 'Email could not be sent.', false);
        }
      },
    });
  }

  private async sendEmail(input: { userId: string; view: SessionView; request: EmailShareRequest }): Promise<void> {
    const { view, request } = input;
    const { exports, auth, emailSender, config } = this.options;
    const speakers = exportSpeakerDirectory(view);
    const lang = request.lang;
    const withNotes = request.include.includes('notes');
    const attachments: EmailAttachment[] = [];
    if (withNotes) {
      const selection = selectNotes(view, lang);
      if (!selection) throw new ExportError('EXPORT_FAILED', 'The notes are not ready.', false);
      attachments.push({ filename: `notes-${lang}.md`, content: Buffer.from(renderNotesDocument(view, selection), 'utf8'), contentType: 'text/markdown; charset=utf-8' });
    }
    if (request.include.includes('transcript')) {
      const entries = buildExportDocument(view, { lang, include: ['transcript'], speakers }).transcript ?? [];
      for (const f of renderTranscriptFiles(view, lang, entries)) attachments.push({ filename: f.name, content: Buffer.from(f.content, 'utf8'), contentType: 'text/markdown; charset=utf-8' });
    }
    if (request.attachPdf) {
      const pdf = await exports.export(view, { format: 'pdf', lang, include: request.include, preset: null }, speakers);
      attachments.push({ filename: exportFilename(view, 'pdf', lang), content: pdf.body, contentType: 'application/pdf' });
    }
    const doc = buildExportDocument(view, { lang, include: withNotes ? ['notes'] : [], speakers });
    const base = config.publicBaseUrl ?? `http://localhost:${config.port}`;
    const content = renderEmail({
      doc,
      lang,
      ...(request.message ? { message: request.message } : {}),
      ...(request.subject ? { subject: request.subject } : {}),
      ownerName: auth.nameOf(input.userId) ?? 'a Minuvo user',
      noticeVersion: view.consent?.noticeVersion ?? null,
      reportUrl: `${base}/report-misuse`,
      attachmentNames: attachments.map((a) => a.filename),
    });
    await emailSender!.send({ from: config.sharing.emailFrom ?? 'Minuvo <notes@localhost>', to: request.to, ...content, attachments });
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
      for (const destination of matching) {
        this.deliver({ userId: event.ownerId, sessionId: event.sessionId, destination, language: event.notes.language as LanguageCode, generatedAt: event.notes.generatedAt, trigger: 'auto' });
      }
    } catch (err) {
      this.options.log.error('auto share failed', { sessionId: event.sessionId, errName: err instanceof Error ? err.name : 'unknown' });
    }
  }
}
