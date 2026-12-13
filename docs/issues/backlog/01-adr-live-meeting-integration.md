---
number: 01
title: "[integration] Decide how Minuvo joins live meetings: ADR plus Meet, Zoom and Teams spikes"
labels: [documentation, question]
assignee: sertugser
priority: P0
depends_on: []
---

> Durum: GitHub issue #1 olarak açıldı ve kapatıldı (2026-12). Bu dosya arşivdir; güncel kaynak GitHub issue'su.

## Why
Minuvo should work inside live Google Meet, Zoom and Teams meetings "like an extension": it listens to the speakers, transcribes, translates and takes notes. Today the web app runs in a second tab and needs the `getDisplayMedia` picker with "Share tab audio" ticked (ARCHITECTURE §4). There are three families of solutions (browser extension, meeting bot, official platform APIs), and they differ a lot in cost, approval effort, reach (desktop apps), speaker identity and legal exposure. One written decision, backed by short spikes, must exist before issues 02 and 03 build anything platform-specific.

## Scope (checklist of sub-tasks)
ADR
- [ ] Add `docs/DECISIONS.md` §6 "Live meeting integration" with one comparison table. Options:
  - Chrome MV3 extension (`tabCapture` + offscreen document) on Meet, Teams web and Zoom web.
  - Self-hosted meeting bot (headless Chromium joins as a participant).
  - Vendor meeting bot (for example Recall.ai).
  - Zoom Realtime Media Streams (RTMS) and Zoom Meeting SDK raw audio.
  - Teams application-hosted media bot (Graph communications) and Graph `callTranscript` after the meeting.
  - Google Meet Media API, Meet REST API (post-meeting) and the Meet Add-ons SDK.
  - In-client panels: Meet add-on side panel, Zoom Apps, Teams meeting side panel (UI only, audio access is a research item).
- [ ] Criteria per option: platforms covered, desktop-app coverage, setup friction, infrastructure cost per meeting hour, platform review or approval, what participants see (consent), speaker identity available, latency, maintenance risk. Each cell is marked verified (official link + date) or unverified.
- [ ] Decision: the first option to build, the second one, and the exit criteria for each deferred option. Expected outcome to confirm or reject: extension first (issue 02), Zoom RTMS second if spike B is positive, Meet bot only if spike A is positive, Teams media bot deferred.
- [ ] Add a `docs/ARCHITECTURE.md` §14 skeleton: the `extension/` workspace (and `bot/` if planned), owner roles that don't overlap §5, how the audio DSP and the session reducer are reused (copy or a new shared browser package; `extension/` must not import from `frontend/`), and which protocol version the extension speaks.

Spike A: Google Meet (report `docs/spikes/meet.md`)
- [ ] Record the Meet Media API turndown (announced 2026-10-28, endpoints off 2027-01-15) so nobody builds on it.
- [ ] Meet REST API (GA): can `conferenceRecords.participants` give display names for speaker naming (issue 03)? Can `transcripts` or `smartNotes` be imported after a meeting? Scopes, verification category, admin requirements.
- [ ] Meet Add-ons SDK: can an add-on receive live audio? Answer with a source, or mark unverified.
- [ ] Throwaway bot prototype in `bot/spike-meet/` (Playwright joins a team-owned test meeting as guest "Minuvo Notetaker", waits in the lobby, streams 16 kHz PCM to `/ws`). Measure join reliability over 10 attempts, CPU/RAM per bot, cost per hour; note Workspace guest restrictions and the terms-of-service questions.

Spike B: Zoom (report `docs/spikes/zoom.md`)
- [ ] RTMS: app type, scopes, start methods, the `meeting.rtms_started` webhook, signalling and media WebSockets, audio format (request L16 16 kHz mono), per-participant streams and `user_id`/`user_name` metadata, what the host and participants see, cost model (Developer Pack credits, billed per minute), whose account pays for a Marketplace app.
- [ ] Meeting SDK (Linux) raw-data flow and known issues, as the bot alternative.
- [ ] Webhook signature verification designed (Zoom secret token) with a unit test on a fixture payload.
- [ ] Prototype only after the user approves any Developer Pack spend.

Spike C: Microsoft Teams (report `docs/spikes/teams.md`)
- [ ] Desk study of the application-hosted media bot: C#/.NET, Windows Server in Azure, public IP per instance, 16 kHz PCM 20 ms frames with active/dominant speaker ids, Graph permissions with tenant admin consent, Microsoft's guidance on AI agent scenarios.
- [ ] Alternatives: Teams web via the extension, Graph `callTranscript` after the meeting, a Teams meeting side-panel app.
- [ ] Proof of concept only if the study recommends it and the user approves Azure spend.

