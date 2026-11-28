# Issue draft: Backend accounts (signup, login, logout, me)

Status: **DRAFT. Not posted.** Posting to GitHub needs the user's approval of this text first.
Source of truth for the contract: `docs/ARCHITECTURE.md` §13.

## Title

Backend: add user accounts (signup, login, logout, me) with a session cookie

## Why

- Minuvo (the web app) needs real accounts. The frontend currently uses an in-browser mock (accounts in `localStorage`).
  The mock is demo only and is not secure.
- First use: a live demo to a teacher, where sign up and log in are shown in front of them. It runs locally (`npm start`).
- Then: the app goes online. Real accounts must exist first, and sessions must belong to the user who started them
  (part 2 below).

## Endpoints

| Method + path | Request body | Success | Errors |
|---|---|---|---|
| `POST /api/auth/signup` | `{name, email, password}` | 201 `{user:{id,name,email}}` + session cookie | 400 `INVALID_MESSAGE`, 409 `EMAIL_TAKEN` |
| `POST /api/auth/login` | `{email, password}` | 200 `{user}` + session cookie | 401 `INVALID_CREDENTIALS` |
| `POST /api/auth/logout` | none | 204, clears the cookie | none defined |
| `GET /api/auth/me` | none (cookie) | 200 `{user}` | 401 |

Error bodies use `ApiErrorResponse`. The session cookie has the attributes `HttpOnly; SameSite=Lax; Path=/`.
The full contract is in `docs/ARCHITECTURE.md` §13.

## Part 1: acceptance criteria

Contract and validation
- [ ] Paths, bodies, status codes and error codes match `docs/ARCHITECTURE.md` §13.1 exactly.
- [ ] `EMAIL_TAKEN` and `INVALID_CREDENTIALS` are added to `ErrorCode` in `shared/` (architect coordinates this change).
- [ ] Signup: name required, valid email, password at least 8 characters. Otherwise 400 `INVALID_MESSAGE`.
- [ ] Email is trimmed and lower-cased on signup and on login. `" Ana@Example.com "` and `"ana@example.com"` are the same account.
- [ ] Duplicate email on signup → 409 `EMAIL_TAKEN`.
- [ ] Login with an unknown email and login with a wrong password return the same 401 `INVALID_CREDENTIALS` response. The
      unknown-email path also runs a hash, so timing does not reveal which emails exist.

Password storage
- [ ] Passwords are hashed with a slow, salted hash: `crypto.scrypt` from Node's standard library (preferred, no new
      dependency) or argon2. Cost parameters are set explicitly in code and covered by tests.
- [ ] Each account has its own random salt. Verification uses a constant-time comparison.
- [ ] No plain password is stored, returned, or logged. The API never returns the password or the hash.
- [ ] If argon2 is chosen, its dependency gets one line in `docs/DECISIONS.md` (CLAUDE.md rule).

Logs and secrets
- [ ] Passwords, password hashes and session cookie values never appear in logs, error messages or debug output.
- [ ] A test captures the logs during signup and login and checks that the password string does not appear.
- [ ] Log redaction (`backend/src/log.ts`) covers the password and cookie fields.

Rate limiting
- [ ] Login is rate limited, for example per email and per client IP, with a fixed window. Limits are configurable.
- [ ] Over the limit → 429. The error code is agreed with the architect (proposal: `RATE_LIMITED`, added to `ErrorCode`).
- [ ] A successful login resets the counter for that email. Tests use a fake clock.
- [ ] The team decides whether signup gets the same limit (recommended).

Session cookie
- [ ] Cookie value is an opaque random id stored on the server. Logout invalidates it on the server, not only in the browser.
- [ ] Attributes `HttpOnly; SameSite=Lax; Path=/`. Adding `Secure` for HTTPS is decided and documented before going online.

Tests and quality
- [ ] Each module has tests. Status code matrix for all four endpoints, including the errors above.
- [ ] Hashing tests: correct password verifies, wrong password fails, two hashes of the same password differ.
- [ ] `npm test` and `npm run typecheck` are green. No network and no `.env` needed (CLAUDE.md).
- [ ] The frontend works unchanged with `VITE_AUTH_MODE=api` against this API. Verifying that is a check, not frontend work.

## Part 2: sessions belong to their owner (separate item, after part 1 is merged)

- [ ] A session belongs to the user who started it.
- [ ] `/api/sessions/*` and `/ws` reject requests from any other user. The user is read from the session cookie at the WS
      upgrade and on each REST call. The existing origin check still applies.
- [ ] Rejection status and error code: proposal 404 `NOT_FOUND` on REST, so other users' session ids are not revealed. The
      WS path is agreed with the architect.
- [ ] Tests with two users: owner can read and stream, other user is rejected on REST and on `/ws`.
- [ ] Decide what happens to sessions created before this change (they have no owner).

## Open points for the backend team

1. Cookie name, and `Secure` for HTTPS.
2. Error code for the 401 on `GET /api/auth/me` (§8 assigns none).
3. Where users are stored. `docs/ARCHITECTURE.md` §9.4 has no database today. Propose the store in the PR and add a line to
   `docs/DECISIONS.md`.
4. Rate limit thresholds and window.

## Out of scope

- Password reset, email verification, account deletion, profile editing.
- Social login, third-party auth providers, 2FA, roles or teams.
- Past meetings list and any other frontend screen work.
- HTTPS setup, hosting and deployment (separate issue).
- Moving the browser mock accounts to the server. They are demo data and are not migrated.
- Changes to `frontend/`.
