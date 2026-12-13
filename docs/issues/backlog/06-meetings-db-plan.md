# Issue #6 plan: meetings on the database, past meetings, search, deletion

> Durum: GitHub issue #6'nın planı; issue olarak açıldı ve kapatıldı (2026-12). Bu dosya arşivdir; güncel kaynak GitHub issue'su.

Contract: `docs/ARCHITECTURE.md` §20. Decisions: `docs/DECISIONS.md` §8. Shared types (done by the architect):
`SessionListItem`, `SessionListResponse`, `SearchHit`, `SearchHitKind`, `SearchNotesField`, `SearchResponse`,
`SessionTitleRequest`, `SessionTitleResponse`, `AccountDeleteRequest`, `AccountExportFile`, `AccountExportSession`,
the limit constants, and the optional `SessionInfoResponse.title` in `shared/src/protocol.ts` (section 8).

Roles: **db** (backend developer 1), **api** (backend developer 2), **qa**. File ownership below is **exclusive**
for the duration of the issue: never edit a file owned by another role; message its owner instead. A file not listed
is not to be changed; if you need one, ask the lead first. Every task ends with `npm test` and `npm run typecheck`
green, no `.env`, no network. Small commits; no `git push`. Baseline before the issue: 144 test files / 2404 tests green.

## Seam (what crosses between db and api)

| Artefact | Owner | Consumer | Available after |
|---|---|---|---|
| `backend/src/meetings/repository.ts`: `MeetingRepository`, `OwnerScope`, `SessionListQuery`, `SearchQuery`, `SearchRow`, `SessionMeta`, cursors (copied **verbatim** from ARCHITECTURE §20.6) | db | api (routes, deletion, account, retention; tests against its own fake) | DB1 (first commit of DB1, before the rest of DB1) |
| `backend/src/meetings/search-text.ts`: `foldForSearch`, `foldWithOffsets`, `searchTokens`, `toFtsQuery` (§20.4) | db | api (query parsing, snippets) | DB1 |
| `backend/src/storage/factory.ts`: `createSessionStorage`, `SessionStorage`, `ImportReport` (§20.6) | db | api (`app.ts`) | DB5 |
| `AppConfig.storageBackend`, `AppConfig.sessionRetentionDays` (§20.14) | api | db (factory) | API1 |
| `SessionManager.loadedIds()`, `SessionManager.forget(id)` (§20.6, §20.11) | api | api only | API3 |

The `SessionStore` interface itself (§20.5) is owned by db; the pipeline files that import it (`session.ts`,
`session-manager.ts`, `context.ts`) keep their `import type { SessionStore }` unchanged.

## File ownership

**db** owns (new or changed):
- `backend/src/db/database.ts`, `backend/src/db/node-sqlite.d.ts`, `backend/src/db/migrations/004_meetings.sql`,
  `backend/src/db/migrations/005_search.sql`
- `backend/src/meetings/repository.ts`, `backend/src/meetings/search-text.ts`, `backend/src/meetings/sqlite-repository.ts`
- `backend/src/storage/session-store.ts`, `backend/src/storage/restore.ts`, `backend/src/storage/db-session-store.ts`,
  `backend/src/storage/importer.ts`, `backend/src/storage/factory.ts`, `backend/src/storage/claim.ts`,
  `backend/src/storage/legacy.ts` (only if needed)
- `backend/src/cli/data-import.ts`, `backend/src/cli/sessions-claim.ts`, `backend/package.json` (script `data:import` only)
- Tests: `backend/test/helpers/fakes.ts`, `backend/test/helpers/store-backends.ts`, `backend/test/session-store.test.ts`,
  `backend/test/storage-v2.test.ts`, `backend/test/storage-speakers.test.ts`, `backend/test/db-migrations.test.ts`,
  `backend/test/db-migrations-meetings.test.ts`, `backend/test/meetings-search-text.test.ts`,
  `backend/test/storage-db.test.ts`, `backend/test/meetings-repository.test.ts`, `backend/test/storage-importer.test.ts`,
  `backend/test/storage-claim.test.ts`, `backend/test/storage-factory.test.ts`, `backend/test/fixtures/legacy-v2/**`

**api** owns (new or changed):
- `backend/src/config.ts`, `backend/src/log.ts`, `backend/src/app.ts`, `backend/src/context.ts`
- `backend/src/meetings/params.ts`, `backend/src/meetings/title.ts`, `backend/src/meetings/snippet.ts`,
  `backend/src/meetings/deletion.ts`, `backend/src/meetings/account.ts`, `backend/src/meetings/retention.ts`
- `backend/src/session/session-manager.ts` (`forget`, `loadedIds` only)
- `backend/src/http/routes/meetings.ts`, `backend/src/http/routes/account.ts`, `backend/src/http/routes/index.ts`,
  `backend/src/http/routes/sessions.ts`