Calendar (design only)
- [ ] Decide whether calendar connection (Google Calendar, Microsoft 365) is worth building, and in which mode: reminder to the extension user, or bot auto-join. Implementation lives in issue 03 phase D.

## Out of scope
- Production implementation, Marketplace / Teams Store / Workspace Marketplace submission.
- Legal advice. Consent UX is issue 03; privacy and retention are issues 06 and 11.

## Acceptance criteria
- [ ] DECISIONS §6 has the table with every criterion filled for every option, each cell verified or marked unverified.
- [ ] The decision names the first option to build and the exit criteria for each other option.
- [ ] The three spike reports exist, each with its research date, measured numbers where a prototype ran, and a go/no-go.
- [ ] ARCHITECTURE §14 assigns owners to `extension/` (and `bot/` if planned) without overlapping §5.
- [ ] No secrets in the repo. Spike keys, if any, live only in `.env` (`ZOOM_CLIENT_ID`, `ZOOM_CLIENT_SECRET`, `ZOOM_WEBHOOK_SECRET_TOKEN`, `MS_TENANT_ID`, `MS_CLIENT_ID`, `MS_CLIENT_SECRET`) and are listed in `docs/env.example` without values.
- [ ] Any spend (Zoom Developer Pack, Azure, vendor trial) is approved by the user before it happens. Prototypes only join meetings the team owns.
- [ ] The architect and the lead have reviewed the ADR.

## Technical notes
State on 2026-11-29 (recheck before signing off):
- Verified today on Google's release notes: the Meet Media API is deprecated (2026-10-28) and its endpoints are turned off on 2027-01-15. Google recommends the Meet REST API. `smartNotes` get/list became GA on 2026-04-02. The Add-ons SDK is GA and unaffected.
- Zoom RTMS needs Developer Pack credits and is metered per minute. Per-minute rates seen in forum posts are community reports, not official. Verify on the pricing page. RTMS multi-stream audio is reported to carry at most 3 active speakers per 20 ms. Forum threads report empty `userName` metadata in some versions and a sample-rate mismatch between spec and stream: trust the handshake, not the enum.
- Teams app-hosted media bots need C#/.NET on Windows Server in Azure, and Microsoft's pages say they are not recommended for AI agent scenarios. A .NET service would be a new runtime and a new owner role.
- Chrome MV3 `tabCapture` works from the service worker together with an offscreen document since Chrome 116. Tab capture reaches only browser clients; desktop Zoom/Teams stay on "share system audio" (ARCHITECTURE §4.3).
- Unverified: whether Google's terms allow automated guests in Meet, and vendor bot pricing. Report what you find, with sources.

## References
- `docs/ARCHITECTURE.md` §4, §5, §10
- https://developers.google.com/workspace/meet/release-notes
- https://developers.google.com/meet/media-api/guides/overview
- https://developers.google.com/workspace/meet/api/guides/overview
- https://developers.google.com/meet/add-ons/releases
- https://discuss.google.dev/t/how-can-a-public-google-meet-add-on-access-real-time-participant-audio-without-a-bot/385365
- https://developers.zoom.us/docs/rtms/
- https://developers.zoom.us/docs/rtms/meetings/getting-started/
- https://developers.zoom.us/docs/rtms/meetings/media/
- https://developers.zoom.us/docs/rtms/media-parameter-definition/
- https://developers.zoom.us/docs/rtms/contact-center/ (Developer Pack credits requirement)
- https://devforum.zoom.us/t/rtms-self-service-purchasing-is-now-available/144524
- https://devforum.zoom.us/t/rtms-licensing-for-a-marketplace-app-whose-account-needs-the-developer-pack/147319
- https://developers.zoom.us/docs/meeting-sdk/linux/custom-ui/advanced-features/raw-data/
- https://devforum.zoom.us/t/identifying-speaker-in-onaudio-metadata-no-longer-works/141535
- https://devforum.zoom.us/t/audio-sample-rate-is-not-aligned-between-spec-and-real-life/144605
- https://learn.microsoft.com/en-us/microsoftteams/platform/bots/calls-and-meetings/requirements-considerations-application-hosted-media-bots
- https://learn.microsoft.com/en-us/microsoftteams/platform/bots/calls-and-meetings/real-time-media-concepts
- https://learn.microsoft.com/en-us/graph/api/resources/calltranscript
- https://github.com/microsoftgraph/microsoft-graph-comms-samples
- https://developer.chrome.com/docs/extensions/how-to/web-platform/screen-capture
- https://www.recall.ai/blog/how-to-build-a-meeting-bot
- https://docs.recall.ai/docs/bot-overview
