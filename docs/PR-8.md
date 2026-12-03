# feat(integrations): export notes to Notion and Google Docs through OAuth

Closes #8

## Summary
One integration framework (OAuth, encrypted tokens, background export jobs) with two destinations, Notion and Google Docs.
The contract is `docs/ARCHITECTURE.md` §18; §18.9 records the as-built details. There are no new dependencies: the code uses Node's
global `fetch` and `node:crypto`.

**Framework (`backend/src/integrations/`)**
- Migration `002_integrations.sql` adds two tables:
  - `integrations`: one row per user and provider, status `connected | needs_reauth`.
  - `export_jobs`.
- Tokens are encrypted with AES-256-GCM using `TOKEN_ENCRYPTION_KEY`:
  - A random 12-byte IV per write.
  - The AAD is `<userId>:<provider>`, so a row copied to another user or provider does not decrypt.
  - Stored as `v1.<iv>.<tag>.<ciphertext>`.
- Without a valid key the server still starts. It logs one warn line (without the value), integration routes answer 503, and `GET /api/integrations` returns `enabled:false`.
- The OAuth `state` is 32 random bytes and lives 10 minutes. It is single use and bound to the user, the login session hash and the provider.
- A mismatched, expired, reused, other-user or other-session state gets 400, and no token request is made.
- Google uses PKCE S256 and only the `drive.file` scope (no `include_granted_scopes`, so a later calendar consent stays separate).
- The callback redirects only to a fixed relative path (`/app/integrations?provider=…&result=…`).
- Routes:
  - `GET /api/integrations` lists integrations, never with tokens.
  - `GET /api/integrations/:provider/connect` answers 302.
  - `GET /api/integrations/:provider/callback`.
  - `DELETE /api/integrations/:provider` revokes at the provider (best effort), then deletes the token.
- Export jobs:
  - `POST /api/sessions/:id/export/:destination` answers 202 `{jobId}`.
  - `GET /api/export-jobs/:jobId` returns `{status: pending|done|failed, url?, error?}`. Another user's job gets 404.
  - Updates are pushed as `export.job` to the owner's v3 WebSocket connections. The message is v3 only and is dropped for v2.
  - Every state is persisted before it is pushed. A restart turns `pending` jobs into `failed` with a retryable `EXPORT_FAILED`.
  - The runner handles 2 jobs at a time, with at most 3 pending jobs per user.
- New `ErrorCode`s: `INTEGRATION_NOT_CONNECTED`, `INTEGRATION_AUTH_FAILED`, `EXPORT_FAILED`.

**Notion**
- `buildNotionBlocks` is pure. A page contains:
  - The title and a meta line.
  - Per notes variant: overview, key points, decisions and open questions.
  - Action items as `to_do` blocks ("Owner — task — due").
  - The transcript as an optional toggle.
- Limits handled in code:
  - Rich text is split at 2,000 characters on code-point boundaries, so a surrogate pair is never split.
  - At most 100 rich-text items per block, and text blocks are split at 200 KB of serialized size.
  - At most 100 children per request, with a 450 KB payload budget.
  - The page is created first, then children are appended in order. Toggle overflow is appended to the toggle's id.
- Without `parentPageId`, the first page shared with the integration is used (`/v1/search`). If no page is shared, the job fails with a non-retryable `EXPORT_FAILED`.
- Requests are throttled to about 3 per second per user.
- On 429 the client waits for `Retry-After`, capped at 30 s; above the cap the job fails with a retryable error and does not sleep.
- On 401, one refresh is tried if there is a refresh token. Otherwise the job fails with `INTEGRATION_AUTH_FAILED` and the integration is marked `needs_reauth`.

**Google Docs**
- A Drive `files.create` multipart upload with the target `mimeType: application/vnd.google-apps.document`, so Drive converts the HTML.
- The HTML part is `renderExportHtml` from #7, byte-identical to the golden fixture.
- The file is named `<title> — <yyyy-mm-dd>`, with optional `parents: [folderId]`.
- Tokens that expire soon are refreshed before the upload.
- On 401: refresh, retry once, then `INTEGRATION_AUTH_FAILED` and `needs_reauth`.
- On 429, 5xx, and 403 with reason `rateLimitExceeded`: exponential backoff, at most 3 tries.

**Hardening from review**
- Token refresh and the `needs_reauth` mark use compare-and-swap, so a disconnect or reconnect during a refresh never overwrites the new connection.
- Ids from provider responses must be UUIDs before they are used in a URL.
- Result links must be `https:`.
- An invalid `OAUTH_REDIRECT_BASE_URL` disables integrations.
- A provider that is no longer configured answers 503 instead of a retryable job failure.
- Unexpected job errors are logged as `{jobId, errName}` only.

## Acceptance criteria
| Criterion | Test |
|---|---|
| `state` mismatch rejected, stored token ≠ plain token, disconnect revokes on a fake server and deletes, missing `TOKEN_ENCRYPTION_KEY` → clear startup log and no crash | `backend/test/integrations-oauth.test.ts`, `integrations-storage.test.ts` |
| Notion block builder: chunking at 100 blocks, 2,000-character split, Turkish and Arabic, empty sections | `backend/test/notion-blocks.test.ts` |
| Fake Notion server: create + append order, 429 with `Retry-After` honoured, 401 → `INTEGRATION_AUTH_FAILED` and marked disconnected | `backend/test/notion-client.test.ts` |
| Fake Google server: multipart metadata, UTF-8 HTML identical to #7's golden HTML, refresh-then-fail path | `backend/test/google-docs-client.test.ts` |
| Job API: pending → done/failed, another user's job → 404, restart turns pending into failed | `backend/test/integrations-jobs.test.ts` |
| Tokens, page content and Doc content are never logged; no network in `npm test` | Log-capture test in `integrations-jobs.test.ts` (unscrubbed logger, full connect → callback → both exports → disconnect run); all fake servers run on 127.0.0.1 |
| `docs/env.example` has the 6 new variables | `docs/env.example` (copy it to `/.env.example`, see Notes) |

## Tests
On Node 22.23.5, `npm ci`, `npm test`, `npm run typecheck` and `npm run build` all pass. The test count grew from 1826 to about 1950.
Node 20 cannot run the suite (`node:sqlite`), as the README states.

## Notes
- Nothing was tried with a real Notion or Google account. To try it, register the apps and set the 6 variables; the steps are in `docs/GECE-RAPORU.md`. Not yet verified for real:
  - That `drive.file` converts the HTML into a Google Doc.
  - How the Notion page looks.
  - The `drive.file` OAuth verification category on Google's side, which must be checked before a public launch.
- `/.env.example` could not be updated by the agents because of the permission rule. Copy `docs/env.example` over it.
- Key moments (#10) are not in the export document model yet, so the Notion page has no such section (TODO(#10)).
- OAuth state is kept in memory, so this works with one server process only (multi-instance hosting is #11).
- The `/app/integrations` page that the callback redirects to belongs to the frontend settings issue.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
