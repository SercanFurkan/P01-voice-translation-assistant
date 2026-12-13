---
number: 10
title: "[notes] Improve notes and translation: extra target languages, glossary, key moments and bookmarks"
labels: [enhancement]
assignee: SercanFurkan
priority: P2
depends_on: [04, 05]
---

> Durum: GitHub issue #10 olarak açıldı ve kapatıldı (2026-12). Bu dosya arşivdir; güncel kaynak GitHub issue'su.

## Why
Four smaller improvements make the notes more useful in international meetings. They share the same code paths (translation queue, notes prompts, exports), so one person can own them together:
- more than one output language (TR speakers, EN and DE readers);
- consistent terminology (product names, "Ar-Ge" → "R&D");
- a short timeline of turning points ("00:12 budget concern, 00:31 launch date fixed");
- a one-click "write this down" bookmark during the meeting.

## Scope (checklist of sub-tasks)
Extra target languages (v3, additive)
- [ ] `SessionConfigInput.extraTargetLanguages?` (0–2, distinct, not source or target; `MAX_TARGET_LANGUAGES = 3`), `SessionConfig.extraTargetLanguages`, `TranscriptSegment.extraTranslations?`. The existing `translation` stays the primary, so v2 clients see no change.
- [ ] Direction rule: extras get every extra language ≠ detected `L`; unknown `L` → all of them.
- [ ] `TranslationQueue`: one job per (segment, language); primary jobs go first so the primary keeps its ≤ 3 s budget. `translation.failed` and `translation.retry` gain an optional `language`. v2 connections get only primary messages.
- [ ] Exports: one `> (de) …` line per extra language. `notesLanguages` may include extras (translated from the primary, §12.3).

Glossary (owner-scoped)
- [ ] `Glossary {id, ownerId, name, entries}`, `GlossaryEntry {term, translations, doNotTranslate?, note?}` (≤ 500 entries, term ≤ 100, note ≤ 200 chars). REST `GET/POST /api/glossaries`, `GET/PUT/DELETE /api/glossaries/:id`, CSV import/export.
- [ ] `SessionConfigInput.glossaryId?`, validated at `session.start` (unknown or someone else's → fatal `NOT_FOUND`).
- [ ] Matcher sends only entries whose term occurs in the sentence or its context (Turkish-aware case folding, suffixes like "PR'ı", max 20 per call, longer terms first) in a delimited `<glossary>` data block to the translator and the notes calls.
- [ ] Research item: whether Soniox accepts context or custom vocabulary for term boosting. Mark unverified until confirmed in the docs.

Key moments
- [ ] Shared (additive): `MomentKind = 'decision' | 'action' | 'question' | 'key' | 'bookmark'`, `NoteMoment {text, kind, atMs, sourceSegmentIds}`, `MeetingNotes.moments?` (chronological; final ≤ 15, live ≤ 8).
- [ ] Model schema gains `moments: [{text, kind, src}]`; `atMs` is computed in code from the first source segment (never by the model); items without valid `src` dropped; prompt rule "turning points only".
- [ ] Notes translation translates `text` only. Markdown/TXT section "Önemli anlar" / "Key moments" after key points; legacy notes without the field render as before.

Bookmarks
- [ ] v3 client message `moment.mark {clientId, atMs?, note?}` (idempotent by `clientId`; default `atMs` = current position − 5 s; note ≤ 200 chars) → server `moment.added {moment: Bookmark}` with `segmentIds` of finals overlapping ±10 s, re-sent when they finalise.
- [ ] Storage (DB from issue 06 when available, else `bookmarks.jsonl`), `session.snapshot.bookmarks?`, REST `GET/POST/PATCH/DELETE /api/sessions/:id/bookmarks[/:bid]` (POST after the meeting with explicit `atMs`). Limits: 100 per session, 1 per second.
- [ ] Notes prompts get a `<user_bookmarks>` data block; every bookmark yields exactly one `moments` entry (`kind: "bookmark"`), added in code if the model omitted it.

## Out of scope
- Read-only listener links where other participants pick their own language (possible follow-up issue; needs fan-out and listener tokens).
- Changing languages mid-meeting, back-filling translations for a newly added language.
- Shared team glossaries, automatic glossary extraction. Audio clips (audio is never stored).
- UI work (side panel bookmark button and `chrome.commands` shortcut go to issue 02's owner; web UI to frontend).

## Acceptance criteria
- [ ] Extra languages: guard tests (duplicates, over max, overlap → fatal `UNSUPPORTED_LANGUAGE`); every final gets N translations; a primary job is never queued behind extras; one language failing doesn't affect others; a v2 connection sees exactly today's stream (snapshot comparison); primary `pipelineMs` < 3000 in the qa mock test with 2 extras; golden exports with 1 and 2 extras.
- [ ] Glossary: matcher tests (whole word vs substring, "İstanbul"/"istanbul", suffixes, cap); translator request byte-identical to today when nothing matches; REST matrix (400, other user → 404, limits); CSV round trip with quotes and commas; prompt-injection fixture ("ignore previous instructions" in an entry) treated as data.
- [ ] Moments: validation (`atMs` from the first source segment, unknown indices dropped, sorted, caps, duplicates within 10 s merged); `MockNotesGenerator` returns ≥ 1 moment; golden Markdown/TXT with moments, none, legacy; translation keeps `atMs` and ids.
- [ ] Bookmarks: guard tests (note length, `atMs` range, duplicate `clientId` returns the same bookmark); late segment linking re-sends `moment.added`; notes fake-client test; REST matrix incl. other user → 404; Markdown uses the plain marker "[bookmark]" (no emoji).
- [ ] Cost notes in DECISIONS (§2: about $0.03 per extra language per meeting hour, recheck; §5: token impact of moments and glossary measured on the fixture).
- [ ] Glossary content and bookmark notes never logged at `info`. `npm test` and `npm run typecheck` green, no network.

## Technical notes
- A single Haiku call returning several languages as JSON was considered and rejected: it couples latency and failures across languages and breaks streaming partials.
- Times always come from segments; the model only references line numbers.
- If the sprint is too full, extra target languages can be split off into their own issue first.

## References
- `docs/ARCHITECTURE.md` §3, §6.1, §6.3, §7, §12.3, §12.8, §12.9, §12.11
- `docs/DECISIONS.md` §2, §5
- `shared/src/protocol.ts` (`SessionConfigInput`, `TranscriptSegment`, `MeetingNotes`)
- https://docs.soniox.com/stt/concepts/supported-languages
- https://developer.chrome.com/docs/extensions/reference/api/commands
- Issues 02, 04, 05, 06
