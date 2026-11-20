# Architecture — P01 Voice Translation Meeting Assistant

Owner: **architect**. Status: v1 (MVP), 2026-11-20.
Shared contract (source of truth for every interface): **`shared/src/protocol.ts`** (package `@p01/shared`).
Decisions and their rationale: `docs/DECISIONS.md`. Env template: `docs/env.example` (to be copied to `/.env.example`).

If this document and `protocol.ts` disagree, `protocol.ts` wins. Tell the architect.

---

## 1. Overview

```
 Browser (frontend)                         Node backend (backend + speech packages)            Cloud
 ┌──────────────────────────┐   WS /ws      ┌───────────────────────────────────────────┐
 │ Mic  (getUserMedia)   ─┐ │  binary PCM   │ WsGateway ─► SessionManager ─► Session     │  WSS   ┌─────────┐
 │ Tab  (getDisplayMedia)─┼►│──────────────►│                 │   ├─ SttStream (speech) ──┼──────►│ Soniox  │
 │   Web Audio mix        │ │  JSON msgs    │                 │   ├─ TranslationQueue     │       └─────────┘
 │   AudioWorklet 16k PCM │ │◄──────────────│                 │   │    └─ Translator ─────┼─HTTPS►┌─────────┐
 │ UI: live subtitles,    │ │               │                 │   ├─ SessionStore (disk)  │       │ Claude  │
 │ status, downloads,     │ │  REST /api    │                 │   └─ Summarizer ──────────┼─HTTPS►│ API     │
 │ summary                │ │◄─────────────►│ HttpRouter (health, config, transcript, …) │       └─────────┘
 └──────────────────────────┘               └───────────────────────────────────────────┘
                                                         │ DATA_DIR=./data (transcripts, summaries)
```

**Security rule:** API keys exist only in the backend process (read from `.env`). The browser only
talks to our backend. It never calls Soniox or Anthropic directly and never receives a key or
temporary token. Logs never contain keys, and transcript text is logged only at `debug` level.

---

## 2. Components and responsibilities

| Component | Package / path | Role | Responsibility |
|---|---|---|---|
| Audio capture | `frontend/src/audio/` | frontend | Gets mic + tab streams, mixes them, downsamples to 16 kHz PCM16 mono in an AudioWorklet, emits 100 ms frames |
| WS client | `frontend/src/net/` | frontend | Typed protocol client: connect, `session.start`/`resume`, send audio, heartbeat, reconnect with backoff, buffers audio while offline (≤ 10 s) |
| UI | `frontend/src/ui/`, `frontend/src/state/` | frontend | Setup screen, live subtitle view (original + translation), status/errors, end flow, downloads, summary panel |
| HTTP server + router | `backend/src/http/` | backend | REST endpoints, serves `frontend/dist` in production mode, origin checks |
| WS gateway | `backend/src/ws/` | backend | Accepts `/ws`, validates messages (hand-written type guards against `@p01/shared` types), size limits, heartbeat, routes to sessions |
| Session manager / pipeline | `backend/src/session/` | backend | Session lifecycle, segment ids, audio-timeline mapping, STT reconnect policy, translation dispatch and concurrency, resume/snapshot, auto-end |
| Storage + export | `backend/src/storage/`, `backend/src/export/` | backend | Appends segments to disk, rebuilds sessions from disk, renders Markdown/TXT transcripts and summary Markdown |
| Config + logging | `backend/src/config.ts`, `backend/src/log.ts` | backend | Loads `.env` (`process.loadEnvFile`), validates env, logger with redaction |
| STT provider | `speech/src/stt/` | speech | `SttProvider` for Soniox (WS client, config, keepalive, token → partial/final segment assembly, error mapping) + mock |
| Translator | `speech/src/translate/` | speech | `Translator` on Claude Haiku: prompt, streaming, timeout, 1 retry, refusal handling + mock |
| Summarizer | `speech/src/summary/` | speech | `Summarizer` on Claude Opus: JSON-schema structured output, refusal fallback, validation + mock |
| Service factory | `speech/src/index.ts` | speech | `createSpeechServices(env)`: chooses real or mock per service |
| Shared contract | `shared/src/protocol.ts` | architect | All WS/REST types, provider interfaces, constants |
| Integration/e2e tests | `tests/` | qa | Black-box tests of the running backend (mock mode) and later the browser |

---

## 3. Data flow (one sentence, end to end)

1. **Capture**: The AudioWorklet emits a 100 ms `Int16Array` (1600 samples = 3200 bytes). The WS client sends it as a binary frame.
2. **Ingest**: The backend `Session` keeps `audioMsReceived` (byte count / 32) and writes the frame to the current `SttStream` (and to a 10 s replay ring buffer, §9.2).
3. **STT**: Soniox returns tokens. The speech module turns them into
   - `onPartial({text, language, startMs})`: the full current unfinished text, and
   - `onFinal({text, language, startMs, endMs, confidence})`: one finished segment (≈ a sentence).
   Segment boundaries (speech module): the `<end>` endpoint token, `<fin>` after a manual finalize, sentence-final
   punctuation in final tokens (`. ? ! …`), a comma once the segment is longer than 8 s, and a hard cut at a word boundary at 15 s.
4. **Segment ids** (backend): the first non-empty partial allocates the next id `seg-000001`, `seg-000002`, …
   Every partial update is sent as `transcript.partial {segmentId, revision++}`. A final closes that id and is
   sent as `transcript.final`. An empty partial is sent as `text:""` (the client removes it), and the id stays
   open for reuse. Stream-relative times are converted to session time (`+ streamOffsetMs`).
5. **Translation target** (backend), per final segment, where `L` is the detected language:
   - bidirectional: `L == target → source`; otherwise `→ target`. Unknown `L`: `→ target`, with `sourceLanguage: null`.
   - one-way: `L == target → skipped`; otherwise `→ target`.
6. **Translate**: `TranslationQueue` (per session, concurrency `TRANSLATION_CONCURRENCY=3`, no head-of-line blocking)
   calls `Translator.translate({segmentId, text, sourceLanguage, targetLanguage, context: last ≤ 3 finals})`.
   `onPartial` is forwarded as `translation.partial` (full text so far). The result is sent as `translation.final`; a failure as `translation.failed`.
