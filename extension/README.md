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

## How to use (one click)

1. Install once (steps above).
2. Log in to the Minuvo web app once in the same browser. If you are not logged in, the first click opens the login
   page for you; log in, go back to the meeting tab and click again.
3. In a meeting tab (Meet, Teams web, Zoom web) click the Minuvo icon, or press **Alt+M**: the panel opens and
   captions start with your remembered languages (default Turkish <-> English) and microphone choice.
4. First time only: tick "Anladim, katilimcilari bilgilendirecegim" in the panel once. From then on the click starts
   without questions (asked again only when the server's recording notice changes). While recording, the panel has a
   "bildirimi panoya kopyala" button to paste the notice into the meeting chat.
5. Microphone: the first time use the single "Mikrofon izni ver" link once.

Chrome only allows tab capture after you click the icon (or Alt+M) ON THAT TAB; a page reload resets it, so click the
icon again after reloading the meeting. Side-panel buttons do not count. Pairing with a code is a small fallback link
in the panel for another browser. Developer-only: `?minuvoDebug=1` (or `localStorage.minuvoDebug = '1'`) turns on
pid-only Meet debug logs; no normal step needs it.

Requires Chrome 116+ (tab capture from the service worker with an offscreen document). Edge is Chromium-based and should
work the same; it still needs a manual check.

## Manual checks still to do (PR checklist)

- Meet, Teams web and Zoom web: frames reach the backend, the meeting stays audible, captions appear in the panel.
- `pipelineMs` p50/p95 from the panel's latency pill or the backend logs (budget ≤ 3 s).
- Which gestures allow `getMediaStreamId`: action click → panel → Start button (expected), keyboard shortcut Alt+M (same as the click; confirm on a real meeting).
- Cookie-based token from the service worker (`credentials: 'include'` to the backend origin).

## Tests

`npm test -w extension` runs the unit tests with fake `chrome.*`, fake sockets and fake Web Audio (no browser needed).

## Who is speaking (Google Meet, issue #3 phase A)

A content script (`src/meet/`, built to `dist/content-meeting.js`) reads Meet's page and reports who is in the call and who
speaks. The offscreen document turns it into `meeting.participants` / `meeting.speaking` on the session timeline and sends
it **only if** `GET /api/config` has `features.platformSpeakers === true` (today it does not, so nothing is sent and nothing
changes). No signal (no tiles, selectors broken) also means nothing changes. Selector table and sources:
`src/meet/selectors.ts`. After installing or updating the extension, **reload the open Meet tab once** (Chrome does not inject
content scripts into tabs that were open before).

- Side panel line: `Meet: N katılımcı · konuşan: <ad>` or `Meet sinyali yok` (`Teams`/`Zoom` on those tabs). The Meet tab must stay visible (Meet stops
  animating its speaking indicators in a background tab).
- Debug log of the content script's decisions (participant ids and strategy names only, never names): open the Meet page with
  `?minuvoDebug=1`, or run `localStorage.minuvoDebug = '1'` in the page console and reload, then watch the console for
  `[minuvo:meet]`.
- Real-page tuning: paste `tools/meet-probe.js` into the DevTools console of a real call (read-only, sends nothing, names
  replaced by `<NAME>`), talk in turns for 20 s, send back the JSON it prints.
- Fixtures in `test/fixtures/meet/` are reconstructed from public reports, not recordings; see its README.

### Microsoft Teams web (teams.microsoft.com, teams.live.com, teams.cloud.microsoft)

Same path, adapter `src/meet/platforms/teams/` (selector table and sources in its `selectors.ts`; fixtures in
`test/fixtures/teams/`). Teams tiles carry no participant id, so the extension derives an opaque id from the display name
(`teams:<hash>`, a second same-named person gets a suffix). Speaking = the tile's speaking-ring outline
(`[data-tid="voice-level-stream-outline"]`, computed `::before` opacity); Teams updates it about once a second, so edges are
coarser than on Meet. Your own tile has no ring: your voice comes from the microphone channel on the server side.

### Zoom web client (*.zoom.us/wc/..., usually app.zoom.us)

Adapter `src/meet/platforms/zoom/` (selectors and sources in its `selectors.ts`; fixtures in `test/fixtures/zoom/`). Ids come
from `video-player[node-id]` when the page has it, else from the display name (`zoom:<hash>`). Speaking = the `--active`
modifier on the participant's thumbnail frame, or the speaking icon in the participants pane (open the pane for a second
signal). The large tile that repeats the dominant speaker is only a fallback (it keeps showing the last speaker in silence).
Self is read from the pane row (`(Host, me)`), so open the pane once for the "You" tile to be recognised.
