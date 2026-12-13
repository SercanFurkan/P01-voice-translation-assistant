---
number: 03
title: "[integration] Make the extension meeting-aware: platform, participant names, named speakers and consent"
labels: [enhancement]
assignee: sertugser
priority: P1
depends_on: [02, 04]
---

> Durum: GitHub issue #3 olarak açıldı ve kapatıldı (2026-12). Bu dosya arşivdir; güncel kaynak GitHub issue'su. Kapanırken açık kalan kısımlar: ARCHITECTURE §16.4.

## Why
Diarization (issue 04) gives anonymous speakers ("Speaker 1"). The meeting page already shows who is in the call and who is talking at the moment. If the extension reports that, the backend can name the speakers, and action items get real owners. And because Minuvo now processes the voices and names of people who never installed it, participants must be told and the user's confirmation must be recorded (KVKK/GDPR).

## Scope (checklist of sub-tasks)
Phase A: platform awareness (extension + backend)
- [ ] Content script on Meet, Teams web and Zoom web: detect the platform from the URL, check that the user is in an active call (not the lobby), read participant display names and the active-speaker indicator.
- [ ] Selectors in one table per platform (`extension/src/platforms/*.ts`) with a version tag. Broken selectors degrade to "no names", never to an error.
- [ ] New v3 client messages (additive, on top of issue 04's negotiation): `meeting.info {platform: "meet"|"teams"|"zoom", meetingTitle?}`, `meeting.participants {names: string[]}` (on change, at most 1 per 5 s), `meeting.speaking {name, startedAtMs, endedAtMs}` (session audio timeline).
- [ ] Wall-clock → session-timeline conversion in the offscreen document.
- [ ] Backend guards (≤ 200 names, ≤ 100 chars each, otherwise non-fatal `INVALID_MESSAGE`) and storage in `meeting-events.jsonl` (or the DB once issue 06 lands).

Phase B: named speakers (backend, pure module)
- [ ] `backend/src/speakers/name-mapper.ts`: per speaker, sum the overlap with each participant's speaking intervals. Propose `displayName` when one name has ≥ 60% of the overlapped time and ≥ 20 s total overlap, and no other speaker holds that name with a higher share.
- [ ] Shift DOM speaking intervals by a configurable offset (default 500 ms; the indicator lags the audio).
- [ ] Runs every 10 new finals and at session end. Changes set `origin: "platform"` and emit `speakers.update` (issue 04).
- [ ] Manual names (`origin: "manual"`) are never overwritten. The "You" tile and the mic-dominant speaker (issue 04 hint) get the account user's name.
- [ ] Env: `SPEAKER_NAME_MIN_SHARE`, `SPEAKER_NAME_MIN_OVERLAP_MS`, `SPEAKER_NAME_OFFSET_MS` (ranges validated, in `docs/env.example`).

Phase C: consent and recording notice
- [ ] Versioned notice text in `tr` and `en` (`backend/src/consent/notices.ts`); the other languages fall back to `en`.
- [ ] Extension confirm step before the first capture in each meeting: "I have informed the participants" + "Copy notice to the meeting chat" (clipboard only, no DOM automation).
- [ ] Protocol (additive): `session.start.config.consent?: {noticeVersion, method: "user_confirmed"|"bot_announced", confirmedAt}`. With `REQUIRE_CONSENT=true`, a session without it fails with the new fatal code `CONSENT_REQUIRED`.
- [ ] Consent record (who, when, notice version, method) stored with the session and shown in `GET /api/sessions/:id`.

Phase D (later, only if issue 01 says go): calendar
- [ ] Google Calendar (`calendar.events.readonly`) and Microsoft 365 (`Calendars.Read`) connection, using the OAuth and encrypted-token framework from issue 08.
- [ ] Extract Meet/Zoom/Teams links from upcoming events; per-event mode `off | remind | join` (default `remind`; `join` only if a bot path exists); a scheduler that emits a `JoinJob` to a `MeetingJoiner` interface (mock + "remind the extension" implementation).
- [ ] This phase may be split into its own issue when it starts.

## Out of scope
- Emails, avatars or any personal data beyond display names. Voice fingerprints across meetings (biometric data, not planned).
- Per-participant opt-out. Legal approval of the notice text (the user or the lead arranges it).
- Typing into the meeting chat automatically.
- Desktop apps; official per-participant streams (Zoom RTMS would provide names directly, issue 01).

## Acceptance criteria
- [ ] Saved, anonymised HTML fixtures per platform (including a Turkish UI). Parser tests extract names and the speaking state. A broken-selector fixture → no events, one `debug` log, capture keeps running.
- [ ] Timeline conversion within ±500 ms on a fake clock.
- [ ] Guard tests for oversized payloads; v2 connections reject the new messages as non-fatal `INVALID_MESSAGE`.
- [ ] Name-mapper table tests: clean 2-person meeting, overlapping speech, speaker with no platform data (stays "Speaker N"), two speakers competing for one name, late joiner, manual name never overwritten. Same input → same output.
- [ ] Integration test (mock STT + synthetic `meeting.speaking`) → `speakers.update` with names, and the transcript export shows them.
- [ ] Consent tests: missing/invalid `consent` with `REQUIRE_CONSENT=true` → `CONSENT_REQUIRED`; with `false` → accepted; the extension doesn't start capture before confirmation (fake `chrome.*`).
- [ ] Participant names are never logged at `info` (only counts) and are deleted with the session (issue 06).
- [ ] `docs/ARCHITECTURE.md` documents the messages, the consent field, the error code and the env vars before merge (architect applies the `shared/` change). `npm test` and `npm run typecheck` green.

## Technical notes
- DOM scraping is best effort and breaks whenever a platform ships a UI change. Keep the selectors in one place so fixes are small.
- `REQUIRE_CONSENT` default: `true` for non-localhost deployments, `false` for local dev (decide in the PR, document it).
- Microsoft and Zoom show their own recording indicators for official bots/APIs (spike results in issue 01).

## References
- https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts
- https://learn.microsoft.com/en-us/microsoftteams/platform/bots/calls-and-meetings/real-time-media-concepts (Teams active speakers, bot path)
- https://www.kvkk.gov.tr/
- https://gdpr.eu/gdpr-consent-requirements/
- https://developers.google.com/workspace/calendar/api/guides/sync
- https://developers.google.com/workspace/calendar/api/guides/push
- https://learn.microsoft.com/en-us/graph/api/resources/event
- https://learn.microsoft.com/en-us/graph/delta-query-events
- `docs/ARCHITECTURE.md` §6.1
- Issues 01, 02, 04, 06, 08