7. **Screen**: the client reducer keys everything by `segmentId`, orders by `index`, and drops stale partial `revision`s.
   Translation messages may arrive out of order across segments, which is fine.
8. **Record**: every final segment and every translation outcome is appended to `segments.jsonl` (§9.4) as it happens.
9. **End**: `session.end` → drain (§10.2) → write `transcript.md`/`.txt` → `session.ended` (with download URLs) →
   summary starts → `summary.ready` | `summary.failed`. The summary is also stored and fetchable over REST.

---

## 4. Browser audio capture

### 4.1 Method
```
getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } })
getDisplayMedia({
  video: true,                       // required: Chrome rejects audio-only requests
  audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  systemAudio: "include",            // Windows Chrome: lets the user share whole-system audio (desktop Zoom/Teams workaround)
  selfBrowserSurface: "exclude",     // don't offer our own tab
  surfaceSwitching: "include",
  preferCurrentTab: false,
  // suppressLocalAudioPlayback: false (default). The user must still hear the meeting.
})
```
- After `getDisplayMedia` resolves, check `stream.getAudioTracks().length`. If it is **0**, the user did not
  tick "Share tab audio". Raise `TAB_AUDIO_NOT_SHARED` (warning), continue mic-only, and show a "Share tab audio
  again" button. We don't render the video track. Set `videoTrack.enabled = false`. Whether we can stop the
  video track without ending the audio capture must be checked in Chrome during task F2. If it can, stop it to save CPU.
- Listen for `ended` on the tab audio track (the user clicked "Stop sharing"). Raise `TAB_AUDIO_ENDED` (warning) and continue mic-only.
- Both calls need a **secure context** (HTTPS or `http://localhost`) and a **user gesture**, so both happen in the "Start" click
  handler. The `AudioContext` is created/resumed in the same gesture.
- Mic only is a valid mode in every browser. Tab only is also allowed (mic toggle off).

### 4.2 Mixing and conversion
```
micSource ─► GainNode(micGain) ─┐
                                ├─► AudioWorkletNode("pcm-encoder") ─► (Gain 0) ─► destination
tabSource ─► GainNode(tabGain) ─┘           │ port.postMessage(ArrayBuffer, [transfer])
                                            ▼
                                   main thread ─► ws.send(binary)
```
- `AudioContext` uses the **default device rate** (usually 48 kHz). Don't force `sampleRate: 16000`: Firefox fails when
  connecting MediaStreams with a different rate, and quality varies.
- Connecting both sources to one input sums them (Web Audio mixes automatically). Default gains are 1.0. Clip to [-1, 1] before conversion.
- The worklet downsamples to 16 kHz: a simple low-pass (e.g. a 2-pole IIR or a short FIR) followed by decimation (factor 3 at 48 kHz)
  or linear interpolation for non-integer ratios (44.1 kHz). Then Float32 → Int16 LE, and it batches **1600 samples (100 ms)** per message.
  Keep DSP in pure functions (`frontend/src/audio/dsp.ts`) so they can be unit-tested in Node.
- Route the worklet output through a zero-gain node to `destination` so the graph keeps pulling. The mic must never be played back.
- Bundle the worklet with Vite (e.g. `import url from './pcm-worklet.ts?worker&url'`, then `audioWorklet.addModule(url)`). Check this in F2.
- **Why mix, not two streams (MVP):** one STT stream is half the cost, and echo (below) can't produce duplicate segments.
  Per-source streams ("me" vs "others") are post-MVP and give us cheap speaker separation. The protocol already has
  `SegmentSource`, and adding them would need a framed audio header (protocol v2).

### 4.3 Constraints and caveats
| Browser | Mic | Tab audio |
|---|---|---|
| Chrome / Edge desktop (≥ 109) | ✅ | ✅ **only when sharing a *tab*** with "Share tab audio" ticked. Window/screen share has no audio on macOS. On Windows, "Entire screen" + "Share system audio" works |
| Firefox desktop | ✅ | ❌ getDisplayMedia ignores audio, so mic only |
| Safari (macOS / iOS) | ✅ | ❌ no display-media audio, so mic only |
| Mobile browsers | ✅ (mostly) | ❌ |

- Show a one-time notice when the browser isn't Chromium (`navigator.userAgentData?.brands`, fallback to UA). Always also check
  `getAudioTracks()` at runtime; never assume support.
- **Echo / double capture:** with speakers instead of headphones, the mic also picks up the remote voices that are already
  coming in through the tab. Because we mix, this produces a slightly delayed copy of the same voice in one stream (minor
  accuracy loss), not duplicate segments. `echoCancellation: true` on the mic helps, but Chrome's AEC doesn't reliably cancel
  audio from another tab. UI: show a "Use headphones for best results" hint when tab audio is active.
- Meeting desktop apps (Zoom/Teams desktop) can't be captured on macOS from the browser (post-MVP desktop app).
- The meeting app's own mute button doesn't affect our mic capture. We provide our own mic toggle, which stops sending mic audio (gain 0).

---

## 5. Folder structure and ownership

Ownership is **disjoint**: every path has exactly one owner role. Don't edit paths you don't own. Message the owner instead.

