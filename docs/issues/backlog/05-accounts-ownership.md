---
number: 05
title: "[auth] Add accounts, session ownership and extension tokens on a real user store"
labels: [enhancement]
assignee: sertugser
priority: P0
depends_on: []
---

> Durum: GitHub issue #5 olarak açıldı ve kapatıldı (2026-12). Bu dosya arşivdir; güncel kaynak GitHub issue'su.

## Why
Everything that leaves the local demo needs a real user: the extension must stream as someone (issue 02), meetings must belong to their owner (past meetings, exports, sharing), and integration tokens (Notion, Google) must be stored per user. Today the server has no auth and relies on the `127.0.0.1` bind and unguessable session ids (ARCHITECTURE §6.2). The web frontend already calls the §13 contract through `ApiAuthService`. This issue implements it, adds ownership, and gives the extension its own short-lived credential. It folds in `docs/issues/auth-backend.md` (parts 1 and 2), which stays as the detailed contract draft.

## Scope (checklist of sub-tasks)
User store (foundation)
- [ ] Choose the database and record it in `docs/DECISIONS.md` §4. Proposal: SQLite. `node:sqlite` needs Node ≥ 22.5 while `engines` still allows Node 20, so either raise `engines` or use `better-sqlite3` (native build). Decide in the PR.
- [ ] Migration runner (numbered SQL files, applied at startup, tested from an empty file). Tables: `users`, `auth_sessions`, `extension_tokens`. `DATABASE_PATH` env (default `./data/minuvo.db`, gitignored). Issue 06 adds the meeting tables on the same runner.

Accounts (ARCHITECTURE §13.1–§13.2, exactly)
- [ ] `POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me` with the bodies, status codes and errors of §13.1. Email trimmed and lower-cased. Same 401 `INVALID_CREDENTIALS` for unknown email and wrong password, with a dummy hash on the unknown path (no timing oracle).
- [ ] Passwords: `crypto.scrypt` (no new dependency) with explicit cost parameters, per-user random salt, constant-time compare.
- [ ] Session cookie: opaque random id stored server-side (hashed), `HttpOnly; SameSite=Lax; Path=/`, idle and absolute expiry, logout invalidates server-side. Cookie name chosen here; `Secure` added when `PUBLIC_BASE_URL` is https (issue 11).
- [ ] Login and signup rate limits (per email and per IP, fixed window, configurable) → 429 with a new code (proposal `RATE_LIMITED`).
- [ ] New `ErrorCode`s via the architect: `EMAIL_TAKEN`, `INVALID_CREDENTIALS`, `RATE_LIMITED`, `UNAUTHENTICATED`, `TOKEN_EXPIRED`.

Session ownership (§13.4)
- [ ] A session belongs to the user who started it (`ownerId` in `session.json` and later in the DB).
- [ ] The user is read from the cookie on each REST call and at the WS upgrade. Other users' sessions → 404 `NOT_FOUND` on REST (ids not revealed); on `/ws` a `session.resume` for someone else's session → `SESSION_NOT_FOUND`. The origin check stays.
- [ ] `AUTH_REQUIRED` env: `false` keeps today's anonymous local mode (tests and the demo keep working), `true` rejects unauthenticated `/api/sessions/*` and `/ws` with 401 / `UNAUTHENTICATED`.
- [ ] Legacy sessions without an owner: hidden from every user when `AUTH_REQUIRED=true`; a CLI script (`npm run sessions:claim -w backend -- <email>`) assigns them. Document it.

Extension credential (needed by issue 02)
- [ ] `POST /api/extension/token` (called with the web session cookie) → `{token, expiresAt}`: opaque random, default TTL 12 h, only its SHA-256 hash stored.
- [ ] Pairing fallback when no cookie is available: `POST /api/extension/pair` → 6-character code + polling id; the logged-in user enters the code at `/app/pair` (frontend task, separate); the extension polls `GET /api/extension/pair/:id`. Codes expire after 5 min, single use, 5 failed attempts lock the pairing.
- [ ] `DELETE /api/extension/token`. Web logout revokes all extension tokens of that user.
- [ ] WS: first text message `auth {token}` (version-independent, like `ping`) before `session.start`. An extension origin without it → fatal `UNAUTHENTICATED`; expired → `TOKEN_EXPIRED`. Tokens never go in the URL.

## Out of scope
- Password reset, email verification, profile editing, social login, 2FA, roles or teams.
- Account deletion and data export (issue 06). HTTPS and hosting (issue 11).
- Migrating the browser mock accounts (demo data). Any `frontend/` change.

## Acceptance criteria
- [ ] Status-code matrix for the four auth endpoints, including 400/409/401/429, matches §13.1 exactly.
- [ ] Hashing tests: correct password verifies, wrong fails, two hashes of one password differ; cost parameters asserted.
- [ ] Rate-limit tests on a fake clock; a successful login resets the per-email counter.
- [ ] Two-user tests: the owner can read and stream; the other user gets 404 on REST and is rejected on `/ws`; `AUTH_REQUIRED=false` keeps today's behaviour (existing `tests/` pass unchanged).
- [ ] Extension token tests: issue, expiry (fake clock), revocation, logout-revokes-all; pairing: wrong, expired, reused code and lockout.
- [ ] Log-capture test: passwords, hashes, cookie values, tokens and pairing codes never appear in logs or errors; `backend/src/log.ts` redaction covers them.
- [ ] Migrations apply on an empty DB and are idempotent on restart. Tests use a temp or in-memory DB.
- [ ] `docs/ARCHITECTURE.md` §13 updated (open points 1–5 answered) and `docs/env.example` gets `DATABASE_PATH`, `AUTH_REQUIRED`, `SESSION_COOKIE_TTL_MS`, `EXTENSION_TOKEN_TTL_MS`, `LOGIN_RATE_LIMIT_*`. DECISIONS §4 lines for any new dependency.
- [ ] The frontend works unchanged with `VITE_AUTH_MODE=api` against this API (a check, not frontend work). `npm test` and `npm run typecheck` green, no network.

## Technical notes
- Cookies from an extension's offscreen document are fragile (SameSite, third-party cookie rules), which is why the extension uses a bearer token in the first WS message instead.
- Keep auth in a small `backend/src/auth/` module with a `UserStore` interface, so tests can use an in-memory implementation.

## References
- `docs/ARCHITECTURE.md` §6.1, §6.2, §9.4, §13
- `docs/issues/auth-backend.md`
- https://nodejs.org/api/crypto.html#cryptoscryptpassword-salt-keylen-options-callback
- https://nodejs.org/api/sqlite.html
- https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html
- https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html
- https://developer.chrome.com/docs/extensions/reference/api/storage