- `backend/src/export/cache.ts` (`evictSession`), `backend/src/integrations/stores.ts` (`ExportJobStore.deleteForSession`),
  `backend/src/integrations/jobs.ts` (only if a missing row must be tolerated), `backend/src/share/email/limits.ts`
  (`EmailLog.deleteForSession`), `backend/src/share/service.ts` (delete the session's `share_deliveries`)
- `backend/src/auth/service.ts` (`verifyPassword`), `backend/src/auth/user-store.ts` (`deleteUser`),
  `backend/src/ws/gateway.ts` (`closeUser`)
- Tests: `backend/test/config.test.ts`, `backend/test/log.test.ts`, `backend/test/helpers/fake-meeting-repository.ts`,
  `backend/test/meetings-params.test.ts`, `backend/test/meetings-title.test.ts`, `backend/test/meetings-snippet.test.ts`,
  `backend/test/meetings-deletion.test.ts`, `backend/test/session-forget.test.ts`, `backend/test/export-cache.test.ts`,
  `backend/test/http-meetings.test.ts`, `backend/test/http-account.test.ts`, `backend/test/auth-service.test.ts`,
  `backend/test/meetings-retention.test.ts`, `backend/test/meetings-logging.test.ts`
- **Existing backend tests that break only because the default becomes `db`** (for example a test that seeds a
  session folder after the app started): api fixes them in API4 by seeding before start or by pinning
  `STORAGE_BACKEND: 'files'` with a comment, and lists every touched file in the task report. db's test files above are
  excluded (db fixes its own).

**qa** owns `tests/**` (incl. `tests/fixtures/legacy-v2/**`, new).

**architect** owns `shared/**`, `docs/**`. The lead copies the new block of `docs/env.example` to `/.env.example`.

## db tasks

| # | Goal | Files | Acceptance | Needs |
|---|---|---|---|---|
| DB1 | Seam + folding + schema | `meetings/repository.ts` (verbatim §20.6, **commit first**), `meetings/search-text.ts`, `migrations/004_meetings.sql`, `005_search.sql`, `db/database.ts` (`synchronous = NORMAL`), `node-sqlite.d.ts` if needed, tests `meetings-search-text.test.ts`, `db-migrations-meetings.test.ts` | Fold cases of §20.4 (all I forms, Turkish diacritics, Arabic harakat/tatweel/hamza-alef/ٱ/ى, Russian ё/й), `foldWithOffsets` maps every folded char back to its original UTF-16 range (incl. surrogate pairs and decomposed input), `searchTokens` limits (200 chars, ≥ 2-char tokens, max 8, dedup, 400 case returns a typed failure), `toFtsQuery` output; migrations apply on a fresh DB and on a DB that already has 001–003; FTS5 available; insert/update/delete on `search_docs` keep `search_fts` in sync; deleting a `sessions` row cascades to every child table incl. FTS (`integrity-check` ok); a probe test records raw `unicode61` behaviour ("ILIK" vs "ılık") | — |
| DB2 | `SessionStore` interface, `FileSessionStore` rename, `DbSessionStore`, shared restore rules | `storage/session-store.ts`, `storage/restore.ts`, `storage/db-session-store.ts`, `test/helpers/fakes.ts`, `test/helpers/store-backends.ts`, `test/session-store.test.ts`, `test/storage-v2.test.ts`, `test/storage-speakers.test.ts`, `test/storage-db.test.ts` | Existing storage tests pass for **both** stores (`describe.each`; folder-only cases stay files-only); **equivalence test** of §20.5 (`toStrictEqual` loads, golden transcript md/txt and notes md byte-identical to `backend/test/fixtures/*`); write table of §20.5 incl. search docs (segment, done translation only, ready final notes items, no live notes); writes after the session row is gone are no-ops and never recreate it; crash test with a second connection (N segments, state `failed`, pending translation → failed); write failure → `false` + dirty + `onWriteError` | DB1 |
| DB3 | `SqliteMeetingRepository` | `meetings/sqlite-repository.ts`, `test/meetings-repository.test.ts` | Scope (user, ownerless with/without `includeOwnerless`, anonymous); list order, `limit+1` paging, keyset stable while new sessions are inserted between pages, `from`/`to`/`language` filters, `loadedIds` normalisation (stored `active` not loaded → `failed`, pending notes → `failed`), duration and `segmentCount` rules, `speakerNames` = active roots by ordinal with current names, display title rule §20.8; search: AND of prefix tokens, Turkish folding both ways, Arabic, translation/notes/title hits with `segmentId`/`startMs`/`language`/`notesField`, ordering + cursor, no hits; `setTitle` set/clear updates the title doc; `deleteSession` removes all rows + docs in one transaction and is idempotent; `sessionIdsOwnedBy`; `expiredSessionIds` boundary (cutoff exclusive) and limit | DB2 |
| DB4 | Importer, CLI, claim | `storage/importer.ts`, `cli/data-import.ts`, `backend/package.json` (`"data:import": "tsx src/cli/data-import.ts"`), `storage/claim.ts`, `cli/sessions-claim.ts`, `test/fixtures/legacy-v2/**` (new: ready tr+en notes with `speakers.json`; interrupted `active` with a pending translation; owned by a user id; ownerless), `test/storage-importer.test.ts`, `test/storage-claim.test.ts` | §20.9: every v1 fixture (`backend/test/fixtures/legacy-v1/*`) and v2 fixture imports; a second run imports nothing (`alreadyImported` = all); SHA-256 of every source file unchanged and no new files; imported `load()` `toStrictEqual` the `FileSessionStore.load()` of the same folder; corrupt folder → `failed`, retried next run; unknown owner → `ownerMissing`, not imported; one bad folder never stops the rest; CLI prints the report line and exit code; claim updates `sessions.owner_id` for ownerless rows only | DB2 |
| DB5 | Storage factory | `storage/factory.ts`, `test/storage-factory.test.ts` | `files` → `FileSessionStore`, `repository: null`, `importLegacy` all zeros; `db` → `DbSessionStore` + `SqliteMeetingRepository` on the given connection, `importLegacy` runs DB4; works with `DATABASE_PATH=:memory:` | DB2, DB3, DB4, API1 |

## api tasks

| # | Goal | Files | Acceptance | Needs |
|---|---|---|---|---|
| API1 | Config + log redaction (unblocks DB5) | `config.ts`, `test/config.test.ts`, `log.ts`, `test/log.test.ts` | `STORAGE_BACKEND` `db` default / `files` / invalid → `ConfigError` naming the variable; `SESSION_RETENTION_DAYS` empty/0 → null, 1–3650, else `ConfigError`; `log.ts` redacts keys `q`, `query`, `snippet`, `title` (test) | — |
| API2 | Pure helpers + fake repository | `meetings/params.ts` (list/search query parsing, cursor encode/decode with filter/query hash), `meetings/title.ts`, `meetings/snippet.ts`, `test/helpers/fake-meeting-repository.ts`, `test/meetings-params.test.ts`, `test/meetings-title.test.ts`, `test/meetings-snippet.test.ts` | Every 400 rule of §20.10 (limit bounds, date forms, date-only `to` = end of day UTC, `from >= to`, language, duplicate params, malformed/foreign/other-query cursor); cursor round trip; title rules (NFC, whitespace collapse, Cc and bidi rejected, 1–120 code points, null); snippet: whole-word highlight for prefix match ("İstanbul'da"), window + "…", ≤ 10 ranges in UTF-16 units, Arabic and surrogate pairs; fake repository implements `MeetingRepository` in memory | DB1 |
| API3 | Deletion core | `meetings/deletion.ts`, `session/session-manager.ts` (`forget`, `loadedIds`), `export/cache.ts` (`evictSession`), `integrations/stores.ts`, `integrations/jobs.ts` (if needed), `share/email/limits.ts`, `share/service.ts`, `test/meetings-deletion.test.ts`, `test/session-forget.test.ts`, `test/export-cache.test.ts` | Order and outcomes of §20.11: live → `'live'` and nothing deleted; ended in-memory session disposed (notes call aborted) and a restore in flight does not re-add it; folder removed (also when it never existed); rm failure → error, rows intact, retry works; repository delete called; export_jobs / email_sends / share_deliveries rows of the session gone, other sessions' rows kept; a running job for a deleted session ends `failed` without crashing; export cache entries evicted; works with `repository: null` (files mode) | DB1 (fake repo from API2) |
| API4 | Routes + wiring | `http/routes/meetings.ts`, `http/routes/index.ts` (meetings routes **before** session routes), `http/routes/sessions.ts` (`title`), `context.ts` (`meetings`, `meetingDeletion`), `app.ts` (open DB before the store, `createSessionStorage`, `await importLegacy()` before listen, `storage` in the startup log, test-only `CreateAppOptions.meetingRepository` override), `test/http-meetings.test.ts`, plus existing tests broken by the new default (listed in the report) | §20.10 over HTTP with the fake first, then with the real factory: list/search 200 shapes, 400 matrix, 401 with `AUTH_REQUIRED=true`, owner scope incl. ownerless rule, `/api/sessions/search` not swallowed by `/:id`; PATCH 200/400/403/404/413/415 and no-op; DELETE 204/404/409/403; files mode → 503 for list/search/PATCH, DELETE works; `GET /api/sessions/:id` has `title` in db mode only | API2, API3; DB5 for the final wiring step |
| API5 | Account delete + export | `http/routes/account.ts`, `meetings/account.ts`, `auth/service.ts` (`verifyPassword` under the login rate limiter), `auth/user-store.ts` (`deleteUser`), `ws/gateway.ts` (`closeUser`), `http/routes/index.ts`, `test/http-account.test.ts`, `test/auth-service.test.ts` | §20.12: 401 without cookie (also with a bearer token), 403 wrong password, 429 after the limit, 409 with a live meeting, 503 in files mode; success deletes every owned meeting (rows + folders), the user row and all cascaded rows (auth sessions, extension tokens, integrations, export jobs, destinations, deliveries, email sends), revokes integrations best effort (fake provider), closes the user's sockets with 1008, clears the cookie; ownerless and other users' meetings untouched; export: headers, streamed JSON parses as `AccountExportFile`, oldest first, only owned meetings, includes title/consent/speakers/notes, second concurrent export → 429 | API3, API4 |
| API6 | Retention + log test | `meetings/retention.ts`, `app.ts` (start/stop, test hook `CreateAppOptions.meetingsClock`, warn in files mode), `test/meetings-retention.test.ts`, `test/meetings-logging.test.ts` | §20.13 on a fake clock: off → no timer; first run after 60 s, then every 24 h; only meetings ended before the cutoff go (rows, folders, search docs); live skipped; single-flight; `close()` stops it. Log-capture test of §20.14 passes | API3, API4 |

## qa tasks (owns `tests/**`)

| # | Goal | Files | Acceptance | Needs |
|---|---|---|---|---|
| Q1 | Existing suite on the db default + import | update `tests/test/notes-legacy.test.ts` (db mode never rewrites the v1 folder; keep the old expectations under `STORAGE_BACKEND=files`), new `tests/fixtures/legacy-v2/*`, new `tests/test/meetings-import.test.ts` | Whole `tests/` suite green with the default (db). Import: all `tests/fixtures/legacy-v1/*` + v2 fixtures served (transcript md/txt, notes md byte-equal to the files-mode answers for the same folder); restart imports nothing (`legacy import` log line counts); every source file byte-identical (hashes) | API4, DB5 |
| Q2 | List and search | `tests/test/meetings-list-search.test.ts` | Two users (with `AUTH_REQUIRED=true` and `false`): each sees only own (+ ownerless when false); pagination with `limit=1` stable while another meeting is created between pages; 400 for every bad param; search "İstanbul" ⇄ "istanbul", "ILIK" ⇄ "ılık", Arabic, translation hit (mock `[en] …` text), notes hit (mock notes), title hit after PATCH, no hits; another user's text never found | API4 |
| Q3 | Deletion, account, retention | `tests/test/meetings-delete.test.ts`, `tests/test/account.test.ts` | Delete: rows (via GET 404), folder gone, search no longer finds it, other user's id → 404, live meeting → 409; account delete (wrong password 403, success 204 → login fails, extension token rejected, meetings gone, other user's intact); account export content; retention with `meetingsClock`: only expired meetings deleted | API5, API6 |
| Q4 | Crash + logs | `tests/test/storage-crash.test.ts`, `tests/test/meetings-logs.test.ts` | Child process running the app on a file DB is `SIGKILL`ed after the client received N `transcript.final`; the restarted app serves a transcript with at least those N segments (contiguous from index 0); log capture over a full meeting + search + delete has no transcript text, query or title at `info` | API4, DB5 |

