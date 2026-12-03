# Minuvo webhooks: verifying a delivery

A **generic webhook** destination receives a `POST` with the meeting notes as JSON every time the primary notes of a
session are ready (`notes.ready`), or when the owner shares a session manually. Every request is signed so your
endpoint can check that it really comes from Minuvo and was not altered.

Create a destination in the app (or `POST /api/destinations` with `kind: "webhook"`). The response contains a
`secret` (`whsec_…`) **once**. Store it in your service; Minuvo cannot show it again. Slack destinations have no secret.

## Request

```
POST <your url>
Content-Type: application/json
User-Agent: Minuvo-Webhook/1
X-Minuvo-Timestamp: 1700000000
X-Minuvo-Signature: sha256=<hex>
```

Body (`WebhookPayload` in `@p01/shared`):

```json
{
  "event": "notes.ready",
  "sessionId": "7f3c9a1b-0000-4000-8000-000000000001",
  "notes": { "language": "en", "title": "…", "overview": "…", "decisions": [], "actionItems": [], "…": "…" },
  "speakers": [ { "id": "spk-1", "label": "Speaker 1", "displayName": "Ana" } ],
  "links": { "session": "https://app.example.com/app/sessions/7f3c9a1b-…" }
}
```

`speakers` is present only when the session has speakers. The full transcript is not part of the payload.

## Signature

```
X-Minuvo-Signature = "sha256=" + hex( HMAC-SHA256( secret, timestamp + "." + rawBody ) )
```

* `timestamp` is the value of `X-Minuvo-Timestamp` (Unix seconds) as the string it was sent.
* `rawBody` is the **exact bytes** of the request body. Verify before parsing the JSON; re-serialising changes the bytes.
* Compare in constant time and reject timestamps that are more than **5 minutes** away from your clock (replay protection).

Test vector: secret `whsec_test`, timestamp `1700000000`, body
`{"event":"notes.ready","sessionId":"11111111-2222-4333-8444-555555555555","links":{"session":"https://app.example.com/app/sessions/11111111-2222-4333-8444-555555555555"}}`
gives `sha256=09a72a1c7efa35b0768824c99523e12f7f08a72859296a3dbba9a1f74f58fda9`.

## Node.js example (Express)

```js
import express from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';

const SECRET = process.env.MINUVO_WEBHOOK_SECRET; // whsec_…
const TOLERANCE_SECONDS = 5 * 60;

function verify(rawBody, timestamp, signature) {
  if (typeof timestamp !== 'string' || typeof signature !== 'string') return false;
  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!Number.isFinite(age) || age > TOLERANCE_SECONDS) return false;
  const expected = 'sha256=' + createHmac('sha256', SECRET).update(`${timestamp}.`).update(rawBody).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}

const app = express();
// Keep the raw bytes: do NOT use express.json() for this route.
app.post('/minuvo', express.raw({ type: 'application/json', limit: '2mb' }), (req, res) => {
  if (!verify(req.body, req.get('X-Minuvo-Timestamp'), req.get('X-Minuvo-Signature'))) return res.sendStatus(401);
  const payload = JSON.parse(req.body.toString('utf8'));
  // …use payload.notes, payload.links.session …
  res.sendStatus(204);
});
app.listen(3000);
```

## Delivery behaviour

* Your endpoint must answer within **5 seconds** with a `2xx` status.
* `5xx`, `429` and timeouts are retried 3 times, after 1 s, 5 s and 30 s (a `Retry-After` of up to 30 s is honoured for `429`).
  Other `4xx` answers are final and not retried. **Redirects are not followed** (a `3xx` counts as a failure), so give Minuvo the final URL.
* The URL must use `https` and resolve to a public address. Private, loopback, link-local and cloud-metadata addresses are refused.
* A retry repeats the same body, timestamp and signature (all inside the 5-minute tolerance). Make your handler idempotent: the same `notes.generatedAt` for the same `sessionId` is the same notes version.
