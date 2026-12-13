---
number: 06
title: "[data] Move meetings into the database and add past meetings, search and deletion"
labels: [enhancement]
assignee: sertugser
priority: P1
depends_on: [05]
---

> Durum: GitHub issue #6 olarak açıldı ve kapatıldı (2026-12). Bu dosya arşivdir; güncel kaynak GitHub issue'su.

## Why
Meetings live as folders under `DATA_DIR` (ARCHITECTURE §9.4). That works for one local user, but owned meetings, a past-meetings list, search across meetings, speaker edits, export jobs and deletion on request (KVKK/GDPR) all need queryable storage. This issue moves meeting data onto the database introduced in issue 05 and adds the APIs the "geçmiş toplantılar" screen and the integrations need.

## Scope (checklist of sub-tasks)
Storage
- [ ] Migrations (on issue 05's runner) for `sessions`, `segments`, `translations`, `notes`, `speakers`, `consent_records`, plus room for `bookmarks` (issue 10) and `export_jobs` (issue 08).
- [ ] A `SessionStore` implementation on the DB behind the existing interface, so the pipeline code doesn't change. Segment and translation events are written as they happen (WAL mode), keeping today's crash safety.
- [ ] Transcript and notes files (`transcript.md/.txt`, `notes.md`) are rendered from the DB on demand or cached; the golden outputs stay byte-identical.
- [ ] One-off, idempotent importer for existing `data/sessions/*` folders (v1 and v2 layouts, §12.7), run at startup or by `npm run data:import -w backend`. Folders stay untouched.
- [ ] `STORAGE_BACKEND=files|db` switch for one release, then remove the files path (decide in the PR).

Past meetings and search (owner-scoped)
- [ ] `GET /api/sessions?cursor&limit&from&to&language` → `{items: SessionListItem[], nextCursor}` (title from notes, date, duration, languages, segment count, notes status, speaker names).
- [ ] `GET /api/sessions/search?q&cursor&limit` → hits with session id, segment id, timestamp and a highlighted snippet, over originals, translations and notes text.
- [ ] Search on SQLite FTS5. Turkish case folding (`İ/i`, `I/ı`) is verified with tests; if the built-in tokenizer folds it wrongly, store a normalised shadow column.
- [ ] `PATCH /api/sessions/:id {title}` (1–120 chars).

Deletion and retention
- [ ] `DELETE /api/sessions/:id`: hard delete of rows and files (transcripts, notes, meeting events, caches). Live sessions → 409.
- [ ] `DELETE /api/account`: deletes the user and all their data after password re-check. `GET /api/account/export`: JSON (or ZIP via issue 07) of all the user's meetings.
- [ ] `SESSION_RETENTION_DAYS` (default off). A daily job deletes older meetings; tested on a fake clock.
- [ ] New shared types (`SessionListItem`, `SessionListResponse`, `SearchHit`, `SearchResponse`) via the architect.

## Out of scope
- The past-meetings UI (frontend issue). Sharing meetings with other users or teams.
- Semantic or vector search, cross-meeting Q&A. Storing audio (never stored, §9.4).
- Postgres or a hosted DB (issue 11 decides if multi-instance needs it).

## Acceptance criteria
- [ ] Existing storage tests and `tests/` integration tests pass against the DB backend. Golden transcript and notes outputs are unchanged.
- [ ] Importer tests on `tests/fixtures/legacy-v1/*` and v2 fixtures: everything imports, a second run imports nothing, source folders are byte-identical afterwards.
- [ ] Crash test: kill after N segment writes, restart → the transcript up to N is available.
- [ ] List and search are owner-scoped (two-user test), paginated (stable cursor), and return 400 on bad params.
- [ ] Search tests: Turkish folding ("İstanbul" finds "istanbul" and the reverse), Arabic text, translations and notes hits, no hits.
- [ ] Deletion tests: rows and files are gone, search no longer finds them, another user's id → 404, live session → 409. Retention job deletes only expired meetings.
- [ ] Transcript text and search queries are never logged at `info`. `docs/env.example` gets `STORAGE_BACKEND`, `SESSION_RETENTION_DAYS`. `npm test` and `npm run typecheck` green.

## Technical notes
- Keep `SessionStore` the only module that knows SQL for meetings. Pure renderers keep taking plain objects.
- FTS5 `unicode61` folding follows Unicode defaults, which are not Turkish-aware for the dotless ı; that is why the test and the shadow-column fallback are required.

## References
- `docs/ARCHITECTURE.md` §9.4, §10, §12.7, §13.4
- https://www.sqlite.org/fts5.html
- https://www.sqlite.org/wal.html
- https://www.kvkk.gov.tr/
- https://gdpr.eu/right-to-be-forgotten/
- Issues 05, 07, 08, 10, 11
