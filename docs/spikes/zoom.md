# Spike B: Zoom

Research date: **2026-12-02** · Issue #1 · Result: **RTMS is the second option; prototype waits for the user's approval
of Developer Pack spend. Webhook signature verification is implemented and tested.**

## 1. Realtime Media Streams (RTMS)

| Topic | Finding | Status |
|---|---|---|
| App type and start | A Zoom Marketplace app with RTMS enabled. RTMS can be started by the app (REST call after `meeting.started`) or from the client (Meeting SDK `startRTMS`). | V — [quickstart](https://developers.zoom.us/docs/rtms/meetings/quickstart-rest-api/) |
| Webhook | `meeting.rtms_started` carries `meeting_uuid`, `rtms_stream_id`, `server_urls`; `meeting.rtms_stopped` ends it. | V — [working with streams](https://developers.zoom.us/docs/rtms/meetings/work-with-streams/) |
| Signalling and media | The app opens the signalling WebSocket at `server_urls`, sends an HMAC-signed handshake, then opens the media WebSocket. Audio sent between the webhook and the handshake is buffered unless `buffer_data` is false. | V — [universal events](https://developers.zoom.us/docs/rtms/event-reference/universal-events/) |
| Audio format | Raw L16 is the default, **16 kHz** default rate, mono default; G.711, G.722 and Opus also exist. Send interval is a multiple of 20 ms up to 1 s. This matches our `AUDIO_FORMAT` (pcm_s16le, 16 kHz, mono). | V — [media parameters](https://developers.zoom.us/docs/rtms/media-parameter-definition/) |
| Per-speaker streams | `AUDIO_MULTI_STREAMS` sends each active speaker separately, **up to 3 speakers per 20 ms**; default is one mixed stream. | V — media parameters |
| `user_id` / `user_name` | The media parameter page does not describe them. Forum threads report empty `userName` in some versions and a sample-rate mismatch between spec and stream. **Trust the handshake, not the enum.** | U — [forum 141535](https://devforum.zoom.us/t/identifying-speaker-in-onaudio-metadata-no-longer-works/141535), [forum 144605](https://devforum.zoom.us/t/audio-sample-rate-is-not-aligned-between-spec-and-real-life/144605) |
| What host and participants see | Not documented on the pages read. | U |
| Cost | Developer Pack, billed per minute, no monthly fee without usage. A Zoom staff answer gives **0.01 credit/min without transcription and 0.02 with**. We could not read the official credit-rate table. | U — [forum 145391](https://devforum.zoom.us/t/rtms-credit-consumption-per-minute-and-whether-the-initiating-participant-needs-a-paid-plan/145391), [forum 144524](https://devforum.zoom.us/t/rtms-self-service-purchasing-is-now-available/144524) |
| Whose account pays (Marketplace app) | Open question on the forum; staff answers point to the app developer's Developer Pack. | U — [forum 147319](https://devforum.zoom.us/t/rtms-licensing-for-a-marketplace-app-whose-account-needs-the-developer-pack/147319) |

## 2. Meeting SDK (Linux) raw data, as the bot alternative

- The Linux Meeting SDK can join as a participant and receive raw audio. Zoom staff say the SDK is available to Pro,
  Business and Enterprise accounts at no extra per-minute fee. Status: U ([forum 141332](https://devforum.zoom.us/t/pricing-feasibility-validation-rtms-vs-linux-sdk-for-external-meeting-capture/141332)).
- Costs: a native C++ bot per meeting, a visible participant, and Marketplace review. Same maintenance profile as the Meet
  bot (DECISIONS §6, option B).

## 3. Webhook signature verification (done)

- `backend/src/integrations/zoom-webhook.ts`: `verifyZoomWebhook()` checks `x-zm-signature` = `v0=` +
  hex(HMAC-SHA256(secret token, `v0:{x-zm-request-timestamp}:{raw body}`)) in constant time, and rejects timestamps more
  than 5 minutes off. `zoomUrlValidationResponse()` answers `endpoint.url_validation`. Source:
  [Zoom webhooks](https://developers.zoom.us/docs/api/webhooks).
- `backend/test/zoom-webhook.test.ts` checks a fixture payload (`test/fixtures/zoom/rtms-started.json`) against a
  signature computed independently with Python's `hmac`, plus tampered body, wrong secret, re-serialized JSON, missing
  headers and stale timestamps.
- Not wired to a route: there is no Zoom app yet. `ZOOM_WEBHOOK_SECRET_TOKEN` is listed in `docs/env.example` without a value.

## 4. Prototype: not run

Needs a Developer Pack purchase, which the user must approve first. Plan once approved: a Marketplace dev app with RTMS,
`meeting.rtms_started` → signalling → media WebSocket, request L16 16 kHz mono with `AUDIO_MULTI_STREAMS`, forward to
`/ws` as an internal client, and measure latency, stream count, name metadata and credits used for a 30-minute meeting.

## 5. Go / no-go

**Conditional go** as the second option (DECISIONS §6.2): go if the prototype shows 16 kHz L16 audio within the ≤ 3 s
budget and usable speaker names; no-go if names stay empty and per-minute cost exceeds ≈ $0.60/h.