```
/                                   
├── package.json            backend   root: "workspaces", scripts (dev, test, typecheck, start)
├── package-lock.json       backend   (see note: others may change it only as a side effect of installing into their own workspace)
├── tsconfig.base.json      backend   shared compiler options; packages extend it
├── vitest.config.ts        backend   root Vitest config with test.projects = [speech, backend, frontend, tests]
├── .env.example            architect (template; content in docs/env.example, see note)
├── README.md               backend   how to run (dev, test, mock mode, keys)
├── CLAUDE.md, .gitignore, .claude/   team-lead (do not edit)
├── docs/                   architect ARCHITECTURE.md, DECISIONS.md (§4 of DECISIONS is append-only for everyone), env.example
├── shared/                 architect @p01/shared — types only
│   ├── package.json, tsconfig.json
│   └── src/protocol.ts
├── speech/                 speech    @p01/speech
│   ├── package.json, tsconfig.json, vitest.config.ts
│   ├── src/index.ts                createSpeechServices(env) — the only public entry
│   ├── src/errors.ts               SpeechError (implements ProviderError) + isProviderError()
│   ├── src/env.ts                  parse speech-related env vars + MOCK_FAULTS
│   ├── src/stt/soniox/             SonioxSttProvider, SonioxStream, protocol types, token assembler (segmenter)
│   ├── src/stt/mock/               MockSttProvider (scripted TR/EN sentences)
│   ├── src/translate/              ClaudeTranslator, prompt.ts, MockTranslator
│   ├── src/summary/                ClaudeSummarizer, schema.ts, prompt.ts, MockSummarizer
│   ├── scripts/                    manual smoke tools (stt-smoke.ts, translate-eval.ts) — need real keys, not in npm test
│   └── test/                       unit tests + fixtures (recorded Soniox token streams)
├── backend/                backend   @p01/backend
│   ├── package.json, tsconfig.json, vitest.config.ts
│   ├── src/main.ts                 entry: load config, createSpeechServices, createApp, listen, SIGINT/SIGTERM
│   ├── src/app.ts                  createApp(options) — programmatic start/stop (used by qa)
│   ├── src/config.ts, src/log.ts
│   ├── src/http/                   router, routes (health, config, sessions, transcript, summary), static files
│   ├── src/ws/                     gateway, message guards, heartbeat
│   ├── src/session/                SessionManager, Session, TranslationQueue, SttSupervisor (reconnect), AudioRingBuffer
│   ├── src/storage/                SessionStore (session.json, segments.jsonl, transcript/summary files)
│   ├── src/export/                 transcript-md.ts, transcript-txt.ts, summary-md.ts (pure functions)
│   └── test/
├── frontend/               frontend  @p01/frontend
│   ├── package.json, tsconfig.json, vite.config.ts, vitest.config.ts, index.html
│   ├── src/main.tsx, src/App.tsx
│   ├── src/audio/                  capture.ts, mixer.ts, pcm-worklet.ts, dsp.ts
│   ├── src/net/                    ws-client.ts, api.ts (REST)
│   ├── src/state/                  session reducer/store (segments by id)
│   ├── src/ui/                     components + styles
│   └── test/
├── tests/                  qa        @p01/tests — integration + e2e
│   ├── package.json, tsconfig.json, vitest.config.ts
│   ├── integration/                backend in mock mode via createApp + ws client
│   ├── e2e/                        (later) browser tests; Playwright only after lead approval + DECISIONS line
│   └── fixtures/                   PCM/WAV samples
└── data/                   runtime   gitignored (DATA_DIR). Nobody commits anything here
```

Notes
- **Root tooling** (`package.json`, `tsconfig.base.json`, `vitest.config.ts`, lockfile, README) is created by **backend in task B1**.
  Each role owns the `package.json`/`tsconfig.json`/`vitest.config.ts` in its own folder. A role adds dependencies only to its own
  workspace (`npm i <pkg> -w speech`). The root lockfile changes as a side effect, which is allowed. Commit it together with the
  package.json change. Root-level devDependencies go through backend.
- `.env.example`: the agent permission rules (`Read(./.env.*)`) stop agents from writing it, so the team lead copies
  `docs/env.example` to `/.env.example`. The architect keeps both in sync (docs copy first).
- Package imports: `@p01/shared` (all), `@p01/speech` (backend only), `@p01/backend` (`tests` only, via `createApp`).
  `frontend` imports **only** `@p01/shared`, and only browser-safe constants and types from it.
- The speech role's Claude API reference (TypeScript SDK, streaming, structured outputs):
  `/private/tmp/claude-501/bundled-skills/2.1.329/b8351af28ad8eedd488367ff237267dc/claude-api/typescript/claude-api/README.md`
  (plus `streaming.md` and `tool-use.md` in the same folder).

### 5.1 Tooling conventions
- `tsconfig.base.json`: `target ES2022`, `module ESNext`, `moduleResolution Bundler`, `strict`, `noUncheckedIndexedAccess`,
  `isolatedModules`, `verbatimModuleSyntax`, `skipLibCheck`, `noEmit`. Frontend adds `lib: DOM`, `jsx: react-jsx`.
  (`shared/tsconfig.json` is standalone for now; once B1 exists it may switch to `extends`. Architect does that.)
- Root scripts: `npm test` → `vitest run` (all projects). `npm run typecheck` → `tsc --noEmit` in every workspace.
  `npm run dev` → backend (`tsx watch src/main.ts`, port 8787) + frontend (Vite, port 5173, proxies `/api` and `/ws` to 8787).
  `npm start` → build the frontend, then the backend serves `frontend/dist` on 8787.
- `npm test` must pass with **no `.env` and no network** (mock mode). Tests that need real keys live in `speech/scripts/` and are never part of `npm test`.

---

## 6. Interface contracts

All types live in `shared/src/protocol.ts`. This section explains the semantics.

### 6.1 WebSocket `/ws`
- One WS connection = at most one session. JSON text frames hold `ClientMessage`/`ServerMessage` (discriminated by `type`).
  Binary frames hold raw audio (`AUDIO_FORMAT`: PCM s16le, 16 kHz, mono, no header, even length, ≤ 32,000 bytes; 3,200 bytes recommended).
- Origin must be in `ALLOWED_ORIGINS`, otherwise the HTTP upgrade is rejected with 403. Text frames over 64 KB → `INVALID_MESSAGE` and close.
- Heartbeat: the client sends `ping` every 10 s and expects `pong` within 5 s, otherwise it treats the connection as lost. The server
  also sends WS-level pings every 15 s and terminates sockets that don't answer within 30 s.

**Client → server**

