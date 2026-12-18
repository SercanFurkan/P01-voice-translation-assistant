# P01 Voice Translation Meeting Assistant

A local-first meeting assistant that captures microphone and Chrome tab audio, shows live transcription and translation, then saves downloadable transcript and meeting-notes files. The browser connects only to the local Node backend; provider credentials stay on the server.

## Requirements

- Node.js 22.13+ (22.x) or 24+ (the account store uses the built-in `node:sqlite`)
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

Open [http://127.0.0.1:8787](http://127.0.0.1:8787). The default bind address is loopback (`127.0.0.1`) and the default backend port is 8787. Keep it local until hosting is set up (issue #11).

## Quick start / stop (Windows)

Two double-clickable scripts in `scripts/` (PowerShell 5.1+, no admin rights):

```powershell
scripts\start.cmd   # builds the local code as-is (build:prod + extension), restarts the server, opens http://127.0.0.1:8787/app
scripts\stop.cmd    # stops the server tree and any dev server of this repo on 8787/5173
```

`start` never touches git by default, so uncommitted work is safe. Options: `-Update` (opt-in `git pull --ff-only`, only on a clean tree with an upstream; never stash/reset/checkout), `-Port 8787`, `-NoBrowser`, `-Foreground`. If the port is busy with a Minuvo server of this repo it is stopped and restarted; a foreign process is never killed. `npm ci` runs only when `node_modules` is missing or `package-lock.json` changed since the last install. It prints the provider modes from `/api/config` (warning for mock). When the extension build changed, reload it on `chrome://extensions`. `stop.ps1 -DryRun` lists what would be stopped. Stopping ends a running meeting abruptly; saved segments remain.

## Accounts

The backend has accounts (`/api/auth/signup`, `/login`, `/logout`, `/me`) with an HttpOnly session cookie, and short-lived tokens for the Chrome extension. Users live in a SQLite file, `./data/minuvo.db` by default (`DATABASE_PATH`). With `AUTH_REQUIRED=false` (default) the app still works without logging in; with `AUTH_REQUIRED=true` every meeting needs a logged-in user and each user sees only their own meetings. To keep meetings recorded before accounts visible, stop the server and run `npm run sessions:claim -w backend -- you@example.com`. Details: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) §14.

## Audio capture

Choose the spoken language, translation language, and audio sources, then click **Çeviriyi başlat**. Grant microphone access if using the mic. For meeting audio, choose the meeting's **Chrome tab** in the browser share picker and enable **Also share tab audio**. Chrome requires a video track for the picker even though the app processes its audio only. If tab audio is unavailable or not selected, the app warns and can continue with the microphone if it is enabled. Firefox and Safari are documented as microphone-only. Headphones help prevent the mic from picking up the meeting audio a second time.

Audio capture requires a secure context: `http://localhost` / `http://127.0.0.1` works for local development, as does HTTPS. Start capture from the page's button so the browser can handle the permission request in a user gesture.

## Smart meeting notes

- **Live draft:** during the meeting a fast model (Haiku, `ANTHROPIC_LIVE_NOTES_MODEL`) keeps a rolling notes draft, refreshed every few minutes once enough new segments have arrived.
- **Final notes:** when the meeting ends, a stronger model (Opus) writes the final notes: overview, key points, decisions and action items (who, what, when).
- **Notes language:** chosen at setup: source, target, or both (default follows the Turkish rule in `docs/ARCHITECTURE.md` §12.3). Another language can be added after the meeting; it is translated from the primary notes, never regenerated.
- **Regenerate:** the notes panel can regenerate the final notes (and re-translate the other variants) if the result is unsatisfying or failed.
- **Download:** `notes.md` contains all notes languages and is available from the session UI and REST after the meeting; older sessions with a `summary.json` are still readable.

Rough cost for a 60-minute meeting: about $0.37 in total, of which notes are about $0.22.

## Sessions, saved data, and downloads

Sessions run in memory while active. Transcript events and session metadata are stored in SQLite by default (see Storage below; the older `./data/sessions/<session-id>/` folders are only imported). When a session ends, the app creates Markdown and plain-text transcript downloads; if final notes generation succeeds, it also saves them as `notes.json` and a downloadable `notes.md`. Audio is not stored. Set `DATA_DIR` to choose another storage directory. The default `data/` directory is gitignored.

Download links are available from the session UI, including during a session for the transcript so far. If the backend restarts, saved session files can still be served from disk.

### Storage: SQLite meetings

- `STORAGE_BACKEND=db` (default): meetings are stored in SQLite at `DATABASE_PATH` (default `<DATA_DIR>/minuvo.db`). `STORAGE_BACKEND=files` is a rollback switch kept for one release; it disables past meetings, search, and account export/deletion.
- Existing `DATA_DIR/sessions/<session-id>` folders are imported at startup (before the server listens). The folders are read only and never modified. Manual import: `npm run data:import -w backend`.
- `SESSION_RETENTION_DAYS`: delete meetings older than this many days. Empty or `0` (default) keeps them forever.
- Design details: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) §20.

### Past meetings REST API (owner-scoped)

- `GET /api/sessions`: past meetings list
- `GET /api/sessions/search?q=`: search across meetings
- `PATCH /api/sessions/:id`: rename a meeting
- `DELETE /api/sessions/:id`: delete a meeting
- `GET /api/account/export`: export the account's data
- `DELETE /api/account`: delete the account and its data

