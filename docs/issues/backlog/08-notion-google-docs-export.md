---
number: 08
title: "[export] Export notes to Notion and Google Docs through OAuth integrations"
labels: [enhancement]
assignee: SercanFurkan
priority: P1
depends_on: [05, 07]
---

> Durum: GitHub issue #8 olarak açıldı ve kapatıldı (2026-12). Bu dosya arşivdir; güncel kaynak GitHub issue'su.

## Why
Teams keep meeting notes in Notion or Google Docs. The frontend offers "Copy for Notion" on the clipboard, but users want one click that creates a real page in their workspace, with notes, action items and a link back to Minuvo. A Google Doc in Drive is also the easiest source to add to NotebookLM. Both destinations need the same plumbing (OAuth, encrypted tokens, background jobs), which this issue builds once.

## Scope (checklist of sub-tasks)
Integration framework (shared by Notion, Google and later calendar in issue 03)
- [ ] `integrations` table (on issue 05's DB): user, provider, encrypted token (AES-256-GCM with `TOKEN_ENCRYPTION_KEY`), scopes, account label, status `connected | needs_reauth`.
- [ ] OAuth flow helpers: `state` bound to the user's session and checked on callback (CSRF), redirect URIs from `OAUTH_REDIRECT_BASE_URL`, refresh handling, disconnect revokes at the provider when supported and deletes the token.
- [ ] Routes: `GET /api/integrations` (list, no tokens), `GET /api/integrations/:provider/connect` → 302, `GET /api/integrations/:provider/callback`, `DELETE /api/integrations/:provider`.
- [ ] Export jobs: `POST /api/sessions/:id/export/:destination` → 202 `{jobId}`; `GET /api/export-jobs/:jobId` → `{status: pending|done|failed, url?, error?}`; a WS push when the socket is open. Jobs survive a restart as `failed` retryable.
- [ ] New `ErrorCode`s via the architect: `INTEGRATION_NOT_CONNECTED`, `INTEGRATION_AUTH_FAILED`, `EXPORT_FAILED`.

Notion
- [ ] Public integration with OAuth. `POST /api/sessions/:id/export/notion {parentPageId?, lang?}`. Without `parentPageId`, use the first page shared with the integration (documented).
- [ ] Block builder (pure): title and meta line, overview, key points, decisions, open questions, key moments (issue 10), action items as to-dos ("Owner — task — due"), transcript as an optional toggle block.
- [ ] Notion limits handled in code: 100 blocks per request (create the page, then append children in chunks), 2,000 characters per rich-text item (split without breaking surrogate pairs), at most 1,000 blocks / 500 KB per payload, about 3 requests/s (client throttle plus `Retry-After` on 429). A 401 → `INTEGRATION_AUTH_FAILED` and the integration is marked disconnected.

Google Docs
- [ ] Google OAuth with scope `https://www.googleapis.com/auth/drive.file` (only files the app creates). Separate consent from the calendar scope (issue 03 phase D).
- [ ] `POST /api/sessions/:id/export/google-docs {lang?, include?, folderId?}`: upload issue 07's HTML through a Drive `files.create` multipart upload with target `mimeType: application/vnd.google-apps.document`, so Drive converts it. Name "<title> — <yyyy-mm-dd>".
- [ ] 401 → refresh → retry once → `INTEGRATION_AUTH_FAILED` (`needs_reauth`). 429/5xx → exponential backoff, max 3 tries.

## Out of scope
- Notion databases or action items as database rows, two-way sync, updating an existing page or Doc.
- Google Sheets export of action items, NotebookLM upload through an API (none assumed).
- The integrations settings UI (frontend issue).

## Acceptance criteria
- [ ] OAuth tests: `state` mismatch rejected; the stored token ≠ the plain token (encrypted at rest); disconnect deletes the token and calls the revoke endpoint on a fake server; a missing `TOKEN_ENCRYPTION_KEY` disables integrations with a clear startup log (no crash).
- [ ] Notion block-builder tests: chunking at 100 blocks, rich-text splitting at 2,000 characters, Turkish and Arabic text, empty sections.
- [ ] Fake Notion server test: create + append order, a 429 with `Retry-After` honoured, a 401 → `INTEGRATION_AUTH_FAILED` and the integration marked disconnected.
- [ ] Fake Google server test: multipart metadata (name, target MIME type, parents), UTF-8 HTML part identical to issue 07's golden HTML, the refresh-then-fail path.
- [ ] Job API tests: pending → done/failed, another user's job → 404, restart turns pending into failed.
- [ ] Tokens, page content and Doc content are never logged. No network in `npm test`.
- [ ] `docs/env.example`: `TOKEN_ENCRYPTION_KEY`, `OAUTH_REDIRECT_BASE_URL`, `NOTION_CLIENT_ID`, `NOTION_CLIENT_SECRET`, `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`. Real client ids are requested from the user (they come from the Notion and Google Cloud consoles).

## Technical notes
- `drive.file` is the narrowest scope that works. Check its OAuth verification category on Google's pages before a public launch (unverified here).
- Docs can import Markdown in the UI, but whether the Drive API converts `text/markdown` is unverified. Use HTML unless verified.

## References
- https://developers.notion.com/docs/authorization
- https://developers.notion.com/reference/request-limits
- https://developers.notion.com/reference/patch-block-children
- https://developers.google.com/workspace/drive/api/guides/manage-uploads
- https://developers.google.com/workspace/drive/api/guides/api-specific-auth
- https://workspaceupdates.googleblog.com/2024/07/import-and-export-markdown-in-google-docs.html
- Issues 03, 05, 06, 07, 10
