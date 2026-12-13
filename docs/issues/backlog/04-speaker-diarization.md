---
number: 04
title: "[diarization] Tell speakers apart end to end: protocol v3, STT diarization, rename/merge and attributed notes"
labels: [enhancement]
assignee: sertugser
priority: P0
depends_on: []
---

> Durum: GitHub issue #4 olarak açıldı ve kapatıldı (2026-12). Bu dosya arşivdir; güncel kaynak GitHub issue'su.

## Why
Notes are much more useful when they say who said what: "Ayşe will send the budget on Friday" instead of "someone will send it". Soniox real-time STT can label each token with a speaker, but diarization is off today (ARCHITECTURE §6.3) and protocol v2 has no speaker field. This issue delivers speakers from the STT stream to the screen, the exports and the notes, without breaking v2 clients. It works in the web app and in the extension (issue 02).

## Scope (checklist of sub-tasks)
Protocol v3 (backward compatible; `shared/` changes are written or approved by the architect first)
- [ ] `PROTOCOL_VERSION = 3`, `SUPPORTED_PROTOCOL_VERSIONS = [2, 3]`. `session.start`/`session.resume` accept both; the connection remembers its version. v2 connections never get v3 messages, and v3 fields are stripped from their payloads.
- [ ] Types (additive, optional): `SpeakerId` (`"spk-1"`), `SpeakerOrigin = 'diarization' | 'channel' | 'platform' | 'manual'`, `Speaker {id, label, displayName, origin, mergedInto}`, `TranscriptSegment.speakerId?`, `TranscriptPartial.speakerId?`, `SessionConfigInput.diarization?`, `SessionConfig.diarization`, `SessionSnapshotMessage.speakers?`, server message `speakers.update {sessionId, speakers}` (full replace), `SttPartialEvent.speaker?` / `SttFinalEvent.speaker?` (raw provider label).
- [ ] Ordering rule: `speakers.update` comes before the first `transcript.final` that references a new speaker. Documented in a new ARCHITECTURE §17 "Speakers (v3)".

STT diarization (speech)
- [ ] Send `enable_speaker_diarization: true` to Soniox when `SttStreamOptions.diarization` is set; read `token.speaker`.
- [ ] Segment assembler: a new boundary when final tokens change speaker (ignore flips shorter than 500 ms inside a sentence); `SttFinalEvent.speaker` = majority speaker of the segment; partials carry the current speaker.
- [ ] Mocks: `MockSttProvider` alternates speakers `"1"`/`"2"` every 2 sentences; new `MockFaults.sttSpeakerFlipEvery`.
- [ ] Manual eval script `speech/scripts/diarization-eval.ts` (real key, outside `npm test`, user approval before running): 3 labelled recordings at `max_endpoint_delay_ms` 1000 and 2000, reports attribution accuracy and `pipelineMs`.

Speaker registry (backend)
- [ ] Map provider labels to `SpeakerId` per STT stream, namespaced by stream index (`s0:1`, `s1:1`), because a reconnect or the 280-min rotation restarts Soniox numbering.
- [ ] Persist `speakers.json` (atomic write, DB once issue 06 lands); `speakerId` goes into `segments.jsonl` events; snapshot includes speakers.
- [ ] `DIARIZATION` env (default `false` until the eval decides), overridable per session by `config.diarization`.

Rename and merge (REST, owner-only once issue 05 lands)
- [ ] `GET /api/sessions/:id/speakers` → 200 `{speakers}`.
- [ ] `PATCH /api/sessions/:id/speakers/:speakerId {displayName: string | null}` (1–60 chars, trimmed) → sets `origin: "manual"`.
- [ ] `POST /api/sessions/:id/speakers/merge {from: SpeakerId[], into: SpeakerId}` → sets `mergedInto`; chains resolve (A→B, B→C ⇒ A→C); cycles, self-merge and empty lists → 400.
- [ ] Segments stay immutable; merges resolve on read. Side effects: persist, push `speakers.update` to live v3 sockets, re-render `transcript.md/.txt` and `notes.md` for ended sessions. Response has `notesStale: true` when final notes exist (no automatic regeneration).

