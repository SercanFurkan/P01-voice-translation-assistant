# Backend backlog: live meeting integration, speakers, notes export

Durum: Bu listedeki issue'lar GitHub'da açıldı ve kapatıldı (2026-12). Bu dosya arşivdir; güncel kaynak GitHub issue'ları.
Goal (user's words, translated): Minuvo joins live Meet, Zoom and Teams meetings like an extension, tells the speakers
apart, translates, takes notes and exports them.

The former 34-issue plan is grouped into 11 issues. Each one is a deliverable one developer can own for a sprint,
with sub-tasks as a checklist. Files in this folder that contain only `superseded` are leftovers of the earlier
draft and can be deleted.

| # | Title | Assignee | Priority | Labels | depends_on |
|---|---|---|---|---|---|
| 01 | [integration] Decide how Minuvo joins live meetings: ADR plus Meet, Zoom and Teams spikes | sertugser | P0 | documentation, question | none |
| 02 | [extension] Build the Chrome MV3 extension MVP: tab audio capture and a live side panel | sertugser | P0 | enhancement | 01, 05 |
| 03 | [integration] Make the extension meeting-aware: platform, participant names, named speakers and consent | sertugser | P1 | enhancement | 02, 04 |
| 04 | [diarization] Tell speakers apart end to end: protocol v3, STT diarization, rename/merge and attributed notes | sertugser | P0 | enhancement | none |
| 05 | [auth] Add accounts, session ownership and extension tokens on a real user store | sertugser | P0 | enhancement | none |
| 06 | [data] Move meetings into the database and add past meetings, search and deletion | sertugser | P1 | enhancement | 05 |
| 07 | [export] Export notes and transcripts as PDF, DOCX and a NotebookLM-ready bundle from the server | SercanFurkan | P1 | enhancement | none |
| 08 | [export] Export notes to Notion and Google Docs through OAuth integrations | SercanFurkan | P1 | enhancement | 05, 07 |
| 09 | [export] Share meeting notes by email, Slack and signed webhooks | SercanFurkan | P2 | enhancement | 05, 07, 08 |
| 10 | [notes] Improve notes and translation: extra target languages, glossary, key moments and bookmarks | SercanFurkan | P2 | enhancement | 04, 05 |
| 11 | [ops] Prepare for going online: HTTPS, scaling, limits, privacy and cost monitoring | none | P2 | enhancement, help wanted | 05 |

## Suggested order

Sertuğ (`sertugser`), live meeting integration and the foundation:
1. **01** ADR + spikes (desk research first, about a week) together with **05** accounts and ownership. 05 unblocks almost everything.
2. **02** extension MVP (needs the ADR's workspace decision and 05's extension token).
3. **04** diarization (independent of the extension; it can start earlier if 02 waits on the ADR).
4. **03** meeting awareness and consent (needs the extension and the v3 speakers). Phase D (calendar) only if 01 says go.
5. **06** persistence, past meetings and search.

Sercan (`SercanFurkan`), notes export:
1. **07** server-side PDF/DOCX/NotebookLM export (no blockers, can start on day one).
2. **08** Notion and Google Docs (after 05 provides users and the DB).
3. **09** email, Slack and webhooks (reuses 07's doc model and 08's jobs and encryption).
4. **10** notes and translation improvements (after 04's protocol v3 negotiation).

Unassigned: **11** before any public launch.

Critical path: 05 → 02 → 03. Shared contract changes (`shared/src/protocol.ts`) from 03, 04, 05, 07, 08 and 10 go
through the architect first. Protocol v3 negotiation is introduced by 04; additions in 03 and 10 build on it. The
`auth` message from 05 is version-independent.

## Notes for the lead
- Sertuğ carries six issues, four of them P0. If there is a third backend developer, 06 is the easiest to hand over.
- `docs/issues/auth-backend.md` is folded into 05. Post 05 instead of it, or keep it as the detailed contract.
- Read-only listener links (participants pick their own caption language) were dropped from the set. They are noted as a
  possible follow-up in 10 and 11.
- Uncertain platform facts are marked as research items in 01 (Meet bot terms, Zoom RTMS pricing and billing owner,
  Meet add-on audio, Teams guidance). The Meet Media API turndown (2027-01-15) was verified on Google's release notes on
  2026-11-29.
- Every issue keeps the project rules: keys only in `.env` and never logged, tests for each module, no network and no
  paid calls in `npm test`, a DECISIONS line per new dependency, and user approval before any spend.