## Order

```
DB1 ─┬─► DB2 ─► DB3 ─┬─► DB5 ─┐
     │         DB2 ─► DB4 ─┘   │
API1 ─────────────────────► DB5│
DB1 ─► API2 ─┬─► API4 ◄────────┘ (final wiring)
DB1 ─► API3 ─┘     ├─► API5 ─┐
                   └─► API6 ─┴─► Q1 … Q4 (Q1/Q2 may start after API4 + DB5)
```
DB1 and API1 start in parallel on day one. api works against `fake-meeting-repository.ts` until DB5 lands.

## Definition of done (issue #6 acceptance)
- Existing storage tests and `tests/` pass on the db backend; golden transcript/notes outputs unchanged (DB2, Q1).
- Importer on v1 + v2 fixtures: everything imports, second run imports nothing, folders byte-identical (DB4, Q1).
- Crash test (DB2, Q4). Owner-scoped, paginated, 400 on bad params (API4, Q2). Search tests (DB3, Q2).
- Deletion and retention tests (API3, API6, Q3). No text or query at `info` (API6, Q4).
- `docs/env.example` has `STORAGE_BACKEND`, `SESSION_RETENTION_DAYS` (done); `npm test` + `npm run typecheck` green.
- In the PR description: `STORAGE_BACKEND=files` stays for this release and is removed in the next one (DECISIONS §8.3).
