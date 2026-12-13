---
number: 11
title: "[ops] Prepare for going online: HTTPS, scaling, limits, privacy and cost monitoring"
labels: [enhancement, help wanted]
assignee: none
priority: P2
depends_on: [05]
---

> Durum: GitHub issue #11 olarak açıldı ve kapatıldı (2026-12). Bu dosya arşivdir; güncel kaynak GitHub issue'su.

## Why
Minuvo runs locally today (`127.0.0.1`, plain HTTP, one process, files on disk). Putting it online with real users' meetings needs secure transport, protection against abuse and runaway API cost, a deployment that keeps WebSocket sessions working, and a clear privacy position under KVKK and GDPR. Nice-to-have for the demo; required before a public launch. No owner yet.

## Scope (checklist of sub-tasks)
Transport and security
- [ ] HTTPS behind a reverse proxy with WebSocket upgrade support and long idle timeouts (≥ 60 s, heartbeat-compatible). `PUBLIC_BASE_URL` env; `Secure` on the session cookie when it is https (issue 05).
- [ ] `ALLOWED_ORIGINS` for the production web origin and the published extension id. Security headers (CSP, `X-Content-Type-Options`, `Referrer-Policy`, HSTS) on static and API responses.
- [ ] Secrets only in the host's secret store or `.env` on the server; a startup check refuses to run with `MOCK_MODE` or `AUTH_REQUIRED=false` when `NODE_ENV=production`.

Scaling and limits
- [ ] Decide single instance vs several. If several: sticky sessions for `/ws` and `session.resume`, a shared DB (SQLite → Postgres decision in DECISIONS), and in-memory state (rate limits, jobs) moved to a shared store. Record the decision.
- [ ] Per-user limits: concurrent sessions, meeting minutes per day, WS connections per IP; global `SESSION_LIMIT` already exists (§9.1).
- [ ] Graceful deploy: drain on SIGTERM keeps today's behaviour (§8 "Server shutdown").

Cost and observability
- [ ] Per-session usage record: STT minutes, translation and notes tokens (already logged, §12.10), stored per user.
- [ ] `DAILY_COST_LIMIT_USD`: when the estimate passes the limit, new sessions are refused with a clear error and an alert is logged; running sessions continue.
- [ ] Metrics without personal data: sessions, `pipelineMs` p50/p95, STT reconnects, error codes. Health endpoint for the platform's checks.
- [ ] DB backups and a tested restore.

Privacy (KVKK / GDPR)
- [ ] Privacy notice and terms (text reviewed by the user or a lawyer, not by the team): what is processed (voice in transit, transcripts, names, emails), purposes, retention defaults (issue 06), sub-processors (Soniox, Anthropic, email provider, Notion, Google), data location and international transfer.
- [ ] Check the providers' data-retention and training settings for API traffic and record them in DECISIONS.
- [ ] SPF, DKIM, DMARC for the email domain (issue 09).

## Out of scope
- Choosing a specific cloud vendor without the user's approval (it costs money).
- Desktop app packaging, Chrome Web Store / Marketplace submissions.
- Legal sign-off (the user arranges it).

## Acceptance criteria
- [ ] A deployment document (`docs/DEPLOY.md`) describes the topology, env vars, TLS, WS proxy settings, backups and rollback.
- [ ] Tests: production startup check refuses unsafe flags; cookie gets `Secure` when `PUBLIC_BASE_URL` is https; per-user limits and the daily cost guard on a fake clock with counting fake services.
- [ ] Load check (manual, mock mode): N concurrent sessions with resume after a proxy restart; numbers recorded in the PR.
- [ ] DECISIONS entries: hosting, scaling choice, provider retention settings. `docs/env.example`: `PUBLIC_BASE_URL`, `DAILY_COST_LIMIT_USD`, per-user limit vars.
- [ ] Any paid hosting is approved by the user before it is created.

## Technical notes
- Listener links and multi-node fan-out (possible follow-up to issue 10) would need pub/sub; keep that in mind when choosing the scaling model.

## References
- `docs/ARCHITECTURE.md` §6.1, §8, §9.1, §12.10, §13.2
- https://cheatsheetseries.owasp.org/cheatsheets/HTTP_Headers_Cheat_Sheet.html
- https://www.kvkk.gov.tr/
- https://gdpr.eu/
- Issues 05, 06, 09