| type | When | Server reaction |
|---|---|---|
| `session.start` | First message after connect | Validates the version, languages and audio format, opens STT, replies `session.started` + `status`. Errors (fatal): `UNSUPPORTED_PROTOCOL_VERSION`, `UNSUPPORTED_LANGUAGE`, `INVALID_AUDIO_FORMAT`, `STT_AUTH_FAILED`, `STT_QUOTA_EXCEEDED`, `SESSION_LIMIT_REACHED` |
| *(binary)* | After `session.started`/`session.snapshot` | Writes to the STT. Before that → `INVALID_STATE` (non-fatal, frame dropped) |
| `session.resume` | First message after a reconnect | Valid id + token and state `detached` → `session.snapshot` + `status`. Otherwise `SESSION_NOT_FOUND` / `RESUME_REJECTED` / `SESSION_ENDED` (fatal) |
| `session.end` | User pressed Stop | Drain, persist → `session.ended` → `summary.ready`/`summary.failed`. The socket stays open until summary messages are sent (or the client closes) |
| `translation.retry` | User clicked retry on a failed translation | Re-queues it. Unknown/not-failed segment → `INVALID_STATE` (non-fatal) |
| `ping` | Every 10 s | `pong {t, serverTime}` |

**Server → client**

| type | Meaning |
|---|---|
| `session.started` | `sessionId`, `resumeToken` (keep in memory/sessionStorage), effective `config`, `services` (real/mock), `downloads` |
| `session.snapshot` | Full state after resume; the client replaces its local state |
| `status` | `state`, `stt` (`connecting/connected/reconnecting/down`), `translation` (`ok/degraded/down`), `services`. Sent on change |
| `transcript.partial` | Full text of the open segment + `revision`. `text:""` removes it |
| `transcript.final` | `segment` (immutable except for translation). `translation.status` is `pending` or `skipped` |
| `translation.draft` | Only if `config.translatePartials`. Provisional translation of an open partial (show greyed out) |
| `translation.partial` | Streaming translation of a final segment (full text so far) |
| `translation.final` | Done. Includes `translationMs` and `pipelineMs` (estimated end of speech → translation done) |
| `translation.failed` | `error` (code + retryable). The UI shows the original with "translation unavailable" (+ retry) |
| `error` | `error` + `fatal`. Fatal means the session/operation is over. Non-fatal is a warning banner/toast |
| `session.ended` | `reason`, `durationMs`, `segmentCount`, `downloads`, `summaryStatus` |
| `summary.ready` / `summary.failed` | Summary result. Failure includes `retryable` (the UI shows a "Retry summary" button → REST POST) |
| `pong` | Heartbeat reply |

**Ordering guarantees (server):** for a given segment, `transcript.partial*` comes before `transcript.final`, which comes before
`translation.partial*`, which comes before `translation.final | translation.failed`. Segments finalize in `index` order. Translations of
different segments may complete out of order. `session.ended` comes after all `transcript.final`s. Translations still pending when
end drains (timeout 5 s) are sent as `translation.failed` (`TRANSLATION_TIMEOUT`) before `session.ended`.

### 6.2 REST (`/api`)
All JSON errors use the `ApiErrorResponse` shape. There is no auth in the MVP: the server binds to `127.0.0.1`, and the session id is an unguessable UUID.

| Method + path | Response | Notes |
|---|---|---|
| `GET /api/health` | 200 `HealthResponse` | Liveness + which services are mock |
| `GET /api/config` | 200 `ConfigResponse` | Languages, defaults, audio format, feature flags, limits |
| `GET /api/sessions/:id` | 200 `SessionInfoResponse` / 404 `NOT_FOUND` | Works for in-memory sessions and for sessions rebuilt from `DATA_DIR` |
| `GET /api/sessions/:id/transcript?format=md\|txt` | 200 `text/markdown; charset=utf-8` or `text/plain; charset=utf-8`, `Content-Disposition: attachment; filename="meeting-<yyyy-mm-dd-hhmm>-<id8>.<ext>"` / 400 / 404 | Available **during** (current state) and after the session. Includes the summary section if ready |
| `GET /api/sessions/:id/summary` | 200 `SummaryResponse` (`ready` or `failed`), 202 (`not_started` or `pending`), 404 | JSON |
| `GET /api/sessions/:id/summary?format=md` | 200 `text/markdown` attachment / 404 if not ready | |
| `POST /api/sessions/:id/summary` | 202 `SummaryRequestAccepted` / 409 `INVALID_STATE` if the session hasn't ended / 404 | (Re)generates. Result is pushed over WS if connected and is always available via GET |

Transcript formats (`backend/src/export/`; pure functions with golden-file tests):

```markdown
# Meeting transcript — 2026-11-20 14:03
- Session: 7f3c…
- Languages: Türkçe (tr) ⇄ English (en)
- Duration: 00:42:10

## Summary            ← only if ready (title, overview, decisions, action items table)

## Transcript
**[00:00:05] (tr)** Merhaba, herkese günaydın.
> **(en)** Hello, good morning everyone.
```
```text
[00:00:05] (tr) Merhaba, herkese günaydın.
           (en) Hello, good morning everyone.
```
Failed translation: `> (en) [translation unavailable]`. Skipped (already in the target language): no translation line.

### 6.3 Internal interfaces (backend ↔ speech)
Defined in `protocol.ts` §9: `SttProvider`/`SttStream`/`SttStreamHandlers`, `Translator`, `Summarizer`, `SpeechServices`,
`CreateSpeechServices`, `ProviderError`.

- `@p01/speech` exports exactly: `createSpeechServices: CreateSpeechServices`, `isProviderError(e): e is ProviderError`,
  and the mock classes (for unit tests in other packages): `MockSttProvider`, `MockTranslator`, `MockSummarizer`.
- **Selection:** `MOCK_MODE=true` makes every service mock. Otherwise each service is real only if its key is set
  (`SONIOX_API_KEY` for STT, `ANTHROPIC_API_KEY` for translator + summarizer). `modes` reports the result. At startup the backend logs
  `stt=soniox(real) translator=claude-haiku-5-5(real) …` (no keys) and the UI shows a "MOCK" badge for mock services.
