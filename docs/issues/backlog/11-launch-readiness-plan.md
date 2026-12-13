# Issue #11 plan: going online (HTTPS, limits, usage and cost, metrics, backups, privacy)

> Durum: GitHub issue #11'in planı; issue olarak açıldı ve kapatıldı (2026-12). Bu dosya arşivdir; güncel kaynak GitHub issue'su.

Contract: `docs/ARCHITECTURE.md` §21. Decisions: `docs/DECISIONS.md` §9. Operations: `docs/DEPLOY.md`. Privacy draft:
`docs/PRIVACY-DRAFT.md`. Shared types (done by the architect, `shared/src/protocol.ts`): error codes
`USAGE_LIMIT_REACHED`, `CAPACITY_REACHED`; `TranslateOptions.onUsage`; `LivenessResponse`, `ReadinessResponse`,
`MetricsResponse`, `MetricsErrorCounts`; `AccountUsageRecord` and the optional `AccountExportFile.usage`.

Roles: **sec** (backend developer 1), **ops** (backend developer 2), **qa**. File ownership below is **exclusive**
for the duration of the issue: never edit a file owned by another role; message its owner. A file not listed is not
to be changed; ask the lead first. Every task ends with `npm test` and `npm run typecheck` green, no `.env`, no network.
Small commits, no `git push`. Record the test baseline (files / tests) before S1 and O1 start. **No new npm
dependency** (if one seems necessary, ask the architect first; CLAUDE.md DECISIONS rule).

Out of scope: creating any paid server, domain, email or storage account (user approval, DECISIONS §9.3/§9.10);
Chrome Web Store packaging; legal sign-off of the privacy text.

## Seams (what crosses between sec and ops)

| Artefact | Owner | Consumer | Available after |
|---|---|---|---|
| All new `AppConfig` fields of ARCHITECTURE §21.15 (`production`, `trustProxy`, `sessionLimit`, `userSessionLimit`, `userDailyMinutes`, `wsConnectionsPerIp`, `pairingRateLimitIpMax`, `dailyCostLimitUsd`, `metricsToken`, `backupDir`, `backupKeep`) with parsing + range checks | sec | ops | **S1 first commit** (before the production check itself) |
| `backend/src/metrics/types.ts`: `MetricsSource`, `HealthProbe`, `MetricsSink` (verbatim §21.9) | ops | sec (health routes, tests with fakes) | **O1 first commit** |
| `AppContext.metrics`, `AppContext.health` | ops | sec | O1 |
| `clientIp(req, trustProxy)`, `ipLimitKey(ip)` (`http/client-ip.ts`, re-exported by `http/auth.ts`) | sec | ops (`ws/gateway.ts`) | S2 |
| `buildSecurityHeaders(config)`, `setHeaders(res, headers)` (`http/security-headers.ts`); `createStaticHandler(dir, { htmlHeaders, assetHeaders })` | sec | ops (`app.ts`) | S3 |
| `AuthSettings.pairingRateLimitIpMax?` (optional, default 10), `AuthService.startPairing(ip)` | sec | ops (`app.ts` passes the config value) | S4 |
| `UsageLedger` (`usage/ledger.ts`) | ops | ops only | O2 |

Migration numbers are fixed: **`006_usage.sql` = ops**, **`007_search_scope.sql` = sec**. Never edit an applied migration.

## File ownership

**sec** owns (new or changed):
- `backend/src/config.ts`, `backend/src/production-check.ts` (new), `backend/src/log.ts`
- `backend/src/http/client-ip.ts` (new), `backend/src/http/auth.ts`, `backend/src/http/security-headers.ts` (new),
  `backend/src/http/static.ts`, `backend/src/http/routes/health.ts`, `backend/src/http/routes/auth.ts`,
  `backend/src/http/routes/extension.ts`
- `backend/src/auth/service.ts`
- `backend/src/db/migrations/007_search_scope.sql` (new), `backend/src/db/search-docs.ts`,
  `backend/src/meetings/sqlite-repository.ts`, `backend/src/storage/claim.ts`
