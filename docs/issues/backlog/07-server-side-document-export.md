---
number: 07
title: "[export] Export notes and transcripts as PDF, DOCX and a NotebookLM-ready bundle from the server"
labels: [enhancement]
assignee: SercanFurkan
priority: P1
depends_on: []
---

> Durum: GitHub issue #7 olarak açıldı ve kapatıldı (2026-12). Bu dosya arşivdir; güncel kaynak GitHub issue'su.

## Why
Users want the notes Minuvo produces as real documents. The web app makes PDFs with the browser print dialog and builds NotebookLM files client-side, but that doesn't work for the extension side panel (issue 02), email attachments (issue 09), cloud exports (issue 08) or past meetings (issue 06), and print output differs per browser. One server-side export route with one shared document model gives the same result everywhere.

## Scope (checklist of sub-tasks)
Document model
- [ ] `backend/src/export/doc-model.ts` (pure): builds one intermediate document from notes, segments, translations and speakers (title, meta line, overview, key points, decisions, action items table, open questions, key moments when issue 10 lands, transcript). HTML, DOCX and Markdown bundles all consume it.

Route
- [ ] `GET /api/sessions/:id/export?format=pdf|docx|zip&lang=<code|all>&include=notes,transcript[&preset=notebooklm]`.
- [ ] Filenames follow the existing pattern `meeting-<yyyy-mm-dd-hhmm>-<id8>.<ext>`, with `Content-Disposition: attachment`.
- [ ] Errors: 400 `INVALID_MESSAGE` (bad params), 404, 409 `INVALID_STATE` (notes requested but none ready and no draft), 503 `INTERNAL_ERROR` retryable on render timeout. Owner check once issue 05 lands.
- [ ] Shared types via the architect: `ExportFormat = 'pdf' | 'docx' | 'zip'`, `ExportInclude = 'notes' | 'transcript'`.

PDF
- [ ] Pure HTML template (`backend/src/export/html/*.ts`) from the doc model: headings, action-item table, timestamps, speakers if present, `dir="rtl"` blocks for Arabic, local Noto Sans and Noto Naskh Arabic fonts (OFL).
- [ ] `PdfRenderer` interface. Option A: headless Chromium (`playwright-core` + a system Chromium), best fidelity and RTL, heavy (~100 MB RAM per render). Option B: a pure-JS PDF library, light but Arabic shaping/RTL are weak (check per library). Pick one in the PR and record it in DECISIONS §4. Render queue (concurrency 1–2) and `PDF_RENDER_TIMEOUT_MS` (default 20 s).
- [ ] Chromium (if chosen) runs offline: JavaScript disabled, no network, fonts from disk. Temp files deleted after the render.

DOCX
- [ ] `format=docx` with a pure-JS library (proposal `docx`, DECISIONS line): headings, bullet lists, action-item table, timestamps, speakers, RTL paragraphs for Arabic.

NotebookLM bundle
- [ ] `format=zip&preset=notebooklm` (proposal `fflate`, DECISIONS line): `notes-<lang>.md` per ready variant, `transcript-<lang>.md` per session language (originals + that language's translations), `README.txt` explaining how to add the files as NotebookLM sources, `metadata.json` (session id, date, languages, duration, speaker display names, app version).
- [ ] Split long transcripts into parts (`transcript-tr-1.md`, …) under NotebookLM's per-source limits (check the current values on the NotebookLM help pages and cite them in the PR).

Caching
- [ ] Cache per (session, format, lang, include, notes version, speakers version). Notes regeneration or a speaker rename (issue 04) invalidates it.

## Out of scope
- Uploading to NotebookLM (no public upload API is assumed; unverified, check before proposing a follow-up).
- Custom branding or templates. Client-side print and copy buttons (frontend, unchanged).
- Cloud destinations (issue 08) and email/Slack (issue 09).

## Acceptance criteria
- [ ] Doc-model tests: tr only, tr+en, draft fallback, empty sections, null owner/due, with and without speakers.
- [ ] HTML golden tests: tr only, tr+en, Arabic RTL, draft fallback, `<`/`&` escaping (no HTML injection from transcript text).
- [ ] PDF smoke test runs only when a Chromium is installed and is skipped otherwise (CI green without a browser). When it runs: `%PDF-` header and extracted text contains "ığüşöç İ". Render timeout tested with a fake renderer.
- [ ] DOCX test: unzip the file and assert on `word/document.xml`: Turkish characters, one table row per action item, RTL paragraph property for Arabic.
- [ ] ZIP test: exact file list and names, every `.md` UTF-8 without BOM and identical to the existing Markdown generators (golden), `metadata.json` passes a type guard, long transcripts split.
- [ ] Route matrix: 400, 404, 409, owner check (when issue 05 exists), cache hit and invalidation.
- [ ] No transcript text in logs. DECISIONS §4 line per new dependency. `npm test` and `npm run typecheck` green, no network.

## Technical notes
- Don't duplicate layout logic: Markdown, HTML and DOCX all start from the doc model. Issue 08 reuses the HTML for Google Docs.
- Weigh the install size of Chromium against deployment (issue 11) before choosing option A.

## References
- `docs/ARCHITECTURE.md` §6.2, §12.8
- https://playwright.dev/docs/api/class-page#page-pdf
- https://fonts.google.com/noto
- https://docx.js.org/
- https://github.com/101arrowz/fflate
- https://support.google.com/notebooklm/ (source types and limits; verify current values)
- Issues 02, 04, 05, 06, 08, 09, 10
