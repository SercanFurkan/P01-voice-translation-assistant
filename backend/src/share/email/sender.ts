import { createTransport, type Transporter } from 'nodemailer';

export interface EmailAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
}

export interface OutgoingEmail {
  from: string;
  to: string[];
  subject: string;
  html: string;
  text: string;
  attachments: EmailAttachment[];
}

/** A send failed. The original error text (host, user, server reply) is dropped on purpose; `code` is safe to log. */
export class EmailSendError extends Error {
  constructor(
    readonly retryable: boolean,
    readonly code: string,
  ) {
    super('Email could not be sent.');
    this.name = 'EmailSendError';
  }
}

export interface EmailSender {
  send(mail: OutgoingEmail): Promise<void>;
}

/** Records mails (tests, local dev without SMTP). `failWith` makes the next sends fail. */
export class MockEmailSender implements EmailSender {
  readonly sent: OutgoingEmail[] = [];
  failWith: EmailSendError | null = null;

  async send(mail: OutgoingEmail): Promise<void> {
    if (this.failWith) throw this.failWith;
    this.sent.push(mail);
  }
}

/** SMTP error → retryable? Connection problems, timeouts and 4xx replies yes; 5xx replies (535 auth, 550 …) no. */
export function classifySmtpError(err: unknown): EmailSendError {
  const e = (err ?? {}) as { code?: unknown; responseCode?: unknown };
  const code = typeof e.code === 'string' ? e.code : 'unknown';
  const reply = typeof e.responseCode === 'number' ? e.responseCode : null;
  if (reply !== null) return new EmailSendError(reply < 500, code);
  if (code === 'EAUTH' || code === 'EENVELOPE' || code === 'EMESSAGE') return new EmailSendError(false, code);
  return new EmailSendError(true, code);
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', '[::1]', 'localhost']);

/**
 * Transport options for an SMTP URL. `smtps:` is TLS from the start; `smtp:` must upgrade with STARTTLS (`requireTLS`)
 * before any AUTH, so credentials never cross the network in clear text. Plain SMTP is only allowed to loopback (dev, tests).
 */
export function smtpTransportOptions(smtpUrl: string, timeout: number): Record<string, unknown> {
  const url = new URL(smtpUrl);
  const secure = url.protocol === 'smtps:';
  const loopback = LOOPBACK_HOSTS.has(url.hostname);
  return {
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port: url.port !== '' ? Number(url.port) : secure ? 465 : 587,
    ...(url.username !== '' ? { auth: { user: decodeURIComponent(url.username), pass: decodeURIComponent(url.password) } } : {}),
    connectionTimeout: timeout,
    greetingTimeout: timeout,
    socketTimeout: timeout * 3,
    ...(secure ? { secure: true } : loopback ? {} : { secure: false, requireTLS: true }),
  };
}

export interface SmtpOptions {
  /** Connection, greeting and socket timeouts (ms). Default 10 s. */
  timeoutMs?: number;
  /** Tests only: merged over the transport options (e.g. to reach a local fake for a non-loopback URL). */
  transportOverrides?: Record<string, unknown>;
}

/** SMTP through nodemailer. `smtpUrl` carries the credentials and is never logged. */
export class SmtpEmailSender implements EmailSender {
  private readonly transport: Transporter;

  constructor(smtpUrl: string, options: SmtpOptions = {}) {
    const timeout = options.timeoutMs ?? 10_000;
    this.transport = createTransport({ ...smtpTransportOptions(smtpUrl, timeout), ...options.transportOverrides });
  }

  async send(mail: OutgoingEmail): Promise<void> {
    try {
      await this.transport.sendMail({
        from: mail.from,
        to: mail.to,
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
        attachments: mail.attachments.map((a) => ({ filename: a.filename, content: a.content, contentType: a.contentType })),
      });
    } catch (err) {
      throw classifySmtpError(err);
    }
  }
}