- Tests: `backend/test/config.test.ts`, `backend/test/production-check.test.ts`, `backend/test/http-auth-cookie.test.ts`,
  `backend/test/client-ip.test.ts`, `backend/test/log.test.ts`, `backend/test/security-headers.test.ts`,
  `backend/test/http-static.test.ts` (new or the existing static test), `backend/test/auth-service.test.ts`,
  `backend/test/http-extension.test.ts`, `backend/test/http-health.test.ts`, `backend/test/db-migrations-search-scope.test.ts`,
  `backend/test/meetings-repository.test.ts`, `backend/test/storage-claim.test.ts`

**ops** owns (new or changed):
- `backend/src/app.ts`, `backend/src/context.ts`, `backend/src/main.ts`
- `backend/src/metrics/types.ts`, `backend/src/metrics/registry.ts` (new)
- `backend/src/usage/prices.ts`, `backend/src/usage/ledger.ts` (new), `backend/src/db/migrations/006_usage.sql` (new)
- `backend/src/session/session-manager.ts`, `backend/src/session/session.ts`, `backend/src/session/translation-queue.ts`,
  `backend/src/session/notes-call.ts`, `backend/src/session/stt-supervisor.ts`
- `backend/src/ws/gateway.ts`
- `backend/src/meetings/account.ts` (usage in the account export)
- `backend/src/db/backup.ts`, `backend/src/cli/db-backup.ts`, `backend/src/cli/db-verify.ts` (new),
  `backend/package.json` (scripts `db:backup`, `db:verify` only)
- Tests: `backend/test/metrics-registry.test.ts`, `backend/test/usage-ledger.test.ts`, `backend/test/db-migrations-usage.test.ts`,
  `backend/test/session-limits.test.ts`, `backend/test/cost-guard.test.ts`, `backend/test/usage-recording.test.ts`,
  `backend/test/ws-limits.test.ts`, `backend/test/app-drain.test.ts`, `backend/test/db-backup.test.ts`,
  `backend/test/http-account.test.ts`, `backend/test/ws-gateway.test.ts` (only the `SESSION_LIMIT_REACHED` case if the
  message changes)
- **Existing backend tests that break only because `clientIp` gained a parameter or `MAX_CONCURRENT_SESSIONS` became
  config**: the owner of the changed production file fixes them and lists them in the task report.

**qa** owns `tests/**` (incl. new `tests/scripts/`).

**architect** owns `shared/**`, `docs/**`. The lead copies the new block of `docs/env.example` to `/.env.example`.

## sec tasks

| # | Goal | Files | Acceptance | Needs |
|---|---|---|---|---|
| S1 | Config fields + production check + cookie tests | `config.ts` (**first commit: every §21.15 field, parsed with ranges and defaults**), `production-check.ts`, tests `config.test.ts`, `production-check.test.ts`, `http-auth-cookie.test.ts` | Each field: default, range errors name the variable only; `DAILY_COST_LIMIT_USD` format rule; `METRICS_TOKEN` < 32 chars → `ConfigError`; `TRUST_PROXY` IP/CIDR/`loopback` parsing. Production: each rule P1–P13 alone fails with its variable name and never the value; W1–W6 returned as warnings; a full safe env passes; the same unsafe flags without `NODE_ENV=production` pass; `REQUIRE_CONSENT` defaults to true in production with `HOST=127.0.0.1`. Cookie: https base URL → `Secure` on login, signup, logout and account delete; http/unset → none | — |
| S2 | Trusted proxies, client IP, log redaction | `http/client-ip.ts`, `http/auth.ts` (re-export, new signature), `routes/auth.ts` (callers), `log.ts`, tests `client-ip.test.ts`, `log.test.ts` | §21.4 cases: spoofed left entries ignored, two trusted hops, untrusted peer with XFF → peer, malformed entry → peer, mapped IPv4, IPv6 `/64` key, missing remote address → `unknown`; login rate limit keyed by the forwarded IP behind a trusted proxy (route test); log keys `ip`, `ips`, `clientIp`, `remoteAddress`, `xForwardedFor` redacted | S1 |
| S3 | Security headers + static | `http/security-headers.ts`, `http/static.ts`, tests `security-headers.test.ts`, `http-static.test.ts` | Exact values of the three sets for https and http `PUBLIC_BASE_URL` (HSTS and `upgrade-insecure-requests` only with https; `wss://host` in `connect-src`); static: `.html` gets the html set (also the SPA fallback `index.html`), `/assets/*` and other files the asset set; existing cache headers unchanged | S1 |
| S4 | Pairing limits | `auth/service.ts`, `routes/extension.ts`, tests `auth-service.test.ts`, `http-extension.test.ts` | 11th `POST /api/extension/pair` from one IP in 15 min → 429 `RATE_LIMITED` + `Retry-After`; other IP unaffected; window reset on a fake clock; pending cap 2000 → 429 with `retryAfterMs 60000` after pruning expired ones; capacity `warn` at most once per minute; no IP or code in logs; existing pairing tests unchanged | S2 |
| S5 | `/healthz`, `/readyz`, `/api/metrics` | `routes/health.ts`, test `http-health.test.ts` (fake `HealthProbe` + `MetricsSource` in a minimal context) | §21.10: liveness always 200; readiness 503 when draining or DB fails, body exactly `ReadinessResponse`; metrics: Bearer token compare (wrong/missing → 404), no token → loopback peer without XFF/`Forwarded` only (else 404); `Cache-Control: no-store`; `HEAD` works; `/api/health` unchanged | S1, O1 (types) |
| S6 | FTS owner scope (fixes §20.14 limit) | `migrations/007_search_scope.sql`, `db/search-docs.ts`, `meetings/sqlite-repository.ts`, `storage/claim.ts`, tests `db-migrations-search-scope.test.ts`, `meetings-repository.test.ts`, `storage-claim.test.ts` | §21.13: migration on a DB with docs of two users + ownerless keeps every existing search test result per scope; new docs get the owner token; FTS-only helper proves user A never matches user B's docs; `includeOwnerless` matches `anon`; empty scope returns no rows without a query; claim re-tokens the claimed sessions' docs in the same transaction; `integrity-check` ok | — |

