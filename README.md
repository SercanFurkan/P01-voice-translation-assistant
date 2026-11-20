# P01 Voice Translation Meeting Assistant

A local-first meeting assistant that captures microphone and Chrome tab audio, shows live transcription and translation, then saves downloadable transcript and summary files. The browser connects only to the local Node backend; provider credentials stay on the server.

## Requirements

- Node.js 20.19+ (20.x), 22.12+ (22.x), or 24+
- npm (included with Node.js)
- Chrome or Edge desktop for tab audio. Other browsers can be used in microphone-only mode.

## Install and run locally

From the repository root:

```bash
npm ci
MOCK_MODE=true npm run dev
```

Open [http://localhost:5173](http://localhost:5173). Vite serves the frontend on port 5173 and proxies API and WebSocket traffic to the backend on `127.0.0.1:8787`.

The app can run without credentials. `MOCK_MODE=true` forces offline speech services with scripted sample output. To persist this choice, set it in the root `.env`. With mock mode off, the backend uses the live adapter for each configured provider and the mock adapter for each provider with no key. Provider values are loaded by the backend from the environment or the root `.env`.

## Production-style local startup

Build the frontend and start the backend, which serves the built UI:

```bash
MOCK_MODE=true npm start
```

Open [http://127.0.0.1:8787](http://127.0.0.1:8787). The default bind address is loopback (`127.0.0.1`) and the default backend port is 8787. Keep it local; the MVP does not include authentication.

## Audio capture

Choose the spoken language, translation language, and audio sources, then click **Çeviriyi başlat**. Grant microphone access if using the mic. For meeting audio, choose the meeting's **Chrome tab** in the browser share picker and enable **Also share tab audio**. Chrome requires a video track for the picker even though the app processes its audio only. If tab audio is unavailable or not selected, the app warns and can continue with the microphone if it is enabled. Firefox and Safari are documented as microphone-only. Headphones help prevent the mic from picking up the meeting audio a second time.

Audio capture requires a secure context: `http://localhost` / `http://127.0.0.1` works for local development, as does HTTPS. Start capture from the page's button so the browser can handle the permission request in a user gesture.

## Sessions, saved data, and downloads

Sessions run in memory while active. Transcript events and session metadata are written under `./data/sessions/<session-id>/` by default. When a session ends, the app creates Markdown and plain-text transcript downloads; if summary generation succeeds, it also saves a Markdown summary. Audio is not stored. Set `DATA_DIR` to choose another storage directory. The default `data/` directory is gitignored.

Download links are available from the session UI, including during a session for the transcript so far. If the backend restarts, saved session files can still be served from disk.

## Optional real providers

Real services are optional. To enable them, create a root `.env` based on [`docs/env.example`](docs/env.example) and add the needed credentials:

- `SONIOX_API_KEY` enables Soniox real-time speech recognition.
- `ANTHROPIC_API_KEY` enables Claude translation and summaries.

Provider calls may incur charges. Begin in mock mode and only add real keys when you intend to use the live providers. `TRANSLATE_PARTIALS=true` can roughly double translation cost. The manual smoke scripts in [`speech/README.md`](speech/README.md) call real services and are not part of the routine test suite.

## Checks

```bash
npm run typecheck
npm test
npm run build
```

All three commands use local mocks or unit/integration fixtures; they do not require provider credentials.

## Troubleshooting

- **Page does not load:** confirm `npm run dev` is still running and open `http://localhost:5173`.
- **Backend connection error:** check whether port 8787 is available and that the backend process started successfully. If you change `PORT` in development, point `BACKEND_URL` at the new backend URL. If you set `ALLOWED_ORIGINS` explicitly, include the origin used to open the app, including its port.
- **No microphone audio:** allow microphone access in the browser's site settings, check the selected input device, and reload before starting again.
- **No meeting/tab audio:** use Chrome or Edge desktop, select a browser tab, and check **Also share tab audio** in the share picker. Sharing a window is not equivalent to sharing a tab.
- **Provider authentication or quota error:** confirm the relevant key is present in the root `.env` and check the provider account's access/balance. Keys are not needed in mock mode.
- **Transcript files not where expected:** check `DATA_DIR` (relative paths resolve from the repository root); the default is `./data`.

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for system design and [`docs/DECISIONS.md`](docs/DECISIONS.md) for recorded technology decisions.