## Going online

See [`docs/DEPLOY.md`](docs/DEPLOY.md) for the topology, TLS reverse proxy, environment, backups, and load check. The privacy notice is a draft that needs legal review: [`docs/PRIVACY-DRAFT.md`](docs/PRIVACY-DRAFT.md).

With `NODE_ENV=production` the server refuses unsafe settings at startup, such as mock mode, `AUTH_REQUIRED=false`, a non-https `PUBLIC_BASE_URL`, missing `TRUST_PROXY` or `DAILY_COST_LIMIT_USD`, and debug logs. New variables to set (names only; see [`docs/env.example`](docs/env.example)): `PUBLIC_BASE_URL`, `TRUST_PROXY`, `ALLOWED_ORIGINS`, `DAILY_COST_LIMIT_USD`, `USER_SESSION_LIMIT`, `USER_DAILY_MINUTES`, `WS_CONNECTIONS_PER_IP`, `METRICS_TOKEN`, `BACKUP_DIR`, `BACKUP_KEEP`.

## Operations

- Backup: `npm run db:backup -w backend` (writes to `BACKUP_DIR`, keeps `BACKUP_KEEP` copies)
- Verify a backup: `npm run db:verify -w backend -- <file>`
- Health: `GET /healthz` (liveness), `GET /readyz` (readiness)
- Metrics: `GET /api/metrics`, with `Authorization: Bearer $METRICS_TOKEN` or from loopback only

## Optional real providers

Real services are optional. To enable them, create a root `.env` based on [`docs/env.example`](docs/env.example) and add the needed credentials:

- `SONIOX_API_KEY` enables Soniox real-time speech recognition.
- `ANTHROPIC_API_KEY` enables Claude translation and meeting notes.

Provider calls may incur charges. Begin in mock mode and only add real keys when you intend to use the live providers. `TRANSLATE_PARTIALS=true` can roughly double translation cost. The manual smoke scripts in [`speech/README.md`](speech/README.md) call real services and are not part of the routine test suite.

### Notes settings

Defaults as in [`docs/env.example`](docs/env.example):

| Variable | Default | Meaning |
| --- | --- | --- |
| `LIVE_NOTES` | `true` | Enable the live draft |
| `ANTHROPIC_LIVE_NOTES_MODEL` | `claude-haiku-5-5` | Model for the live draft |
| `LIVE_NOTES_INTERVAL_MS` | `180000` | Minimum time between draft updates |
| `LIVE_NOTES_MIN_NEW_SEGMENTS` | `8` | New segments needed before an update |
| `LIVE_NOTES_TIMEOUT_MS` | `30000` | Timeout per live-draft call |
| `NOTES_TRANSLATION_TIMEOUT_MS` | `30000` | Timeout per notes translation |
| `SUMMARY_TIMEOUT_MS` | `240000` | Final notes timeout (name kept from v1) |

## Interface

The app bar has a theme selector (system / light / dark), remembered in the browser. The former A/A+/A++ text-size control was removed.

## Checks

```bash
npm run typecheck
npm test
npm run build
```

All three commands use local mocks or unit/integration fixtures; they do not require provider credentials.

Manual checks, not part of `npm test`: the load check `tests/scripts/load-check.ts` and the CSP browser check `tests/e2e/csp.e2e.ts` (see [`docs/DEPLOY.md`](docs/DEPLOY.md) §10).

### Browser e2e exploration

Drives the built UI in system Chrome against the mock backend:

```bash
npm run build -w frontend
npx tsx tests/e2e/explore.e2e.ts [scenario...]
```

Screenshots are written to `data/ui-review/`.

## Troubleshooting

- **Page does not load:** confirm `npm run dev` is still running and open `http://localhost:5173`.
- **Backend connection error:** check whether port 8787 is available and that the backend process started successfully. If you change `PORT` in development, point `BACKEND_URL` at the new backend URL. If you set `ALLOWED_ORIGINS` explicitly, include the origin used to open the app, including its port.
- **Side panel shows "Hata" / "Minuvo sunucusuna bağlanılamadı":** either the server is not running (start it with `scripts\start.cmd`) or `ALLOWED_ORIGINS` in `.env` does not include the extension. Append `,chrome-extension://ipamjgmklnicjihomadkbgkhpfbbmipj` to that line (or delete the line) and restart the server.
- `scripts\start.cmd` checks the extension origin after startup and prints `Eklenti bağlantısı: izinli` or a warning with the exact origin to add.
- **No microphone audio:** allow microphone access in the browser's site settings, check the selected input device, and reload before starting again.
- **No meeting/tab audio:** use Chrome or Edge desktop, select a browser tab, and check **Also share tab audio** in the share picker. Sharing a window is not equivalent to sharing a tab.
- **Provider authentication or quota error:** confirm the relevant key is present in the root `.env` and check the provider account's access/balance. Keys are not needed in mock mode.
- **Transcript files not where expected:** check `DATA_DIR` (relative paths resolve from the repository root); the default is `./data`.

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for system design and [`docs/DECISIONS.md`](docs/DECISIONS.md) for recorded technology decisions.