## ops tasks

| # | Goal | Files | Acceptance | Needs |
|---|---|---|---|---|
| O1 | Metrics seam + registry | `metrics/types.ts` (**verbatim §21.9, first commit**), `metrics/registry.ts`, `context.ts` (`metrics`, `health`), test `metrics-registry.test.ts` | Counters and gauges per `MetricsResponse`; pipeline ring of 2048 with p50/p95 equal to `Session.logStats`' pick rule; window wraps; event-loop delay reported (null before the first sample); snapshot JSON contains no UUID-shaped string or `@` after hooks with ids were called | — |
| O2 | Usage schema, prices, ledger | `migrations/006_usage.sql`, `usage/prices.ts`, `usage/ledger.ts`, tests `usage-ledger.test.ts`, `db-migrations-usage.test.ts` | §21.7: three tables; flush writes one transaction; cost formula incl. carried remainders; unknown model → most expensive price + one `warn`; mock mode → 0; token estimate sets the flag; midnight split on a fake clock; restart keeps today's totals; account deletion nulls `usage_sessions.user_id` and cascades `usage_user_days`; meeting deletion keeps rows; prune at 400 days; `recordsOf` oldest first; 80 % `warn` and 100 % `error` alerts once per UTC day | S1 |
| O3 | Pipeline: recording, limits, cost guard, export | `session/session.ts`, `translation-queue.ts`, `notes-call.ts`, `stt-supervisor.ts`, `session-manager.ts`, `meetings/account.ts`, tests `usage-recording.test.ts`, `session-limits.test.ts`, `cost-guard.test.ts`, `http-account.test.ts` | Write points of §21.7 (audio per frame, translation with `onUsage` and with the estimate, every notes kind incl. after end and on restored sessions); limits of §21.6 in the stated order with the exact codes, messages, `retryable`, `retryAfterMs` to UTC midnight; resume never refused; §21.8 tests on a fake clock with counting fake services (running session keeps getting `translation.final` after the limit; one `error` line for many refusals; next day admits); metrics hooks called; account export contains `usage`; end-of-session log gains `sttAudioMs`, `translationTokens`, `costUsd` | O1, O2 |
| O4 | Gateway + app/main wiring, drain | `ws/gateway.ts`, `app.ts`, `main.ts`, tests `ws-limits.test.ts`, `app-drain.test.ts` | `setHeaders(res, sets.api)` on every response, static handler with html/asset sets; per-IP WS limit (429 at upgrade, released on close, `ipLimitKey`, behind a trusted proxy keyed by the forwarded IP); draining: `/readyz` 503 and upgrades 503 after `beginDrain()`, then today's `close()` + `ledger.close()`; `CreateAppOptions.usageClock` and `usagePrices` (tests only, never env); `AuthSettings.pairingRateLimitIpMax` from config; startup logs production warnings once; existing shutdown tests unchanged | O3, S2, S3, S4 |
| O5 | Backup and verify CLIs | `db/backup.ts`, `cli/db-backup.ts`, `cli/db-verify.ts`, `backend/package.json` (2 scripts), test `db-backup.test.ts` | §21.14: copy taken while a second connection writes contains every committed row; temp name until verified; `chmod 600`; keeps exactly `BACKUP_KEEP` newest matching files and never touches other files; corrupt copy → verify exit 1; output lines contain no data; works on a DB at any schema version ≥ 001 | S1 |

