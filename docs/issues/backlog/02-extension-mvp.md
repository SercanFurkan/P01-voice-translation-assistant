---
number: 02
title: "[extension] Build the Chrome MV3 extension MVP: tab audio capture and a live side panel"
labels: [enhancement]
assignee: sertugser
priority: P0
depends_on: [01, 05]
---

> Durum: GitHub issue #2 olarak açıldı ve kapatıldı (2026-12). Bu dosya arşivdir; güncel kaynak GitHub issue'su.

## Why
This is the "works like an extension" experience. With one click on a Meet, Teams web or Zoom web tab, Minuvo captures the meeting audio (and optionally the mic), streams it to the existing backend, and shows live captions, translations and notes in the Chrome side panel next to the meeting. The user doesn't need the screen-share picker or a second Minuvo tab. The backend pipeline (STT → translation → notes → export) is reused unchanged.

## Scope (checklist of sub-tasks)
Workspace and capture
- [ ] New workspace `extension/` (owner per ARCHITECTURE §14 from issue 01) with an MV3 `manifest.json`. Permissions: `tabCapture`, `offscreen`, `sidePanel`, `storage`. Host permissions: `meet.google.com`, `teams.microsoft.com`, `teams.live.com`, `app.zoom.us`, and the backend origin. Dev extension id pinned with a manifest `key`.
- [ ] Service worker: on a user gesture (action click or side-panel button), call `chrome.tabCapture.getMediaStreamId({targetTabId})`, create the offscreen document once (reason `USER_MEDIA`, checked with `runtime.getContexts`) and hand it the stream id.
- [ ] Offscreen document: `getUserMedia({audio:{mandatory:{chromeMediaSource:"tab", chromeMediaSourceId}}})`, route the tab audio back to `AudioContext.destination` so the user still hears the meeting, mix with the optional mic, downsample to `AUDIO_FORMAT` (16 kHz PCM16 mono, 100 ms frames, ARCHITECTURE §4.2).
- [ ] Mic permission: an offscreen document can't show the prompt, so a one-time extension page (`permissions.html`, opened as a normal tab) asks for it. Denied → tab-only with a warning.
- [ ] DSP and reducer reuse as decided in issue 01. `extension/` never imports from `frontend/`.

Backend connection
- [ ] Typed WS client in the offscreen document: `auth {token}` (issue 05) → `session.start` → binary frames; heartbeat, reconnect with backoff, `session.resume`, ≤ 10 s audio buffer while offline (same rules as ARCHITECTURE §8).
- [ ] Token from issue 05 (`POST /api/extension/token`, or pairing fallback), stored in `chrome.storage.session` and refreshed before expiry.
- [ ] Backend: `ALLOWED_ORIGINS` accepts `chrome-extension://<id>`. No secrets ship in the bundle.

Side panel
- [ ] `side_panel.default_path` = `sidepanel.html`, enabled only on supported meeting tabs (`sidePanel.setOptions({tabId, enabled})`), `openPanelOnActionClick: true`.
- [ ] The panel talks to the offscreen document over `chrome.runtime` ports (no second WS). It renders original + translation per segment (keyed by `segmentId`, stale revisions dropped), status pills, the live notes draft (`notes.live`), and after the end the final notes, download links (`TranscriptDownloads`) and "Open in Minuvo".
- [ ] Controls: start/stop, mic on/off, language pair and notes language (defaults from `GET /api/config`).
- [ ] Closing and reopening the panel mid-meeting rebuilds its state from the offscreen document's cache (last snapshot + events since).
- [ ] Stop: the panel button, closing the tab or leaving the call sends `session.end`.

Quality
- [ ] `npm run build -w extension` produces a loadable unpacked extension. Any bundler or new dependency gets a `docs/DECISIONS.md` §4 line.
- [ ] Edge (Chromium) compatibility checked and recorded.

## Out of scope
- Platform detection beyond URL matching, participant names, consent step (issue 03).
- Speaker labels in the panel (issue 04 adds the data; the panel shows them once v3 lands).
- Visual design polish (frontend team; the panel is functional and uses shareable style tokens).
- Firefox, Safari, desktop Zoom/Teams, Chrome Web Store publishing.

## Acceptance criteria
- [ ] Fake `chrome.*` test checks the order: gesture → stream id → offscreen document created once → `auth` → `session.start` → binary frames.
- [ ] Pure modules (DSP, message routing, capture state machine, panel reducer) have unit tests. The reducer tests cover partial, final, translation, live notes, notes ready and snapshot messages, matching the web app.
- [ ] Fake port test: closing and reopening the panel keeps the transcript. Fake `chrome.sidePanel` test: disabled on non-meeting tabs.
- [ ] Mic denied → tab-only session plus warning. Tab capture fails → clear error, no session started.
- [ ] Manual check on Meet, Teams web and Zoom web in Chrome: frames reach the backend, the meeting stays audible, captions appear in the panel. Measured `pipelineMs` p50/p95 in the PR (budget ≤ 3 s, ARCHITECTURE §7). Which gestures allow `getMediaStreamId` is recorded.
- [ ] Stop from the panel ends the session; the panel shows notes pending → ready and working downloads.
- [ ] `npm test` and `npm run typecheck` are green with no `.env` and no network. No token appears in logs or in the bundle.

## Technical notes
- `sidePanel` needs Chrome 114+; `sidePanel.open()` only works in response to a user action. `tabCapture` from the service worker plus an offscreen document needs Chrome 116+.
- The token must never go into the WS URL; it is the first text message (`auth`), defined in issue 05.
- Echo: if the user has speakers instead of headphones, the mic hears the tab. Keep the "use headphones" hint from §4.3.

## References
- https://developer.chrome.com/docs/extensions/how-to/web-platform/screen-capture
- https://developer.chrome.com/docs/extensions/reference/api/tabCapture
- https://developer.chrome.com/docs/extensions/reference/api/offscreen
- https://developer.chrome.com/docs/extensions/reference/api/sidePanel
- https://developer.chrome.com/docs/extensions/reference/api/storage
- https://groups.google.com/a/chromium.org/g/chromium-extensions/c/V09VMCLzvWM (mic permission in offscreen documents)
- `docs/ARCHITECTURE.md` §3, §4.2, §6.1, §7, §8, §12.5
- Issues 01, 03, 04, 05
