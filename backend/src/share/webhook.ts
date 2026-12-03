import { createHmac } from 'node:crypto';
import type { MeetingNotes, WebhookPayload } from '@p01/shared';
import type { SessionView } from '../session/view';

/** `sha256=<hex HMAC-SHA256(secret, timestamp + "." + rawBody)>` (docs/webhooks.md). */
export function signWebhook(secret: string, timestamp: string, rawBody: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')}`;
}

export function buildWebhookPayload(view: Pick<SessionView, 'sessionId' | 'speakers'>, notes: MeetingNotes, sessionUrl: string): WebhookPayload {
  const speakers = view.speakers.filter((s) => s.mergedInto === null);
  return {
    event: 'notes.ready',
    sessionId: view.sessionId,
    notes,
    ...(speakers.length > 0 ? { speakers } : {}),
    links: { session: sessionUrl },
  };
}

export interface SignedWebhook {
  body: string;
  headers: Record<string, string>;
}

export function signedWebhook(payload: WebhookPayload, secret: string, nowMs: number): SignedWebhook {
  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor(nowMs / 1000));
  return {
    body,
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'Minuvo-Webhook/1',
      'X-Minuvo-Timestamp': timestamp,
      'X-Minuvo-Signature': signWebhook(secret, timestamp, body),
    },
  };
}