- **Retry ownership:** `SttStream` never reconnects. The **backend** owns STT reconnect (§9.2). `Translator` and `Summarizer` own their
  own timeouts and retries (translator: 1 retry for retryable errors, with backoff of 300 ms or `retry-after` if ≤ 2 s; SDK `maxRetries: 0`
  so we control timing). The backend never retries a translation by itself, except on user `translation.retry`.
- **Errors:** everything rejects/emits `ProviderError` (`code`, `message`, `retryable`, `retryAfterMs?`). Mapping:
  Soniox 401/403 → `STT_AUTH_FAILED`; 402/insufficient balance → `STT_QUOTA_EXCEEDED`; 429 → `STT_RATE_LIMITED` (retryable);
  400 → `STT_BAD_REQUEST`; 5xx/network/unexpected close → `STT_STREAM_DROPPED` (retryable); connect failure → `STT_UNAVAILABLE` (retryable).
  Anthropic 401/403 → `LLM_AUTH_FAILED`; 429/529 → `*_RATE_LIMITED`/retryable; timeout → `*_TIMEOUT`; `stop_reason:"refusal"` → `*_REFUSED`
  (non-retryable); other → `*_FAILED`.
- **Translator implementation notes (speech):** model `ANTHROPIC_TRANSLATION_MODEL` (default `claude-haiku-5-5`),
  `thinking: {type:"disabled"}`, `max_tokens: 300`, `stream: true`. Short system prompt: "You are a professional meeting interpreter.
  Translate the user's sentence from {src|auto-detect} to {tgt}. Output only the translation. Keep names, numbers, code terms.
  Context lines are for reference only; do not translate them." Context goes into the user message (clearly delimited), and the
  sentence to translate comes last. No assistant prefill. If `stop_reason` is `max_tokens`, still return the text. If it is `refusal`,
  raise `TRANSLATION_REFUSED`. Return trimmed text with no quotes or labels.
- **Summarizer implementation notes (speech):** model `ANTHROPIC_SUMMARY_MODEL` (default `claude-opus-5-5`),
  `output_config: {effort: SUMMARY_EFFORT, format: {type:"json_schema", schema}}` with the schema mirroring `MeetingSummary` minus
  server fields (`sessionId`, `generatedAt`, `model`, `language`, which the code fills in). Uses beta `server-side-fallback-2026-07-01` with
  `fallbacks: "default"`, streaming + `.finalMessage()`, `SUMMARY_TIMEOUT_MS`. Check `stop_reason` before parsing, and validate the parsed
  JSON shape (drop invalid items rather than failing). Input: segments as `[hh:mm:ss] (lang) text` plus translations; the instruction is to
  write in `summaryLanguage`, extract decisions and action items (owner = person named in the meeting, or null; due = as stated, or null) and
  cite `sourceSegmentIds`. Zero segments → `TRANSCRIPT_EMPTY` without calling the API. No thinking control beyond effort (it cannot be disabled).
  No forced `tool_choice`.
- **Soniox implementation notes (speech):** `wss://stt-rt.soniox.com/transcribe-websocket`, `Authorization: Bearer <key>` header (not
  `api_key` in the config, which is deprecated). First message: `{model, audio_format:"pcm_s16le", sample_rate:16000, num_channels:1,
  language_hints, enable_language_identification:true, enable_endpoint_detection:true, max_endpoint_delay_ms, client_reference_id}`.
  Then binary frames. Tokens carry `is_final`; final tokens are sent once, and non-final tokens are re-sent and replaced. Special tokens `<end>`
  (endpoint) and `<fin>` (after `{"type":"finalize"}`) are boundaries and never part of the text. Send a keepalive control message when no audio
  has been sent for > 10 s (limit 40 s). Check the exact JSON on the "Connection keepalive" docs page. Graceful end: send an empty **text** frame,
  then wait for `finished: true`. Error JSON `{error_code, error_message}` is followed by a close. Max 300 min per stream, so the backend
  rotates the stream proactively at 280 min (§9.2 path, no user-visible gap). Diarization is off (post-MVP; manual finalize hurts it anyway).
- **Mocks (speech):** deterministic and offline. `MockSttProvider` turns received audio duration into scripted sentences, alternating TR and EN
  from a fixed script. It emits word-by-word partials every ~300 ms of audio and a final every ~3 s of audio, independent of audio content. It
  honours `MockFaults`. `MockTranslator` returns `"[<tgt>] <text>"` after `translateDelayMs` (default 50 ms), with streaming partials.
  `MockSummarizer` builds a valid `MeetingSummary` from the first segments (title "Mock summary", ≥ 1 decision, ≥ 1 action item).

### 6.4 Backend programmatic API (for qa)
`@p01/backend` exports `createApp(options)`:
```ts
interface CreateAppOptions {
  env: Readonly<Record<string, string | undefined>>; // parsed like process.env; PORT=0 → random port
  services?: SpeechServices;                          // default: createSpeechServices(env)
}
interface AppHandle { port: number; url: string; close(): Promise<void>; } // close() ends sessions gracefully
declare function createApp(options: CreateAppOptions): Promise<AppHandle>;
```
qa integration tests start the backend in-process with `MOCK_MODE=true`, `PORT=0`, `DATA_DIR=<tmp dir>`.

---

## 7. Latency budget (target: end of a spoken sentence → its translation visible ≤ 3 s)

| # | Stage | Budget | How |
|---|---|---|---|
| 1 | Capture + framing (worklet → WS send) | ≤ 120 ms | 100 ms frames (average wait 50 ms), transferable buffers, no extra batching |
| 2 | Browser → backend → Soniox network | ≤ 150 ms | Persistent WS both legs. `ws` sets TCP_NODELAY by default. No server-side buffering when the upstream is connected |
| 3 | STT finalisation after end of speech | ≤ 1,000 ms | `enable_endpoint_detection` + `max_endpoint_delay_ms=1000`. Punctuation-based splits on final tokens, so long monologues don't wait for a pause; max segment 15 s |
| 4 | Translation (Haiku, streaming) | ≤ 600 ms first token, ≤ 1,200 ms complete | Thinking disabled, system prompt < 150 tokens, ≤ 3 context lines, `max_tokens` 300, keep-alive HTTP agent (SDK default), concurrency 3 so a slow call never blocks the next segment, `translation.partial` streamed to the UI |
| 5 | Backend → browser + render | ≤ 100 ms | Small JSON messages; React state update keyed by id |
| | **Total (sum of budgets)** | **≈ 2.6 s** | Headroom ≈ 0.4 s |

