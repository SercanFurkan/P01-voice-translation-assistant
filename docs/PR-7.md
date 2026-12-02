# feat(export): server-side export as PDF, DOCX and a NotebookLM ZIP

Part of #7

The owner check stays open until #5 lands. A single hook, `assertSessionAccess` in `backend/src/http/access.ts`, marks the spot and currently allows every request (`TODO(#5)`).

## Summary
New route `GET /api/sessions/:id/export?format=pdf|docx|zip&lang=<code|all>&include=notes,transcript[&preset=notebooklm]`. All three formats are built from one pure document model (`backend/src/export/doc-model.ts`):

- **HTML.** Built by the pure template in `export/html/*` and reused by PDF (and later by #8). Every interpolated value is escaped, and a CSP `<meta>` blocks all loads except inline styles and `data:` fonts.
- **PDF.** Rendered by headless Chromium through `playwright-core` behind the `PdfRenderer` interface:
  - Offline: JavaScript disabled, `offline: true`, every request aborted, downloads off.
  - Sandbox on by default.
  - Noto Sans and Noto Naskh Arabic (OFL) read from disk and inlined as `data:` URIs.
  - One browser per render, always closed in `finally`.
  - Queue: concurrency 2, at most 8 waiting.
  - `PDF_RENDER_TIMEOUT_MS` defaults to 20000 and is counted from queue entry. The remaining budget is also the launch timeout.
- **DOCX.** Built with `docx`: headings, bullets, action-item table, timestamps, speakers, and RTL paragraphs (`w:bidi`) for Arabic.
- **NotebookLM ZIP.** Built with `fflate` and deterministic. It contains:
  - `README.txt` (English and Turkish).
  - `metadata.json` (`ExportBundleMetadata` plus a type guard).
  - `notes-<lang>.md`, byte-identical to `GET /notes?format=md&lang=<lang>`.
  - `transcript-<lang>.md`, split into `-1`, `-2`, … parts when over budget.
- **Cache.** An in-memory LRU (32 entries / 64 MB) for `ended`/`failed` sessions only. The key is (session, format, lang, include, preset, notesVersion, speakersVersion). Regenerating notes changes the key, which invalidates the old entry. Identical concurrent requests share one build.
- **Errors.**

  | Case | Response |
  |---|---|
  | Bad parameter | 400 `INVALID_MESSAGE` |
  | Unknown session | 404 |
  | Notes explicitly requested but none ready | 409 `INVALID_STATE` |
  | Render timeout or PDF queue full | 503 `INTERNAL_ERROR`, retryable, `Retry-After: 5` |
  | No Chromium, or Chromium fails to launch | 503, not retryable; DOCX and ZIP still work |
  | Anything else | 500, not retryable |

- **Logging.** One `info` line per export with sessionId, format, lang, include, bytes, durationMs and cacheHit. No transcript or notes text, titles or file contents are logged, and error logs carry only the error name.
- **Shared types.** `ExportFormat`, `ExportInclude`, `ExportPreset` and `ExportBundleMetadata`. The contract is in `docs/ARCHITECTURE.md` §13 and the §6.2 row.

## Decisions
- **PDF uses option A, headless Chromium.** Pure-JS PDF libraries are weak at Arabic shaping and RTL, and #8 reuses the same HTML. The full rationale and an install-weight note for #11 are in `docs/DECISIONS.md` §4:
  - Chromium takes roughly 100–300 MB on disk and about 100 MB of RAM per render.
  - The image needs `npx playwright install --with-deps chromium-headless-shell` or the distro package together with `PDF_CHROMIUM_PATH`.
  - Root-in-container setups may need `PDF_CHROMIUM_SANDBOX=false`.
- **New dependencies**, each with a line in DECISIONS §4: `docx`, `fflate`, `playwright-core`, `@fontsource/noto-sans` and `@fontsource/noto-naskh-arabic` (runtime), and `pdfjs-dist` (dev, for PDF text extraction in the smoke test; it uses the legacy build because the default build needs Node 22).
- **NotebookLM limits**, verified on 2026-12-02 from the official help pages:
  - Each source may hold up to **500,000 words**.
  - An uploaded file may be up to **200 MB**.

  Sources: <https://support.google.com/notebooklm/answer/16215270> and <https://support.google.com/notebooklm/answer/16269187>. The values and URLs are also in a code comment in `backend/src/export/split.ts`. Each transcript part is capped at 450,000 words (a 10% margin) and 50 MB. Splits happen only between segment lines.
- **Default `include`.** When `include` is omitted, the export contains the notes (if any are selectable) plus the transcript. A 409 is returned only when `notes` is requested explicitly and none exist.
- **`lang=<code>` gives a monolingual transcript.** Every segment appears once: as the original, or as its translation into that language, marked `(src→L)`.
- **Filename.** `meeting-<yyyy-mm-dd-hhmm>-<id8>[-<lang>].<ext>`; the `-<lang>` suffix is added only when `lang` is not `all`.
- **Hooks for later issues.** Speakers (#4) are an optional input of the document model; production passes `null`, and `speakersVersion` is `0` (`TODO(#4)`). Key moments (#10) are not modelled yet.

## Tests
`npm test`: **68 files / 995 tests passing** (baseline 60 / 893). `npm run typecheck` and `npm run build` are clean. No network is used.

| Acceptance criterion | Test |
|---|---|
| Doc model: tr, tr+en, draft fallback, empty sections, null owner/due, with and without speakers | `backend/test/export-doc-model.test.ts` |
| HTML goldens: tr, tr+en, Arabic RTL, draft, `<`/`&`/`"`/`<script>`/`<img onerror>` escaping | `backend/test/export-html.test.ts` |
| PDF smoke test (skipped without Chromium): `%PDF-` header and the text contains "ığüşöç İ"; no network requests or scripts; abort; queue | `backend/test/export-pdf.test.ts` (ran here against a real Chromium) |
| Render timeout with a fake renderer → 503 retryable | `backend/test/http-export.test.ts`, `backend/test/export-service.test.ts` |
| DOCX: Turkish characters, one table row per action item, `<w:bidi/>` for Arabic, multi-line overview | `backend/test/export-docx.test.ts` |
| ZIP: exact file list and names, UTF-8 without BOM, notes byte-identical to the existing generator, transcript golden, `metadata.json` type guard, splitting, deterministic DOS mtime | `backend/test/export-bundle.test.ts` |
| Route matrix: 400/404/409/503/500, headers and filename, cache hit and invalidation, in-flight dedupe, no transcript text in logs | `backend/test/http-export.test.ts`, `backend/test/export-cache.test.ts`, `backend/test/export-service.test.ts` |

Golden fixtures live in `backend/test/fixtures/export/`. A missing golden fails the test, and only `UPDATE_GOLDEN=1` rewrites them.

## Review
The code review covered:
- Security: HTML injection, logs, temp files, Chromium sandbox and network.
- Contract compliance.
- Dead code.

There were no critical findings. Three major and five minor findings were all fixed. The fixes introduced one race between the launch timeout and the service timeout; it was also fixed and confirmed with a 200-run probe. The final review is clean.

## Open
- [ ] Add the owner check once #5 lands (`assertSessionAccess`).
- [ ] #11: install Chromium in the deployment image (see DECISIONS §4).
- [ ] #4: pass a `SpeakerDirectory` to the export and make `speakersVersion` real.
- Note: ZIP entry timestamps are encoded in the server's local time zone, so two servers in different zones may produce different bytes. The cache is per server, so this has no effect today.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
