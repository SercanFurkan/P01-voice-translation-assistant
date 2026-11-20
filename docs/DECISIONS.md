# Decisions

Owner: **architect**. Exception: anyone may append one line to section 4,
"Dependency log", when they add a dependency (CLAUDE.md rule). Only the architect
edits sections 1–3. To change a decision, message the architect and the team lead.

Research date: **2026-11-20**. Prices and features change often, so check them again
before committing money.

---

## 1. Speech-to-text (STT) service: **Soniox real-time (`stt-rt-v6`)**

### 1.1 Requirements that drove the choice
1. **Streaming Turkish**, with good quality on conversational meeting audio.
2. **Turkish and English mixed in ONE stream.** The default pair is TR ⇄ EN, and in a
   meeting the local user (mic) and remote people (tab) speak different languages.
   Code-switching also happens inside sentences ("deadline'ı cuma", "PR'ı merge ettim").
   We want one stream with per-word/segment language detection. Two parallel
   single-language streams would cost twice as much and produce garbage for the
   language that isn't being spoken.
3. Low finalisation latency: the ≤ 3 s target leaves STT about 1 s after the end of speech.
4. Price per hour, plus whether we can start without a large commitment.
5. Easy use from **Node** over a plain WebSocket (keys stay on the server).

### 1.2 Comparison

Legend: ✅ verified on the vendor's official page/docs · ⚠️ third-party, vendor-marketing or unclear source · ❓ not confirmed.

| Service / model | Streaming Turkish | TR+EN in one stream | Latency (claimed) | Streaming price / audio hour | Free credit | Node integration | Notes |
|---|---|---|---|---|---|---|---|
| **Soniox `stt-rt-v6`** | ✅ yes (60+ languages, real-time and async) | ✅ `language_hints: ["tr","en"]` + per-token `language` (language identification) | Finals on endpoint; `max_endpoint_delay_ms` 500–3000 is configurable ✅. Manual `finalize` ✅ | **$0.12** ✅ (identification and diarization included) | ❌ none for new sign-ups since Oct 2025 ✅ (pay-as-you-go) | Raw WS: JSON config + binary PCM, JSON tokens with `is_final` ✅. API key goes in the `Authorization` header ✅ | Vendor benchmarks put it first for Turkish ⚠️ (Soniox 8.9% vs Speechmatics 13.3%, Deepgram 15.4%, Google 17.3% WER on real-world audio, published by Soniox). 300 min max per stream ✅. Also offers native real-time translation ($0.18/h) |
| Deepgram Nova-3 | ✅ `tr` / `tr-TR`, streaming | ❌ Turkish is **not** in `language=multi` (code-switching) ✅. You must fix one language per stream | Sub-300 ms ⚠️. Interim results + endpointing ✅ | $0.29 (mono, $0.0048/min promo; regular $0.0077/min) ✅. Multilingual $0.35 | ✅ **$200**, no card, no expiry | Official SDK `@deepgram/sdk`, very mature | Turkish WER is weaker in third-party/vendor tables ⚠️ (Nova-2 10.9% vs Speechmatics 7.7% on FLEURS, published by Speechmatics). Best **fallback** if one language per session is acceptable |
| Speechmatics (Enhanced) | ✅ real-time Turkish | ❓ bilingual packs exist for some pairs; TR-EN not confirmed | Good ⚠️ | ~$0.24–0.43 (Pro tier) ⚠️ | Small monthly free tier (~2–4 h) ⚠️ | WS API + JS SDK | Best Turkish FLEURS figure, but from its own table ⚠️ (7.74% WER). 2–4× Soniox price |
| AssemblyAI Universal-Streaming | ❌ Multilingual covers en/es/de/fr/pt/it only ⚠️ | ❌ | ~300 ms ⚠️ | $0.15 (Multilingual); Universal-3.6 Pro Realtime $0.45 ⚠️ | some credit ⚠️ | Good SDK | Turkish streaming isn't confirmed, so excluded |
| Google Cloud STT v2 `chirp_3` | ✅ `tr-TR` GA, `StreamingRecognize` supported | ⚠️ multi-language config is limited | Medium | ~$0.96 list ⚠️ (calculator) | $300 GCP trial | gRPC + service account; streams capped at ~5 min, so rotation is needed | Heavier setup, ~8× the price |
| Azure AI Speech (real-time) | ✅ `tr-TR` | ⚠️ continuous language ID (candidate list) | Good | ~$1.00 list ⚠️ (page shows "$-") | F0: 5 h/month free ✅ | Speech SDK for JS (large) or WS | Most expensive; heavy SDK |
| ElevenLabs Scribe v2 Realtime (v3 Live is newer) | ❓ "90+ languages", Turkish not explicitly confirmed for realtime | ✅ auto language detection ⚠️ | ~150 ms ⚠️ | $0.28–0.39 ⚠️ | small plans | WS | Turkish realtime quality unverified |
| OpenAI `gpt-live-transcribe` / `gpt-realtime-whisper` | ✅ multilingual (Whisper lineage) ⚠️ | ✅ ⚠️ | Turn-based (VAD-committed). Partials are less granular | **$1.02** ($0.017/min) ⚠️ | — | Realtime API WS | ~8.5× Soniox price; built for voice agents |