## qa tasks

| # | Goal | Files | Acceptance | Needs |
|---|---|---|---|---|
| Q1 | Production start + headers + cookie, black box | `tests/test/production-config.test.ts`, `tests/test/security-headers.test.ts` | `createApp` with `NODE_ENV=production` refuses each unsafe flag (`MOCK_MODE=true`, `AUTH_REQUIRED=false`, http `PUBLIC_BASE_URL`, missing `TRUST_PROXY`/`DAILY_COST_LIMIT_USD`, `LOG_LEVEL=debug`) with the variable name in the error and starts with a full safe env (dummy key strings + injected mock services); headers on `/`, `/assets/*`, a JSON route, an error, a download; login cookie `Secure` with https base URL | S1, S3, O4 |
| Q2 | Limits and cost guard end to end | `tests/test/limits.test.ts`, `tests/test/cost-guard.test.ts` (fake clock via `usageClock`, counting fake services, `usagePrices`) | Two users: per-user running limit, server limit, daily minutes (`USAGE_LIMIT_REACHED` with `retryAfterMs`), resume after the limit still works; cost guard refuses new sessions with `CAPACITY_REACHED` while a running one continues; next UTC day admits; per-IP WS limit (429) through a trusted-proxy header; pairing 429 | O3, O4, S4 |
| Q3 | Health, metrics, backup drill | `tests/test/health-metrics.test.ts`, `tests/test/backup-restore.test.ts` | `/healthz`, `/readyz` (503 during `close()`), `/api/metrics` loopback vs proxied request; after a mock meeting the metrics JSON has sessions, `pipelineMs` p50/p95, no UUID/`@`/segment text; drill: mock meeting → `db:backup` → `db:verify` → new app on the backup file serves the same list, search hit and transcript | S5, O4, O5 |
| Q4 | Load check script + CSP browser check (manual, not in `npm test`) | `tests/scripts/load-check.ts`, `tests/scripts/tcp-proxy.ts`, `tests/e2e/csp.e2e.ts` | DEPLOY.md §10: N = 10/25/50 sessions, proxy restart, resume table printed (started, refused, resumed, resume p50/p95, `pipelineMs` p50/p95, finals before/after, RSS, event-loop p95, errors); runs against the built-in proxy and a real local proxy (`--url`). CSP: production build + backend headers, headless Chromium at 390 px and 1440 px on `/`, `/login`, a mock meeting, past meetings: zero CSP violations. Numbers go into the PR description | O4, S3 |

## Optional tasks (other roles; only if the lead schedules them)

| # | Role | Goal | Files | Why |
|---|---|---|---|---|
| F1 | frontend | Copy for `USAGE_LIMIT_REACHED` and `CAPACITY_REACHED` ("Daily meeting time used up, resets at 00:00 UTC" / "Minuvo is at today's capacity…", no retry button) and a server-busy variant of `SESSION_LIMIT_REACHED` when `retryable` is true | `frontend/src/copy/messages.ts`, `frontend/test/messages.test.ts` | Without it the new codes show the generic "Check your connection and try again" with a Retry button, which is wrong for both. Same need in the extension panel (integration role) |
| SP1 | speech | Report translation token usage through `TranslateOptions.onUsage` (Claude: `usage` of the final message; mock: deterministic numbers) | `speech/src/translate/*`, speech tests | Exact translation tokens in usage records; without it the backend's estimate is used (flagged `translation_estimated`) |

## Order
S1 (first commit) and O1 (first commit) start in parallel → S2, S3, S6, O2, O5 in parallel → S4, S5, O3 → O4 → Q1–Q4.
QA can write Q4's proxy and client harness from the start against today's server.