Partials (live original text) show up ≈ 0.3–0.7 s after the words are spoken, independent of the above.

Additional levers (in order) if measurements exceed 3 s:
1. Lower `STT_MAX_ENDPOINT_DELAY_MS` to 700.
2. Turn on `TRANSLATE_PARTIALS=true`. The backend then sends `translation.draft` for an open partial with ≥ 6 words, unchanged for ≥ 700 ms, max one in flight per segment. This roughly doubles translation cost.
3. Fall back to Soniox native translation (see DECISIONS §1.3).

**Measurement:** for each segment the backend computes
`pipelineMs = (translationDoneWallClock − sessionStartWallClock) − segment.endMs` (an approximation that treats audio timeline time as wall time;
it includes STT + translation + server queueing). It sends `pipelineMs` in `translation.final`, logs p50/p95 per session at end
(info level, no text), and the qa integration test asserts `pipelineMs < 3000` with mocks (a pipeline-overhead regression check).
Speech task S6 measures the real numbers.

---

## 8. Error handling and user-visible behaviour

| Situation | Detection | System behaviour | User sees |
|---|---|---|---|
| Mic permission denied | `NotAllowedError` from getUserMedia | Session not started (unless tab-only) | Banner `AUDIO_PERMISSION_DENIED`: how to allow the mic in site settings + Retry |
| No mic device | `NotFoundError` | Same | `AUDIO_DEVICE_NOT_FOUND`; offer tab-only |
| Tab picker cancelled / "Share tab audio" not ticked | getDisplayMedia rejects, or 0 audio tracks | Continue mic-only | Warning `TAB_AUDIO_NOT_SHARED` + "Share tab audio" button with a 1-line how-to ("pick the **Chrome tab** and tick **Also share tab audio**") |
| Tab sharing stopped mid-meeting | track `ended` | Continue mic-only | Warning `TAB_AUDIO_ENDED` + re-share button |
| Unsupported browser for tab audio | UA brands + runtime check | Mic-only | Info notice `BROWSER_UNSUPPORTED` (Chrome/Edge needed for tab audio) |
| Browser WS drops | `close`/missed pong | **Client:** reconnect with backoff 0.5, 1, 2, 4, 8, 10 s… until `resumeGraceMs`; buffer ≤ 10 s of audio (drop oldest), flush after `session.snapshot`. **Server:** session → `detached`; STT stream ended gracefully (no billing while away); grace timer `SESSION_RESUME_GRACE_MS` | "Reconnecting…" status pill. Live text pauses; after resume the full state is restored from the snapshot. A gap > 10 s is marked "audio gap" |
| Grace expires | server timer | Auto end, reason `resume_timeout`: transcript + summary are still produced | On the next load, the session URL/downloads still work via REST |
| Backend restarts mid-session | resume → `SESSION_NOT_FOUND` | In-memory state is lost; `segments.jsonl` survives; REST rebuilds the transcript from disk | "Session lost on server. Transcript up to the interruption is available" + download buttons + "Start new session" |
| STT upstream drop (5xx/network) | `onClose(error, retryable)` | `SttSupervisor` reopens with backoff 0.25, 1, 2, 4, 8 s, then every 10 s while the client is connected. It replays audio received after the last final's `endMs` (ring buffer ≤ 10 s) into the new stream and shifts the timeline offset. The open partial is cleared (`text:""`) | Status `stt: reconnecting` (amber), then `connected`. If it stays down > 30 s: `down` (red) + non-fatal `STT_UNAVAILABLE`; the session stays usable for ending/downloading |
| STT auth / quota (401/402) | ProviderError non-retryable | No retry. On start it is fatal; mid-session the STT is `down` | Fatal banner: "Speech service key invalid/out of credit. Check SONIOX_API_KEY / balance". The transcript so far can still be downloaded |
| STT rate limited (429) | retryable | Backoff (respect `retryAfterMs`) | Same as drop |
| Translation timeout / 5xx / 429 | Translator rejects after its 1 retry | `translation.failed` (segment keeps its original). After 3 consecutive failures `status.translation = degraded`; after 10 consecutive `down`. Translation attempts continue for each new segment, and the first success → `ok` | Original shown + muted "translation unavailable — retry" link (`translation.retry`). Status pill amber/red |
| Claude refusal (translation) | `TRANSLATION_REFUSED` | Not retried | "[translation not available for this segment]" (no retry link) |
| LLM auth failure | `LLM_AUTH_FAILED` | Translation `down`; summary will fail | Fatal-style banner for translation: "Check ANTHROPIC_API_KEY" (STT keeps working) |
| Summary failure / timeout / refusal | Summarizer rejects | `summary.failed` (`retryable` per code); files still written without the summary | Summary panel: error + "Retry summary" (POST). Transcript downloads always available |
| Empty meeting | 0 segments at end | Summary skipped → `summary.failed TRANSCRIPT_EMPTY` (non-retryable) | "Nothing was transcribed" |
| Client → server buffer overflow | backend upstream not ready > 10 s | Drop oldest audio, non-fatal `AUDIO_BUFFER_OVERFLOW` | Warning toast "Some audio was skipped" |
| Disk write failure | fs error | Non-fatal `STORAGE_FAILED`; keep in memory, retry write at end | Warning: "Saving to disk failed. Download the transcript now" |
| Invalid client message | guard fails | `INVALID_MESSAGE` (non-fatal if parseable JSON, else fatal + close) | Dev-only console error |
| Server shutdown (SIGINT/SIGTERM) | signal | End all sessions (reason `server_shutdown`), persist, close sockets with 1001 | "Server stopped. Transcript saved" |

---

## 9. Session lifecycle and storage