### 1.3 Decision and rationale
**Soniox real-time, model `stt-rt-v6`, accessed from the Node backend over its raw WebSocket API.**

- It is the only low-cost option that handles **Turkish + English in a single stream** with
  per-token language identification. Bidirectional TR ⇄ EN translation can then pick the
  target language per segment. Deepgram would force one fixed language per session.
- **Price: $0.12/h**, the cheapest checked (Deepgram is about 2.4×, Speechmatics 2–4×,
  Google/Azure/OpenAI 8×+). A 1-hour meeting costs about $0.12 in STT.
- Turkish accuracy is reported as best-in-class. That claim comes from the vendor, so the
  speech role runs a small smoke test with real Turkish audio before MVP sign-off (task S6).
- Latency control: `enable_endpoint_detection` + `max_endpoint_delay_ms=1000` give a final
  ≤ ~1 s after the speaker stops. Non-final tokens give live partials.
- Integration is simple: one WS URL, one JSON config message, binary PCM16 16 kHz frames,
  JSON token responses. We use the `ws` package rather than a vendor SDK, which keeps
  dependencies minimal, gives full control over keepalive and reconnect, and lets us set
  the auth header.

**Trade-offs and risks**
- **No free credit**: the user must top up a small pay-as-you-go balance (a few dollars cover dozens of
  meeting hours). This is a spending decision, so the team lead must ask the user. Mitigation: full
  mock mode, so development and tests need **zero keys**.
- Vendor lock-in is limited by the `SttProvider` interface (`shared/src/protocol.ts`). **Fallback:**
  a `DeepgramSttProvider` (Nova-3, fixed source language, $200 free credit) can be added later
  behind `STT_PROVIDER=deepgram` without touching backend or frontend. It is not in the MVP.
- Soniox's native real-time translation was considered and **rejected for the MVP**. CLAUDE.md
  mandates Claude for translation, and Claude gives us control over context and terminology and
  produces consistent quality. It stays as a documented option if latency ever becomes a problem.
- Soniox is deprecating the `api_key` field in the config message (refused from 2027-01-15).
  We send the key in the `Authorization` header from day one.

