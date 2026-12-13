---
number: 09
title: "[export] Share meeting notes by email, Slack and signed webhooks"
labels: [enhancement]
assignee: SercanFurkan
priority: P2
depends_on: [05, 07, 08]
---

> Durum: GitHub issue #9 olarak açıldı ve kapatıldı (2026-12). Bu dosya arşivdir; güncel kaynak GitHub issue'su.

## Why
After a meeting the usual next step is "send the notes to everyone" or "post the decisions in our channel". The owner should do this from Minuvo in the chosen language, without copy-pasting, and teams should be able to plug Minuvo into their own tools (Zapier, n8n, internal systems) through a webhook.

## Scope (checklist of sub-tasks)
Email
- [ ] `POST /api/sessions/:id/email {to: string[], lang, include: ('notes'|'transcript')[], message?}` → 202 `{jobId}` (job API from issue 08).
- [ ] Recipients entered by the owner (optionally prefilled from calendar attendees once issue 03 phase D exists), at most 20, validated and de-duplicated. Never taken from page-scraped names.
- [ ] Content from issue 07's doc model: HTML body plus plain-text alternative; attachments `notes-<lang>.md` and an optional PDF; the transcript only when requested; footer "Sent by <owner> using Minuvo", the consent notice version (issue 03) and a misuse-report link.
- [ ] `EmailSender` interface with an SMTP implementation (proposal `nodemailer`, DECISIONS line) and a mock. The transactional provider (SES, Postmark, Resend, …) is chosen with the deployment (issue 11).
- [ ] Limits: per user 10/h and 50/day (configurable), at most 3 sends per session. A send log keeps hashed recipients, time and status, never bodies.

Slack and webhooks
- [ ] Destinations per user: `POST/GET/DELETE /api/destinations` with `{kind: "slack_webhook" | "webhook", name, url, events: ["notes.ready"], lang?, autoSend}`. URLs stored encrypted (issue 08 key) and returned masked.
- [ ] Delivery automatically on the primary `notes.ready` when `autoSend` is set, or manually with `POST /api/sessions/:id/share {destinationId}`.
- [ ] Slack incoming webhook with Block Kit: title, overview, decisions, action items (owner, task, due), "Open in Minuvo" link. No full transcript.
- [ ] Generic webhook: JSON `{event, sessionId, notes: MeetingNotes, speakers?, links}` with `X-Minuvo-Timestamp` and `X-Minuvo-Signature: sha256=<HMAC(secret, timestamp + "." + body)>`; the per-destination secret is shown once. Verification guide with a Node snippet in `docs/`.
- [ ] Delivery policy: 5 s timeout, 3 retries (1 s, 5 s, 30 s), no retry on 4xx except 429, per-attempt log (status code only).
- [ ] SSRF protection: `https` only, resolve DNS and block private, loopback, link-local and metadata ranges (IPv4 and IPv6), no redirects followed.

## Out of scope
- Inbound email, mailing lists, tracking pixels (explicitly not wanted).
- A Slack app with OAuth or slash commands; Microsoft Teams channel posts (possible follow-up via Teams Workflows).

## Acceptance criteria
- [ ] Email validation tests: invalid address, > 20 recipients, header injection (`\r\n` in message or subject) rejected.
- [ ] Mock sender test: subject localised (tr/en), HTML and text parts match golden files, attachments present, transcript absent unless requested.
- [ ] Rate-limit tests on a fake clock. SMTP failure → job `failed` with retryable `EXPORT_FAILED`; credentials never in errors or logs (log-capture test).
- [ ] Signature test vector (fixed secret, timestamp, body → known HMAC).
- [ ] SSRF tests: `http://`, `127.0.0.1`, `169.254.169.254`, `10.x`, IPv6 loopback and a name resolving to a private IP are rejected.
- [ ] Fake HTTP server test: retries on 5xx and timeout, no retry on 4xx (except 429), final status recorded; `autoSend` fires once per primary `notes.ready`.
- [ ] Block Kit golden test including truncation at Slack's block text limit (check the current limit and cite it in the PR).
- [ ] Recipient addresses, webhook URLs and secrets never logged in plain text. No network in `npm test`. `docs/env.example`: `SMTP_URL`, `EMAIL_FROM`, `EMAIL_RATE_LIMIT_PER_HOUR`, `EMAIL_RATE_LIMIT_PER_DAY`.

## Technical notes
- Deliverability needs SPF, DKIM and DMARC on the sending domain (issue 11).
- Emailing third parties is personal-data processing; the privacy notice (issue 11) must cover it.
- Webhook consumers can reuse the `MeetingNotes` types from `@p01/shared`.

## References
- https://nodemailer.com/
- https://www.rfc-editor.org/rfc/rfc5322
- https://api.slack.com/messaging/webhooks
- https://api.slack.com/block-kit
- https://owasp.org/www-community/attacks/Server_Side_Request_Forgery
- Issues 03, 05, 07, 08, 11