### 9.1 States (`SessionState`)
```
         session.start                  WS drop                        grace expired
 (none) ───────────────► active ◄──────────────────► detached ───────────────────────┐
                            │      session.resume                                    │
                            │ session.end / max duration / shutdown                  │
                            ▼                                                        ▼
                         ending ──(drain ≤ 8 s total)──► ended  (summaryStatus: pending → ready|failed)
                            │
                            └──(unrecoverable)──► failed  (transcript still persisted)
```
- Sessions live in an in-memory `Map<SessionId, Session>`. Ended sessions stay in memory for 1 h, then are evicted (REST falls back to disk).
- Only one session can be active per WS connection. Multiple concurrent sessions per server are allowed (soft limit 5 → `SESSION_LIMIT_REACHED`).
- `MAX_SESSION_MINUTES` (240) → auto end, reason `max_duration`. The Soniox stream is rotated at 280 min.

### 9.2 STT supervision (backend `SttSupervisor`)
Tracks `streamOffsetMs` (session-timeline ms at which the current stream started) and `lastFinalEndMs`. It keeps an `AudioRingBuffer`
of the last 10 s of audio. On a drop it opens a new stream, sets `streamOffsetMs = lastFinalEndMs`, and replays the buffered audio from
`lastFinalEndMs` (capped at 10 s). That way speech that was not yet finalized isn't lost and isn't duplicated.

### 9.3 Ending (drain)
1. Stop accepting audio. `SttStream.end()` (≤ 3 s timeout, then `abort()`).
2. Wait for in-flight translations (≤ 5 s); leftovers → `translation.failed TRANSLATION_TIMEOUT`.
3. Write `transcript.md`, `transcript.txt`, `session.json` (state `ended`) → send `session.ended`.
4. Run the summary (`SUMMARY_TIMEOUT_MS`) → write `summary.json` + `summary.md`, rewrite `transcript.md` with the summary section →
   send `summary.ready` (or `summary.failed`).

### 9.4 Storage layout (`DATA_DIR`, default `./data`, **gitignored**)
```
data/sessions/<sessionId>/
  session.json        SessionInfo-like record (config, timestamps, state, summaryStatus); rewritten on change (write temp + rename)
  segments.jsonl      append-only events: {"kind":"segment", ...TranscriptSegment} | {"kind":"translation", segmentId, ...SegmentTranslation}
  transcript.md       written at end (rewritten when the summary is ready)
  transcript.txt      written at end
  summary.json        MeetingSummary
  summary.md          rendered summary
```
Audio is **never** stored. No database. A past-meetings list (post-MVP) can scan `data/sessions/*/session.json`.

---

## 10. Post-MVP hooks (not designed in detail; the MVP must not block them)
- **TTS of translations:** a new server message `translation.audio` (or client-side `speechSynthesis`) keyed by `segmentId`.
- **Speaker diarization:** Soniox `enable_speaker_diarization` → an optional `speaker` field on `TranscriptSegment` (additive change).
  Per-source streams (mic vs tab) → `SegmentSource` already exists; needs protocol v2 audio framing.
- **Desktop app:** wraps the same frontend (e.g. Electron/Tauri) and feeds system audio into the same `/ws` protocol.
- **Past meetings:** `GET /api/sessions` over `data/sessions/*`.

---

## 11. Implementation plan

Order: **contracts → skeletons with mocks → features → hardening.** Every task ends with its tests passing in `npm test`.
Dependencies between roles are noted as "needs".

### speech (owns `speech/`)
| # | Task | Files | Acceptance |
|---|---|---|---|
| S1 | Package skeleton, errors, env parsing, **all three mocks**, `createSpeechServices` | `speech/package.json`, `tsconfig.json`, `vitest.config.ts`, `src/index.ts`, `src/errors.ts`, `src/env.ts`, `src/stt/mock/*`, `src/translate/mock-translator.ts`, `src/summary/mock-summarizer.ts`, `test/*` | Mocks implement the `@p01/shared` interfaces (typecheck); selection logic tested (MOCK_MODE, missing keys); `MockFaults` honoured; deterministic outputs; zero network. **Unblocks backend B3.** Needs: B1 root tooling (or create a local vitest config and plug it in later) |
| S2 | Soniox token assembler (pure) | `src/stt/soniox/assembler.ts`, `test/assembler.test.ts`, `test/fixtures/*.json` | Turns a token stream into partial/final events following §3 (`<end>`, `<fin>`, punctuation, 8 s comma / 15 s hard split, majority language, confidence); final-before-next-partial ordering; ≥ 10 fixture cases incl. TR/EN code-switch |
| S3 | `SonioxSttProvider` WS client | `src/stt/soniox/provider.ts`, `stream.ts`, `messages.ts`, `test/soniox-provider.test.ts` | Tested against a local fake `ws` server: auth header sent (and key never logged), config message correct, binary passthrough, keepalive after silence, finalize, graceful end (empty text frame → `finished`), error JSON/close-code mapping → `ProviderError` codes, `onClose` exactly once |
| S4 | `ClaudeTranslator` | `src/translate/claude-translator.ts`, `prompt.ts`, `test/claude-translator.test.ts` | Injected fake SDK client: correct model/params (thinking disabled, no prefill), context formatting, streaming `onPartial`, timeout + 1 retry rules, refusal → `TRANSLATION_REFUSED`, 401 → `LLM_AUTH_FAILED`, abort signal respected |
| S5 | `ClaudeSummarizer` | `src/summary/claude-summarizer.ts`, `schema.ts`, `prompt.ts`, `test/claude-summarizer.test.ts` | Fake client: `output_config` with effort + JSON schema, fallback beta, `.finalMessage()`, `stop_reason` checks, JSON validation/repair (drop invalid items), `TRANSCRIPT_EMPTY` without a call, `sourceSegmentIds` preserved |
| S6 | Real-key smoke tools (manual, outside `npm test`) | `speech/scripts/stt-smoke.ts`, `translate-eval.ts`, `README` section | Streams a TR/EN WAV to Soniox at real-time speed and prints partial/final latency; translates 20 TR/EN fixture sentences and prints latency p50/p95. Results reported to the lead (needs user keys) |

