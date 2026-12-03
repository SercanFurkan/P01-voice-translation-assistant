# feat(share): share meeting notes by email, Slack and signed webhooks

Closes #9

Builds on #8 (branch `feat/8-oauth-integrations`): merge #8 first. This PR reuses its job API, `TOKEN_ENCRYPTION_KEY` crypto and WS push.

## Summary
The contract is `docs/ARCHITECTURE.md` §19; §19.8 records the as-built details. One new dependency: `nodemailer` (DECISIONS §4).

**Email**
- `POST /api/sessions/:id/email {to, lang, include, message?, subject?, attachPdf?}` answers 202 `{jobId}` and uses the job API from #8.
- Recipients:
  - At most 20, trimmed, lower-cased and de-duplicated.
  - Only plain ASCII addresses (no display names, IDN or quoted local parts).
  - Only the addresses the owner typed are used.
- CR, LF, other control characters and U+2028/2029 in `message` or `subject` are rejected (header injection).
- The default subject is localised: `tr` "Toplantı notları: …", otherwise "Meeting notes: …". The session title in it is reduced to one line.
- Content is built from the #7 document model:
  - An HTML body and a plain-text alternative.
  - `notes-<lang>.md`, byte-identical to `GET /notes?format=md`.
  - The transcript only when requested.
  - The PDF only with `attachPdf`.
- The footer has "Sent by <owner> using Minuvo", the consent notice version and a misuse-report link. No tracking pixels and no remote images.
- `EmailSender` interface with two implementations:
  - `SmtpEmailSender` (nodemailer). `smtp:` requires STARTTLS (`requireTLS`); plain text is allowed only on loopback. `smtps:` uses TLS from the start.
  - `MockEmailSender`.
- Limits:
  - Per user: 10 per hour and 50 per day, rolling and configurable.
  - At most 3 sends per session.
  - The send log keeps only HMAC recipient hashes, time and status, never bodies.
- A restart marks unfinished sends as failed, so they do not use up the limit.

**Slack and webhooks**
- `POST/GET/DELETE /api/destinations` for `slack_webhook` and `webhook`:
  - URLs are stored encrypted and returned masked.
  - The per-destination secret is shown only once.
  - At most 10 destinations per user.
  - Slack destinations must use `hooks.slack.com/services/…`.
- Delivery:
  - Automatic when the primary `notes.ready` fires and `autoSend` is set, once per notes version.
  - Manual with `POST /api/sessions/:id/share {destinationId}`.
- Slack messages use Block Kit: header, overview, decisions, action items (owner, task, due) and an "Open in Minuvo" button. They never contain the transcript.
  - Limits, checked 2026-12-03: section text 3,000 characters (https://docs.slack.dev/reference/block-kit/blocks/section-block), header 150 characters (https://docs.slack.dev/reference/block-kit/blocks/header-block).
  - Truncation is on a code-point boundary with "…", and mrkdwn is escaped, so `<!channel>` cannot ping.
- Generic webhook:
  - Payload `{event, sessionId, notes: MeetingNotes, speakers?, links}`.
  - Headers `X-Minuvo-Timestamp` and `X-Minuvo-Signature: sha256=<HMAC(secret, timestamp + "." + body)>`.
  - The verification guide is `docs/webhooks.md`, with a Node snippet (`timingSafeEqual`, 5-minute window).
- Delivery policy:
  - A 5 s deadline per attempt that also covers DNS.
  - 3 retries after 1 s, 5 s and 30 s.
  - No retry on 4xx except 429. Redirects are not followed.
  - Each attempt logs only the status code.
- Deliveries run on their own runner: 4 slots, at most 2 per user. Dead webhooks therefore cannot block other users' exports or emails.
  - A user can have at most 30 deliveries queued or running. A manual share over the limit gets 429 (retryable, `Retry-After: 60`); an automatic delivery over the limit is recorded as a failed, retryable job and never touches the notes pipeline.
  - A queued delivery holds only ids and loads the session when it starts.
  - The 3-pending cap from #8 counts only Notion, Google Docs and email jobs.
- An `SMTP_URL` that cannot be parsed or decoded disables email with a warning; it never stops the server. Query parameters on `SMTP_URL` are ignored.
- SSRF protection:
  - `https` only, no userinfo.
  - DNS is resolved and the request is refused if any resolved address is private, loopback, link-local, metadata, ULA, multicast or a documentation range (IPv4 and IPv6). Mapped, NAT64, 6to4 and Teredo addresses are judged by their embedded IPv4.
  - The connection is pinned to the checked address, so DNS rebinding does not work. No redirects are followed.

## Acceptance criteria
| Criterion | Test |
|---|---|
| Email validation: invalid address, > 20 recipients, `\r\n` in message or subject rejected | `backend/test/share-email.test.ts` ("email validation") |
| Mock sender: subject localised (tr/en), HTML and text match golden files, attachments, transcript only on request | `share-email.test.ts` ("email content", "POST /email"), `backend/test/fixtures/share/*` |
| Rate limits on a fake clock; SMTP failure → `failed` with retryable `EXPORT_FAILED`; credentials never in errors or logs | `share-email.test.ts` ("email limits", "SMTP failures" against a local fake SMTP server), `share-review.test.ts` (STARTTLS required) |
| Signature test vector (fixed secret, timestamp, body → known HMAC) | `backend/test/share-delivery.test.ts` ("webhook signature") |
| SSRF: `http://`, `127.0.0.1`, `169.254.169.254`, `10.x`, IPv6 loopback, a name resolving to a private IP | `backend/test/share-egress.test.ts`, `share-review.test.ts` |
| Fake HTTP server: retries on 5xx and timeout, no retry on 4xx (except 429), final status recorded; `autoSend` once per primary `notes.ready` | `share-delivery.test.ts`, `backend/test/share-jobs.test.ts` ("autoSend") |
| Block Kit golden test with truncation at Slack's limit (limit cited above) | `share-delivery.test.ts`, `fixtures/share/slack-*.json` |
| Recipients, webhook URLs and secrets never logged; no network in `npm test`; `docs/env.example` variables | `backend/test/share-logging.test.ts` (unscrubbed logger; email + Slack + webhook, success and failure), `log.test.ts`, `config.test.ts`; all fakes run on 127.0.0.1 |

## Tests
On Node 22.23.5, `npm ci`, `npm test`, `npm run typecheck` and `npm run build` all pass. `npm audit --omit=dev` reports 0 vulnerabilities.

## Notes
- Nothing was tried against a real SMTP server, Slack workspace or webhook consumer. The STARTTLS upgrade is tested only as far as refusing a server that does not offer it.
- For #11:
  - The transactional provider (SES, Postmark, Resend, …).
  - SPF, DKIM and DMARC.
  - The privacy notice: emailing third parties is personal-data processing, and recipients see each other in `To:`.
  - Abuse: any account can send 50 × 20 emails a day from the server's domain, so signup throttling and reputation need a plan.
- The `/report-misuse` page and the `/app/sessions/<id>` link target come with the frontend and #11.
- Email labels are localised for tr and en only; other languages fall back to English.
- autoSend only goes to destinations whose `lang` is unset or equals the primary notes language. Other languages are sent manually.
- Copy `docs/env.example` to `/.env.example` (the agents may not write that file).

🤖 Generated with [Claude Code](https://claude.com/claude-code)
