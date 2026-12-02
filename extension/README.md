# Minuvo Chrome extension (MV3)

Live captions, translation and notes for Google Meet, Teams web and Zoom web, in Chrome's side panel (issue #2).
Design: `docs/ARCHITECTURE.md` §15.

## Build and load

```bash
npm install            # once, from the repo root (registers this workspace)
npm run build:extension
```

1. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, choose `extension/dist`.
2. Start the backend (`MOCK_MODE=true npm run dev` or `npm start`). The extension talks to `http://127.0.0.1:8787`
   (change with `VITE_BACKEND_URL=... npm run build:extension`; also add it to `host_permissions`).
3. Log in to Minuvo in the same browser (the extension asks the backend for its own token), or use
   **Kodla eşleştir** in the panel and type the code on the web app's pairing page.
4. Optional: click **Mikrofon izni ver** once, so your own voice is included.
5. Join a meeting, click the Minuvo icon, then **Başlat**.

Requires Chrome 116+ (tab capture from the service worker with an offscreen document). Edge is Chromium-based and should
work the same; it still needs a manual check.

## Manual checks still to do (PR checklist)

- Meet, Teams web and Zoom web: frames reach the backend, the meeting stays audible, captions appear in the panel.
- `pipelineMs` p50/p95 from the panel's latency pill or the backend logs (budget ≤ 3 s).
- Which gestures allow `getMediaStreamId`: action click → panel → Start button (expected), keyboard shortcut (not set up).
- Cookie-based token from the service worker (`credentials: 'include'` to the backend origin).

## Tests

`npm test -w extension` runs the unit tests with fake `chrome.*`, fake sockets and fake Web Audio (no browser needed).