### backend (owns root tooling + `backend/`)
| # | Task | Files | Acceptance |
|---|---|---|---|
| B1 | **Root tooling** + backend skeleton | `/package.json` (workspaces: shared, speech, backend, frontend, tests), `/tsconfig.base.json`, `/vitest.config.ts`, `/README.md`, `backend/package.json`, `tsconfig.json`, `vitest.config.ts`, `src/config.ts`, `src/log.ts`, `src/app.ts`, `src/main.ts`, `src/http/*` (health, config) | `npm install`, `npm test`, `npm run typecheck` work at the root; `GET /api/health` and `/api/config` tested; config loads `.env` if present (works without it); logger redaction tested (no `*_API_KEY` values ever printed). **Do this first: it unblocks everyone** |
| B2 | WS gateway | `src/ws/gateway.ts`, `guards.ts`, `heartbeat.ts`, `test/ws-*.test.ts` | Origin check, size limits, guards for every `ClientMessage`, ping/pong, `session.start` → `session.started` + `status` using mock services, binary-before-start → `INVALID_STATE`, fatal errors close the socket |
| B3 | Session pipeline | `src/session/session-manager.ts`, `session.ts`, `translation-queue.ts`, `test/session-*.test.ts` | With mocks: audio → partials (revisioned ids) → finals → translation (direction rules §3 step 5, concurrency, out-of-order completion) → `translation.final` with `pipelineMs`; `translation.retry`; translation health transitions. Needs S1 |
| B4 | Storage + export + transcript REST | `src/storage/session-store.ts`, `src/export/*`, `src/http/routes/sessions.ts`, `transcript.ts`, `test/*` | `segments.jsonl` appended per event; atomic `session.json`; md/txt golden tests (incl. failed/skipped translations); download headers; rebuild-from-disk works after a simulated restart |
| B5 | End + summary | `src/session/*` (end/drain), `src/http/routes/summary.ts`, `src/export/summary-md.ts`, tests | Drain order and timeouts §9.3; `session.ended` then `summary.ready`/`failed`; GET 200/202/404 semantics; POST retry 202/409; empty meeting → `TRANSCRIPT_EMPTY` |
| B6 | Resilience + lifecycle | `src/session/stt-supervisor.ts`, `audio-ring-buffer.ts`, resume handling, grace/max-duration timers, graceful shutdown, static serving of `frontend/dist`, tests | STT drop → reconnect + replay without duplicate/lost finals (mock faults); `session.resume` → `session.snapshot`; grace expiry → auto end; SIGTERM persists everything; `npm start` serves the built UI |

### frontend (owns `frontend/`)
| # | Task | Files | Acceptance |
|---|---|---|---|
| F1 | Vite + React skeleton + typed clients | `frontend/package.json`, `tsconfig.json`, `vite.config.ts` (proxy `/api`, `/ws` → 8787), `vitest.config.ts`, `index.html`, `src/main.tsx`, `src/App.tsx`, `src/net/ws-client.ts`, `src/net/api.ts`, `test/ws-client.test.ts` | WS client tested with a fake WebSocket: typed dispatch, ping/pong timeout → reconnect with backoff, resume with token, offline audio buffer (≤ 10 s, drop oldest). `npm run dev` shows the app. Needs B1 |
| F2 | Audio capture pipeline | `src/audio/capture.ts`, `mixer.ts`, `pcm-worklet.ts`, `dsp.ts`, `test/dsp.test.ts`, `test/capture.test.ts` | DSP unit tests (48k/44.1k → 16k, Int16 clipping, 1600-sample framing); capture error mapping to the client error codes (§8) with mocked `navigator.mediaDevices`; manual check in Chrome: Meet tab + mic produce frames; result of the video-track-stop check written in the task report |
| F3 | Setup + status UI | `src/ui/SetupPanel.tsx`, `StatusBar.tsx`, `Banners.tsx`, styles, tests | Languages/defaults from `/api/config`, bidirectional toggle, mic/tab toggles, Start/Stop, status pills (connection, STT, translation), MOCK badge, banner per error code with the texts from §8 |
| F4 | Live transcript view | `src/state/session-store.ts` (reducer), `src/ui/TranscriptView.tsx`, `test/session-store.test.ts` | Reducer handles every `ServerMessage` (stale revisions ignored, empty partial removes, snapshot replaces state, translation partial/final/failed/skipped/draft); subtitle layout (original + translation under it, language tag, timestamp); auto-scroll with "jump to live"; failed-translation retry link |
| F5 | End flow, downloads, summary | `src/ui/EndPanel.tsx`, `SummaryPanel.tsx`, tests | Stop → `session.end`; download md/txt buttons (also available during the session); summary pending/ready/failed + Retry (POST) + fallback polling GET every 3 s if the WS is closed; renders decisions and an action-items table (owner/task/due) |
| F6 | Polish + browser support | `src/ui/*`, `src/audio/*` | Non-Chromium notice + mic-only mode; headphones hint; re-share tab button; "audio gap" marker; keyboard-accessible controls; adjustable font size for subtitles |

### qa (owns `tests/`): for the lead's planning
| # | Task | Acceptance |
|---|---|---|
| Q1 | `tests/` workspace + happy-path integration (after B3/S1) | In-process `createApp` (MOCK_MODE, PORT=0, tmp DATA_DIR) + `ws` client streaming synthetic PCM: start → partial → final → translation.final (`pipelineMs < 3000`) → end → files exist → summary.ready; REST downloads match |
| Q2 | Fault integration (after B6) | Using `MOCK_FAULTS`: STT drop/reconnect without lost or duplicated segments, translation fail/refuse + retry, summary failure + POST retry, client reconnect/resume snapshot, grace expiry auto-end |
| Q3 | Browser e2e (optional, after F5) | Chrome with `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream --use-file-for-fake-audio-capture=<wav>`; needs lead approval for Playwright (DECISIONS line) |

**Suggested parallelism:** B1 first (small). Then S1 ∥ B2 ∥ F1. Then S2–S5 ∥ B3–B5 ∥ F2–F4. Then B6, F5–F6, Q1–Q2, S6 (with keys).
