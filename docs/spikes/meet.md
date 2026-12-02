# Spike A: Google Meet

Research date: **2026-12-02** · Issue #1 · Result: **Media API no-go (turned off); REST API go for post-meeting names and
import; Add-ons SDK no live audio; bot prototype not run yet.**

## 1. Meet Media API: do not build on it

- Google deprecated the Meet Media API on **2026-10-28** and turns its endpoints off on **2027-01-15**. The Meet REST API
  and the Meet Add-ons SDK are GA and not affected. Source: [Meet REST API release notes](https://developers.google.com/workspace/meet/release-notes).
- Consequence: no official Google path gives live meeting audio to a third party after January 2027.

## 2. Meet REST API (GA)

| Question | Answer | Status |
|---|---|---|
| Can `conferenceRecords.participants` give display names for speaker naming (#3)? | Yes. `signedinUser.displayName` (the user's name, or the admin-set device name for room devices) and `anonymousUser.displayName` (the name typed when joining). Phone users have no real name. | V — [reference](https://developers.google.com/workspace/meet/api/reference/rest/v2/conferenceRecords.participants) |
| Live, during the meeting? | Participants are listed for active conferences too (`latestEndTime` is null while active), but they are not tied to audio. The extension still has to match names to the active speaker from the page (#3). | V (fields), U (matching) |
| Import transcripts after the meeting? | Transcript resources exist for meetings where Meet transcription was on. | U (not checked in detail) |
| Import smart notes? | `smartNotes` `get`/`list` are GA (release notes). | V — release notes |
| Scopes, verification, admin | Meet scopes are sensitive or restricted and need Google's OAuth verification for a public app. Workspace admins can restrict third-party apps. | U — confirm per scope before #3 |

## 3. Meet Add-ons SDK

- The SDK gives a side panel and a main stage, loaded as iframes. No API in the quickstart exposes meeting audio.
  Source: [Add-ons quickstart](https://developers.google.com/workspace/meet/add-ons/guides/use-SDK).
- A developer reports a Marketplace rejection and that they had to use a visible recording bot because no add-on API gives
  participant audio. Source: [Google Developer forum thread](https://discuss.google.dev/t/how-can-a-public-google-meet-add-on-access-real-time-participant-audio-without-a-bot/385365).
- Answer: **an add-on cannot receive live audio.** Status: U (no official statement says "no"; absence in the SDK plus
  the community report).

## 4. Bot prototype (`bot/spike-meet/`): not run

The issue requires the bot to join only a team-owned test meeting. That needs a team member to host the meeting and
admit the guest, so it was not run in this pass. Plan, for when a host is available:

1. Playwright (already a dev dependency in `tests/`) opens the Meet link as guest "Minuvo Notetaker" with fake media
   devices, clicks "Ask to join" and waits in the lobby.
2. After admission, an injected script captures the page's remote audio (WebRTC tracks) with an AudioWorklet, converts to
   16 kHz PCM with the existing DSP (`frontend/src/audio/dsp.ts`), and streams it to `/ws` with an extension token (#5).
3. Measure over **10 attempts**: join success, time to admit, CPU and RAM per bot (`pidusage` or `ps`), and cost per hour
   on the planned host size.

Questions to answer with the prototype: Workspace guest restrictions (domains that block external guests), lobby
behaviour when no one admits, and whether Google's terms allow automated guests (**unverified**; no source found yet).

## 5. Go / no-go

- Media API: **no-go** (turned off).
- REST API: **go** for post-meeting participant names and smart-notes import in #3.
- Add-ons SDK: **no-go** for audio; possible later as a UI shell.
- Self-hosted Meet bot: **deferred** until the prototype meets the exit criteria in DECISIONS §6.2.