Exports and notes attribution
- [ ] Transcript exports: `**[00:00:05] Ayşe (tr)**`, falling back to the label, nothing extra when diarization is off.
- [ ] Compact notes transcript (§12.9) gets an optional speaker prefix `[12] (tr) Ayşe: …`; byte-identical to today when diarization is off.
- [ ] Notes schema: `actionItems[].ownerRef` and `keyPoints/decisions[].speakerRefs` (indices into a speaker list in the prompt). Prompt rule: owner = the person who committed or was assigned; "I will" → that speaker; never guess.
- [ ] Shared (additive): `ActionItem.ownerSpeakerId?`, `NoteItem.speakerIds?`. `owner` stays a string. Renders use the current display name, so renames apply without regeneration. Notes translation copies these fields in code.

Mic vs tab hint (optional, last)
- [ ] v3 client message `audio.levels {fromMs, frameMs: 100, mic: number[], tab: number[]}` (dBFS integers −100..0, about once per second). Pure `SourceAttributor` sets `segment.source` to `mic`/`tab`/`mixed` (mic > tab + 6 dB in ≥ 70% of voiced frames, and the reverse).
- [ ] Diarization on: a speaker ≥ 80% `mic` is marked as the local user (issue 03 names them). Diarization off with levels: synthetic speakers "Me" / "Others" (`origin: "channel"`). Levels live in memory only (≤ 5 min ring), never stored or logged. Sending levels is a client task (extension in issue 02, web app as a separate frontend issue).

## Out of scope
- Mapping speakers to participant names from the meeting page (issue 03).
- Two separate STT streams for mic and tab (doubles STT cost; only reconsidered if the levels hint measures badly).
- Reassigning a single segment to another speaker, undoing a merge (merge is permanent; document it), cross-meeting voice identification.

## Acceptance criteria
- [ ] Gateway tests: a v2 client gets no v3 fields or messages; a v3 client gets them; v1 or v4 → `UNSUPPORTED_PROTOCOL_VERSION`. Existing v2 integration tests in `tests/` pass unchanged.
- [ ] Assembler fixture tests (recorded token streams): speaker change mid-sentence splits; short flip doesn't; majority speaker; `<end>`/`<fin>` still work. Provider test (fake WS): the flag is sent only when enabled.
- [ ] Backend tests: stream rotation creates new SpeakerIds; speakers persist and reload; `speakers.update` ordered before the referencing final; v2 data folders without `speakers.json` load unchanged.
- [ ] REST matrix for the three routes (200/400/404, another user's session → 404 once issue 05 lands); merge chains and cycle rejection; a concurrent rename and auto-mapping keeps the manual name.
- [ ] Golden exports: with speakers, without speakers (identical to today), after rename and merge. Compact-transcript golden files likewise. A rename after notes generation shows the new owner name.
- [ ] Notes validation: unknown `ownerRef` → null, refs deduplicated, `owner` filled from the speaker when only a ref is given. Fake-client test: the speaker list reaches the prompt. `MockNotesGenerator` sets `ownerSpeakerId`.
- [ ] If the levels hint is built: guard tests (≤ 50 values, equal lengths, integer range, monotonic `fromMs`) and attributor tests (local, remote, echo at −15 dB, overlap → `mixed`, missing levels → `mixed`).
- [ ] Display names never logged at `info`. `docs/env.example` gets `DIARIZATION`. Token impact of speaker prefixes measured on the fixture and noted in DECISIONS §5. `npm test` and `npm run typecheck` green, no network.

## Technical notes
- Soniox docs: real-time diarization is less accurate than async, labels can switch before they settle, and endpoint detection and manual finalization both lower diarization accuracy. Our ≤ 3 s budget depends on endpoint detection, so the eval decides the default and the endpoint delay. Up to 15 speakers per session.
- Which Soniox models support real-time diarization is not stated on the diarization page: confirm for `stt-rt-v6` before relying on it. DECISIONS §1.2 lists diarization as included in the STT price; recheck on the pricing page.
- The lead's wording "`speaker` on segments" is implemented as `speakerId` plus a session speaker list, so renames don't rewrite segments.

## References
- https://docs.soniox.com/stt/concepts/speaker-diarization
- https://soniox.com/speech-to-text/features/diarization
- https://soniox.com/pricing
- `shared/src/protocol.ts` §1, §5 (`TranscriptSegment`, `SegmentSource`, `ActionItem`, `NoteItem`)
- `docs/ARCHITECTURE.md` §3, §4.2, §4.3, §6.1, §6.3, §7, §9.2, §10, §12.8, §12.9
- Issues 02, 03, 05, 06