Sources: [Soniox pricing](https://soniox.com/pricing) ·
[Soniox WebSocket API](https://docs.soniox.com/api-reference/stt/websocket-api) ·
[Soniox endpoint detection](https://docs.soniox.com/stt/rt/endpoint-detection) ·
[Soniox manual finalization](https://docs.soniox.com/stt/rt/manual-finalization) ·
[Soniox language identification](https://docs.soniox.com/stt/concepts/language-identification) ·
[Soniox supported languages](https://docs.soniox.com/stt/concepts/supported-languages) ·
[Soniox free-credit change](https://soniox.com/blog/2025-10-27-free-credits-update-for-soniox-api) ·
[Soniox vs Deepgram (Turkish)](https://soniox.com/compare/soniox-vs-deepgram/turkish) ·
[Deepgram pricing](https://deepgram.com/pricing) ·
[Deepgram models & languages](https://developers.deepgram.com/docs/models-languages-overview) ·
[Deepgram endpointing](https://developers.deepgram.com/docs/understand-endpointing-interim-results) ·
[Speechmatics Turkish](https://www.speechmatics.com/speech-to-text/turkish) ·
[Speechmatics pricing](https://www.speechmatics.com/pricing) ·
[AssemblyAI pricing](https://www.assemblyai.com/pricing.md) ·
[Google Chirp 3](https://docs.cloud.google.com/speech-to-text/docs/models/chirp-3) ·
[Azure Speech pricing](https://azure.microsoft.com/en-us/pricing/details/speech/) ·
[ElevenLabs Scribe v2 Realtime](https://elevenlabs.io/blog/introducing-scribe-v2-realtime) ·
[OpenAI gpt-realtime-whisper](https://developers.openai.com/api/docs/models/gpt-realtime-whisper)

---

## 2. Translation and summary: Claude API

| Use | Model (env var, default) | Settings | Why |
|---|---|---|---|
| Per-segment translation | `ANTHROPIC_TRANSLATION_MODEL=claude-haiku-5-5` ($0.10 in / $0.50 out per MTok) | `thinking: {type: "disabled"}`, short system prompt, ≤ 3 previous segments as context, `max_tokens` ≈ 300, streaming, no assistant prefill | Fastest/cheapest model. A meeting hour of translation costs ≈ $0.03 |
| End-of-meeting summary | `ANTHROPIC_SUMMARY_MODEL=claude-opus-5-5` ($4 / $20 per MTok, 1M context) | `output_config: {effort: "medium", format: {json schema}}`, streaming + `.finalMessage()`, beta `server-side-fallback-2026-07-01` with `fallbacks: "default"`; thinking cannot be disabled | Best quality for decisions and action items. A whole meeting fits in context with no chunking. ≈ $0.20 per meeting hour |

Rules: always check `stop_reason` before reading content. Haiku has no server-side refusal
fallback, so `stop_reason === "refusal"` maps to `TRANSLATION_REFUSED` (graceful degrade).
Do not use forced `tool_choice` (400) or the deprecated `output_format`.

Estimated total running cost: **≈ $0.35 per meeting hour** (STT $0.12 + translation $0.03 + summary $0.20).

---

## 3. Stack

| Area | Choice | Reason |
|---|---|---|
| Language | TypeScript 5.x, `strict: true` everywhere | CLAUDE.md. One language end to end; the shared contract is type-checked |
| Runtime | Node.js 20 LTS (installed v20.20.1) + npm | Already installed. `process.loadEnvFile()` is built in, so we don't need `dotenv` |
| Monorepo | npm workspaces: `shared`, `speech`, `backend`, `frontend`, `tests` | No extra tool (no pnpm/turbo/nx). Disjoint folder ownership per role |
| TS execution | No build step for server code. `tsx` runs backend TS directly; Vite/Vitest handle TS natively; `tsc --noEmit` for type-checking | `shared` is consumed as TS source, so nothing has to be compiled or kept in sync |
| Module resolution | `"module": "ESNext"`, `"moduleResolution": "Bundler"` in all packages | Works with tsx, Vite and Vitest. Extensionless imports allowed |
| Backend HTTP/WS | `node:http` + `ws` | Only ~7 REST routes, so no framework is needed. `ws` is the standard, battle-tested WS server and client |
| STT client | `ws` (raw Soniox protocol) | Lets us set the auth header and control keepalive/reconnect, with no vendor SDK |
| LLM client | `@anthropic-ai/sdk` | Official SDK: streaming, structured outputs, typed errors |
| Frontend | **Vite + React 19** (`react`, `react-dom`) | Live transcript = a keyed list where partials, finals and translations update by segment id, which declarative rendering handles cleanly. Vite gives a fast dev server, a WS proxy and AudioWorklet bundling. Vanilla TS was considered, but hand-written DOM diffing for the live list is more error-prone than 2 small deps |
| Styling | Plain CSS (CSS modules optional), no UI kit | Minimal deps |
| Tests | **Vitest** (one root `vitest.config.ts` with `test.projects`), so `npm test` runs everything | Native TS/ESM, same config style for Node and browser-ish code |
| Lint/format | Optional; not required for the MVP | Keep deps minimal |
| Storage | Local files under `DATA_DIR` (`./data`), no DB | MVP scope. Past-meetings list is post-MVP |

---

## 4. Dependency log

Format: `- <package> (<workspace>, runtime|dev): <one-line reason> — <role>, <date>`
Planned for the MVP. Add the line when you actually install the package; nothing else is pre-approved
without a line here.

- typescript (root, dev): type-checking for all workspaces — architect (planned), 2026-11-20
- vitest (root, dev): single test runner for all workspaces (`npm test`) — architect (planned), 2026-11-20
- @types/node (root, dev): Node typings for backend/speech/tests — architect (planned), 2026-11-20
- tsx (backend, dev+start): run TypeScript directly in Node 20 without a build step — architect (planned), 2026-11-20
- ws + @types/ws (backend & speech, runtime): WS server for browsers; WS client to Soniox with auth header — architect (planned), 2026-11-20
- @anthropic-ai/sdk (speech, runtime): official Claude client for translation and summary — architect (planned), 2026-11-20
- react, react-dom (+ @types/react, @types/react-dom) (frontend, runtime): declarative live transcript UI — architect (planned), 2026-11-20
- vite, @vitejs/plugin-react (frontend, dev): dev server with /api + /ws proxy, production build, worklet bundling — architect (planned), 2026-11-20
- concurrently (root, dev, optional): run backend + frontend dev servers with one `npm run dev` — architect (planned), 2026-11-20
- happy-dom (frontend, dev, optional): DOM environment for component tests, only if needed — architect (planned), 2026-11-20
- react, react-dom, vite, @vitejs/plugin-react, @types/react, @types/react-dom, happy-dom (frontend): installed as planned above — frontend, 2026-11-20
- @testing-library/react + @testing-library/dom (frontend, dev): render/query React components in tests the way users see them (accessible roles/labels); `dom` is its required peer — frontend, 2026-11-20
- typescript, vitest, @types/node@20, concurrently (root, dev): installed in B1 for type-checking, the single `npm test` runner, Node 20 typings and `npm run dev` — backend, 2026-11-20
- ws (backend, runtime) + @types/ws, tsx (backend, dev): WS gateway for browsers; run TS server code without a build step — backend, 2026-11-20
- ws + @types/ws (speech, runtime/dev), @anthropic-ai/sdk (speech, runtime): installed as planned above — Soniox WS client with auth header; official Claude client for translation/summary — speech, 2026-11-20
