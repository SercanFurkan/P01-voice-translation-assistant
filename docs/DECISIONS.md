# Decisions

Owner: **architect**. Exception: anyone may append one line to section 4,
"Dependency log", when they add a dependency (CLAUDE.md rule). Only the architect
edits sections 1–3 and 5–9 (second exception: speech fills the "Speaker-prefix token impact"
placeholder line in §5.1, task KS3). To change a decision, message the architect and the team lead.
New dependency lines go at the end of §4, directly above the §5 heading.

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

**Extra target languages (issue #10, protocol v3).** Every extra language is one more Haiku call per final segment, with the
same prompt and context as the primary translation. Arithmetic with the §5.1 assumptions and the estimator of
ARCHITECTURE 21.7 (150 tokens fixed + the sentence + 3 context lines; the translation is the output): a 10-word segment is
≈ 21 tokens, three context lines ≈ 63, so ≈ 234 input and ≈ 21 output tokens per call = 234 × $0.10/MTok + 21 × $0.50/MTok
= $0.0000339; × 900 segments per hour (15 per minute) = **$0.0305 ≈ $0.03 per extra language per meeting hour**
(the same as the primary line above, as expected). Two extras: ≈ +$0.06, meeting total ≈ $0.45 instead of $0.39 (§9.4).
Extras are skipped for sentences already in that language, so this is an upper bound. They are counted in the usage ledger
and the cost limit (§9) like the primary. Extras run on their own concurrency budget so they never delay the primary
(ARCHITECTURE §22.1); the price is up to 2 × concurrency − 1 = 5 simultaneous Haiku calls per meeting instead of 3, which
raises the per-meeting rate-limit use, not the cost.

> **Update 2026-11-23 (approved, §5):** the end-of-meeting summary becomes *Smart meeting notes*. Re-estimated with the
> current tokenizer, today's summary costs ≈ $0.33 per meeting hour, not $0.20 (the input repeats every sentence twice,
> as the original and the translation). §5 makes the notes input compact, adds cheap live notes on Haiku 5.5, and brings
> notes down to ≈ $0.22 per hour. For the summary/notes row, §5 replaces this table.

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
| Storage | Local files under `DATA_DIR` (`./data`) for sessions; SQLite (`node:sqlite`, `DATA_DIR/minuvo.db`) for accounts since issue #5 | Meeting tables move to the same database in issue #6 (§8; `STORAGE_BACKEND=db` default, folders only imported) |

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
- playwright (tests, dev): Playwright e2e click-through exploration of the UI in real Chrome, mock mode; not part of `npm test` — lead/qa, 2026-11-23
- @fontsource-variable/geist, @fontsource-variable/literata (frontend, runtime): self-hosted UI/heading fonts from DESIGN-BRIEF; OFL; no runtime request to Google — frontend, 2026-11-23
- react-router@^7 (frontend, runtime): routes, protected /app/* guard and in-app leave blocker for the Minuvo website — frontend-core, 2026-11-29
- gsap@^3 incl. ScrollTrigger (frontend, runtime): scroll-driven landing page story; reduced-motion falls back to a static page — frontend-core, 2026-11-29
- @fontsource-variable/epilogue, @fontsource-variable/nunito (frontend, runtime): self-hosted Minuvo heading and body fonts from the style lock (OFL, no Google request); replace geist and literata, which are removed — frontend-core, 2026-11-29
- three@0.187.0 + @types/three@0.187.0 (frontend, runtime + types): hand-built WebGL laptop scene and flowing-light shader for the landing; lazy-loaded chunk, no downloaded models — frontend-landing-v2, 2026-11-29
- docx (backend, runtime): pure-JS DOCX writer for the server-side export (headings, bullets, tables, RTL paragraphs) — backend, 2026-12-02
- fflate (backend, runtime): small deterministic ZIP writer (`zipSync`) for the NotebookLM bundle; tests also use it to unzip DOCX/ZIP — backend, 2026-12-02
- playwright-core (backend, runtime): drives a system headless Chromium to render the export HTML to PDF (`page.pdf()`); no browser download, same minor as `playwright` in tests — backend, 2026-12-02
- @fontsource/noto-sans, @fontsource/noto-naskh-arabic (backend, runtime): Noto fonts (OFL) read from disk and inlined as `data:` URIs so PDFs render Turkish, Cyrillic and Arabic offline — backend, 2026-12-02
- pdfjs-dist (backend, dev): extracts text from the rendered PDF in the smoke test ("ığüşöç İ"); legacy build because the default build needs Node 22 `Iterator` — backend, 2026-12-02. Raised to ^6.5.438 on 2026-12-03 for the high-severity advisory (arbitrary JS on opening a malicious PDF, affects <6.2.108); the test closes documents through the loading task in 6.x.

- nodemailer + @types/nodemailer (backend, runtime + types): SMTP sender for the email share (issue #9 proposes it); mature MIME multipart, attachments and header encoding; the transactional provider is chosen in #11 and plugs in as an `EmailSender` — backend, 2026-12-03

- node:sqlite (backend, built-in, no package): user store for accounts, login sessions and extension tokens (issue #5). Built into Node ≥ 22.13 without a flag, so `engines` drops Node 20 (now `^22.13.0 || >=24.0.0`). `better-sqlite3` was rejected because it needs a native build on every machine. `@types/node` stays at 20; `backend/src/db/node-sqlite.d.ts` declares the few members used until the typings are raised. Node still prints an ExperimentalWarning once at startup — backend, 2026-12-02

- react, react-dom, @types/react, @types/react-dom, vite, @vitejs/plugin-react (extension): same versions as frontend, for the side panel UI and the MV3 build (multi-page Vite build: service worker, offscreen, side panel, permission page). No @types/chrome: `extension/src/chrome.d.ts` declares the few chrome.* members used — integration, 2026-12-02

**Accounts: SQLite, scrypt, opaque cookie, 2026-12-02 (issue #5).** One SQLite file next to the session folders keeps
local setup at zero services; migrations are numbered SQL files run at startup (ARCHITECTURE §14.3). Passwords use
`crypto.scrypt` (N=2^15, r=8, p=1) instead of argon2, so there is no native dependency. The session cookie and extension
tokens are opaque random values stored only as SHA-256 hashes, so a database leak does not yield usable credentials.

**PDF rendering: headless Chromium (option A), 2026-12-02 (issue #7).** PDFs are rendered from the same HTML the export
doc model produces, through `playwright-core` driving a system Chromium. Rationale: Arabic shaping/RTL and print fidelity
(page breaks, tables, fonts) are weak in pure-JS PDF libraries, and the same HTML is reused by #8 (Google Docs).
Install weight for #11: Chromium or the headless shell takes ~100–300 MB on disk and ~100 MB RAM per render; the image must
install Chromium and its system libs (e.g. `npx playwright install --with-deps chromium-headless-shell`, or the distro
package with `PDF_CHROMIUM_PATH`). Without Chromium, PDF answers 503 and DOCX/ZIP still work. Render queue concurrency 2
plus a waiting list of 8 (further requests get a retryable 503 at once) bounds memory. The sandbox stays on (`PDF_CHROMIUM_SANDBOX=true`); root-in-container setups may need `false`.
- `frontend/scripts/shoot-meetings.mjs` (issue #15, dev-only screenshot script): no new dependency. It uses `playwright` from the `tests` workspace, hoisted to the root `node_modules`; it is not part of the app bundle.

---

## 5. Smart meeting notes — status: **approved by the user 2026-11-23**

User answers: live notes are on by default (`LIVE_NOTES=true`); the notes language can't be changed during the meeting.

The end-of-meeting summary (`MeetingSummary`: title, overview, key points, decisions, action items) becomes
**Smart meeting notes**: the important parts of the meeting, not a general recap. Notes contain a short overview,
**key points**, **decisions**, **action items** (who / what / when) and **open questions**. The user picks the notes
language (source, target or both; default Turkish). Notes download as Markdown and stay inside `transcript.md`.
Contract and plan: `ARCHITECTURE.md` §12. No new dependencies.

Prices were checked on 2026-11-23 on the [official pricing page](https://platform.claude.com/docs/en/about-claude/pricing)
and the [models overview](https://platform.claude.com/docs/en/about-claude/models/overview):

| Model | Input / MTok | Output / MTok | Notes |
|---|---|---|---|
| Claude Opus 5.5 `claude-opus-5-5` | $4 | $20 | Adaptive thinking always on (`thinking: disabled` → 400). Default effort `medium`. 1M context |
| Claude Sonnet 5.5 `claude-sonnet-5-5` | $2 | $10 | Default effort `high`. `disabled` is rejected; use `between_tools` to skip up-front thinking |
| Claude Haiku 5.5 `claude-haiku-5-5` | $0.10 (≤ 100k-token prompt) / $0.50 (> 100k) | $0.50 / $2.50 | Fastest. `thinking: disabled` allowed at effort ≤ `high`. Structured outputs supported |

Thinking tokens are billed as output. All three models support `output_config.format` (JSON schema) and `effort`.

### 5.1 Token assumptions (used in every table below)
- Speech: **150 words/min**, about **15 final segments/min** (≈ 10 words per segment).
- Current tokenizer: about 1.6 tokens per English word and 2.6 per Turkish word (Turkish is agglutinative). A mixed
  TR/EN meeting averages **≈ 2.1 tokens/word, so ≈ 315 tokens per minute of speech**. This is an estimate; task SN6 measures it.
- **Today's input format** sends every segment twice, as the original and its translation, plus a long prefix:
  `[seg-000123] [00:12:03] (tr) …` + `-> (en) …`. That's ≈ 1,000 tokens/min.
- **Compact input format (new)** sends originals only, as `[123] (tr) …` (the backend maps indices back to segment ids):
  ≈ 420 tokens/min. Opus reads every session language, so the machine translation adds no information, only cost.
- Fixed overhead per call (system prompt + structured-output schema): ≈ 800 tokens.
- Final notes output: visible JSON ≈ 1,300 tokens (30 min) / 1,800 (60 min). Thinking at `medium` is assumed ≈ 2,000 / 3,000.
  Today's summary has no open questions: ≈ 1,200 / 1,600 visible tokens.
- Live update (Haiku, thinking off), every 3 min: input ≈ 3,000 (overhead + previous notes + new segments + 3 context
  lines), output ≈ 1,000. That's 10 calls per 30 min and 20 per 60 min.
- **Speaker-prefix token impact (v3, ARCHITECTURE §17.4):** estimate ≈ +45–60 tokens/min (+11–14% compact input), see
  §7.4. Measured by speech on the fixture (task KS3): chars/min Δ ≈ +78 (+783 chars over the 10 min fixture, +13.3% of 5,885), tokens/min Δ ≈ +20–22 at 3.5–4 chars/token (≈ +2 tokens per line; ≈ +30 at the 15 segments/min assumed above, the fixture has 10), fixed per call ≈ +150 tokens system prompt and ≈ +170 schema (+589 / +669 chars), fixture `speech/scripts/notes-eval-fixture.ts` (100 segments, 3 speakers), offline character measurement, 2026-12-02
  **Measured with a real key (2026-12, `notes-eval.ts --speakers --yes` on the notes fixture, ≈ $0.05):** notes input tokens 4,323 → 5,484 (+26.9%), notes latency 7.1 s → 8.1 s, action-item owner correct 2/5 → 5/5. The measured delta is ≈ 2× the estimate above (+1,161 tokens on ~100 lines vs ≈ +550–650 predicted); the fixture's fixed overhead does not explain the gap alone. At the measured rate (≈ 8–9 tokens/line) a 60-min meeting (~900 lines) adds ≈ +7.9k input tokens to the final notes call, ≈ +$0.035 per meeting hour instead of +$0.02 (§7.4). Re-measure on a longer recording.

- **Moments, glossary and bookmarks token impact (issue #10, §5.7):** see §5.7 below.

### 5.2 Options compared (60-min meeting; cost = notes only)

| # | Method | Cost 60 min | Wait after "Stop" | Quality | Complexity | Verdict |
|---|---|---|---|---|---|---|
| A0 | **Today**: end only, Opus 5.5 `medium`, original + translation input | **$0.335** | ≈ 45–100 s, nothing shown meanwhile | High | Exists | Baseline |
| A | End only, Opus 5.5 `medium`, **compact input** | $0.200 | ≈ 40–90 s, nothing shown meanwhile | High (same model, same transcript content) | Low | Good, but no live value |
| B | Incremental only: rolling Haiku 5.5 updates, the last update is the final notes | $0.017 | ≈ 3–8 s | Medium. Rolling summaries drift, can't re-read early parts, and Haiku on a 1-hour synthesis misses or misattributes owners/deadlines | Medium | Rejected: notes are the meeting's lasting record, and quality matters most there |
| C | **Hybrid**: Haiku 5.5 live notes every 3 min + one Opus 5.5 final pass over the compact full transcript | **$0.216** | **Draft visible at 0 s** (≤ 3 min old), final ≈ 40–90 s | **Highest**: the final pass reads everything once, independent of the drafts | Medium–high | **Chosen** |
| D | End only, Sonnet 5.5 `medium`, compact | $0.100 | ≈ 20–45 s | Good (a little below Opus on long multi-speaker extraction) | Low | Fallback via env (`ANTHROPIC_SUMMARY_MODEL=claude-sonnet-5-5`) |
| E | End only, Haiku 5.5, compact | $0.005 | ≈ 10–20 s | Medium | Low | Rejected for final notes |
| F | Map-reduce (Haiku per chunk → Opus merge) | ≈ $0.12 | ≈ 30–60 s | High | High | Not needed: a 4-hour meeting is ≈ 100k compact tokens, far below the 1M context |

Wait times are estimates from output size and typical throughput. They are not measured yet (task SN6 measures them).

### 5.3 Decision
1. **Hybrid (C).** During the meeting, **Haiku 5.5** (`thinking: disabled`, `effort: medium`, structured output) updates
   a *live notes draft* at most every **3 min**, and only when ≥ 8 new final segments exist. There is one call at a
   time and none during silence. Each call sends only the previous notes + new segments (+ 3 context lines). At the end,
   **Opus 5.5** (`effort: medium`, structured output, server-side refusal fallback, as today) writes the **final notes**
   from the full compact transcript. It doesn't see the draft, so draft errors can't leak into the final notes.
2. **Compact transcript input** for every notes call: originals only, short numeric references, no timestamps.
   The backend computes times from the referenced segments. This cuts input tokens by ≈ 58%. It is the main reason
   the new design costs less than today while adding live notes and open questions.
3. **Language**: the final notes are **generated once, in the primary notes language**. Any other language
   (the "both" choice, or a change after the meeting) is produced by **translating the finished notes JSON with
   Haiku 5.5** (`ANTHROPIC_TRANSLATION_MODEL`). The translator receives a flat list of strings; structure, owners'
   names, ISO dates and source references are copied in code. Each translated variant is stored and never paid for twice.
4. Env names stay as they are (`ANTHROPIC_SUMMARY_MODEL`, `SUMMARY_EFFORT`, `SUMMARY_TIMEOUT_MS`), so the user's `.env`
   keeps working. They now configure the *final notes* call. `SUMMARY_TIMEOUT_MS` default 120 s → **240 s**
   (a 4-hour meeting must fit). New vars: `LIVE_NOTES`, `ANTHROPIC_LIVE_NOTES_MODEL`, `LIVE_NOTES_INTERVAL_MS`,
   `LIVE_NOTES_MIN_NEW_SEGMENTS`, `LIVE_NOTES_TIMEOUT_MS`, `NOTES_TRANSLATION_TIMEOUT_MS` (see `docs/env.example`).

**Language semantics (exact):**
- `notesLanguages` is an ordered list of 1–2 distinct languages, each equal to the session's source or target language.
  `[0]` is the **primary** language (generated by Opus). `[1]`, if present, is translated from the primary.
- **Default ("Turkish by default")**: if `tr` is the source or the target → `["tr"]`. Otherwise → `[targetLanguage]`.
  The target is the language the user chose to *read*, and it was also the v1 summary default and the design brief's
  choice (DESIGN-BRIEF §7.6). "Both" = `[default, the other session language]`, so tr⇄en gives `["tr","en"]`.
- **"Both" = generate + translate, never one call.** The primary language arrives first (`notes.ready`). The second
  language then shows as `pending` in `notes.status` and usually arrives **≈ 3–8 s later** (`notes.ready` again).
  The UI shows a skeleton only in the second language's column/block. A failure affects only that column, which gets its own retry.
- Chosen at setup. During the meeting it's read-only, and live notes are written in the primary language only
  (no live translation cost). **After the meeting** the user can switch to any session language or to "both". A
  missing variant is translated on demand (≈ $0.001, ≈ 3–8 s). The primary is never regenerated just because of a
  language change. "Regenerate" (retry) regenerates the primary and re-translates the variants.

### 5.4 Cost table (notes only, USD, list prices)

| Item | 30 min | 60 min |
|---|---|---|
| **Today** (Opus 5.5, original + translation input): in 30.8k / 60.8k, out 3.2k / 4.6k | **$0.187** | **$0.335** |
| Final notes (Opus 5.5 `medium`, compact): in 13.4k / 26.0k, out 3.3k / 4.8k | $0.120 | $0.200 |
| Live notes (Haiku 5.5, thinking off): 10 / 20 calls × (3.0k in + 1.0k out) | $0.008 | $0.016 |
| Second language ("both", or a switch after the meeting): Haiku translation ≈ 2.6k in + 2.0k out | $0.001 | $0.0013 |
| **New total, one language** | **$0.128** | **$0.216** |
| **New total, both languages** | **$0.129** | **$0.217** |
| Rejected: Opus writes both languages in one call (+1.8k output, +≈ 30 s wait) | +$0.026 | +$0.036 |
| Alternative D: Sonnet 5.5 final instead of Opus (incl. live) | $0.069 | $0.117 |

Whole meeting, 60 min: STT $0.12 + translation ≈ $0.03 + notes $0.22 ≈ **$0.37** (today ≈ $0.49 when re-estimated).
`LIVE_NOTES=false` saves $0.016/h. The longest meeting (240 min, compact ≈ 100k tokens) is ≈ $0.55 for final notes.

### 5.5 Rationale
- **Cost is lower than today** (−31% at 30 min, −35% at 60 min), even with live notes and open questions added, because
  compact input removes the duplicated translation text. Live notes cost ≈ $0.016/h, about 4% of the meeting's
  total cost, for a feature the user sees for the whole meeting.
- **Perceived end-of-meeting wait drops to ~0 s**: on "Stop" the latest draft is on screen immediately, and the final
  notes replace it ≈ 1 min later. The draft is also the **fallback** if the final call fails or times out (shown and
  downloadable, labelled "draft").
- **Quality stays at Opus level** for the artifact people keep. The final pass sees the whole transcript at once,
  in the original languages, with no machine-translation noise.
- **Translate instead of regenerate** for extra languages: ≈ 150× cheaper ($0.0013 vs ≈ $0.20) and ≈ 10× faster, with
  essentially the same content. Translating a list of short, structured items is an easy task for Haiku.
- Generate + translate also beats "one Opus call in two languages": that call would cost +$0.036, add ≈ 30 s and
  produce two independent texts that may disagree.

### 5.6 Risks and mitigations
| Risk | Mitigation |
|---|---|
| Token estimates (Turkish tokens/word, thinking volume) are assumptions | SN6 measures real usage on a 30-min fixture transcript (≈ $0.15, needs user approval). Logs report token usage per notes call (numbers only) |
| Opus final latency on long meetings | Draft is shown meanwhile; timeout raised to 240 s; levers: `SUMMARY_EFFORT=low`, or Sonnet 5.5 via env |
| Haiku live drafts can be wrong (e.g. an owner guessed) | Always labelled "draft", replaced by the final notes; prompt forbids invention; the final pass never sees drafts |
| Translated notes differ slightly from a native generation | Names, dates and references are copied in code, not by the model; "Regenerate" is still available |
| Haiku price jumps 5× above 100k-token prompts | Live prompts are bounded by design (previous notes + ≤ 300 new segments ≈ ≤ 15k tokens). Notes translation is ≈ 3k |
| Protocol change (v2) breaks a stale browser tab | `session.start` → `UNSUPPORTED_PROTOCOL_VERSION` → UI asks to reload. Frontend and backend ship together |
| Old sessions on disk (`summary.json`, record v1) | Read-only conversion on load (ARCHITECTURE §12.7); old files are never rewritten |
| More calls send transcript text to Anthropic during the meeting | Same data and provider as per-sentence translation already uses; no new data category; nothing new in logs |

---

### 5.7 Token impact of key moments, glossary and bookmarks (issue #10; measured offline 2026-12-05)
Method: the prompts, schema and blocks as built, measured in characters on `speech/scripts/notes-eval-fixture.ts` (100
segments, compact transcript 5,885 chars) and converted at 3.5 chars/token (the §5.1 range is 3.5–4, so this is the upper
side). Prices: Opus 5.5 $4 / $20 per MTok, Haiku 5.5 $0.10 / $0.50 (§2). No real API call.

| Item | Measured | Tokens | Cost per meeting hour |
|---|---|---|---|
| Moments rule in the final system prompt | 314 chars | ≈ +90 in | |
| `moments` in the notes schema | 557 chars | ≈ +160 in | |
| Final output: ≤ 15 moments × ≈ 79 chars (one JSON entry) | ≈ 1,185 chars | ≈ +340 out (typical 8–10 moments ≈ +230) | final call: 250 × $4 + 340 × $20 per MTok ≈ **+$0.008** |
| Live calls (20 per hour): rule + schema ≈ 225 in, previous draft ≤ 8 moments ≈ 180 in, new output ≈ 180 | | ≈ +405 in, +180 out per call | 20 × (405 × $0.10 + 180 × $0.50) per MTok ≈ **+$0.003** |
| **Moments total** | | | **≈ +$0.011** (notes ≈ $0.22 → ≈ $0.23 per hour) |
| Glossary block, 5 hits / 20 hits (the cap) in a notes call | 192 / 832 chars | ≈ +55 / +240 in | final: 20 hits + the 228-char sentence ≈ +300 in ≈ $0.0012; live 20 × 300 × $0.10/MTok ≈ $0.0006 |
| Glossary in a translator call, 3 hits | +354 chars | ≈ +100 in | $0.00001 per call per language; worst case (every segment matches) 900 × = **$0.009 per hour per language**, typically a quarter of that. No match = no change at all (byte-identical) |
| **Glossary total (worst case, one language)** | | | **≈ +$0.011** |
| Bookmarks: 473-char sentence + 5 bookmarks (352 chars) in the final call; the `bookmark` enum value adds ≈ 12 chars | ≈ 840 chars | ≈ +240 in, ≈ +30 out per bookmark moment | ≈ **+$0.002** with 5 bookmarks |

With no glossary hit and no bookmark the requests carry no extra block
(the translator and live-notes requests are byte-identical; the notes requests changed once, by the `moments` field and rule,
and their golden files were re-recorded for that). The numbers are character counts, not API usage: a real-service eval
is still pending the user's approval.

## 6. Live meeting integration — status: **proposed 2026-12-02 (issue #1), needs architect + lead review**

Question: how does Minuvo get the audio of a live Google Meet, Zoom or Teams meeting, "like an extension"? Today the web
app runs in a second tab and asks for `getDisplayMedia` with "Share tab audio" (ARCHITECTURE §4).

Research date: **2026-12-02**. Every cell is **V** (verified, source in the list below, checked on that date) or **U**
(unverified: estimate, community report or not documented). Spike reports: `docs/spikes/meet.md`, `zoom.md`, `teams.md`.

### 6.1 Comparison

| Criterion | A. Chrome MV3 extension (tabCapture + offscreen) | B. Self-hosted meeting bot (headless Chromium guest) | C. Vendor bot (Recall.ai) | D. Zoom RTMS / Meeting SDK raw data | E. Teams app-hosted media bot / Graph callTranscript | F. Google Meet Media API / REST API / Add-ons SDK | G. In-client panels (Meet add-on, Zoom Apps, Teams side panel) |
|---|---|---|---|---|---|---|---|
| Platforms covered | Meet, Teams web, Zoom web, any tab (V [S4]) | Meet first; Teams/Zoom web possible (U) | Meet, Zoom, Teams, Webex… (V [S12]) | Zoom only (V [S5]) | Teams only (V [S9]) | Meet only (V [S1]) | One platform each (V [S3]) |
| Desktop apps | No; desktop needs "share system audio" (§4.3) (V [S4]) | Yes: bot is a participant, host app irrelevant (U) | Yes (V [S12]) | Yes: RTMS runs server-side (V [S6]) | Yes (V [S9]) | Media API: yes, but turned off 2027-01-15 (V [S1]) | Yes, but UI only (U) |
| Setup friction | Install extension, click its icon in the meeting tab (V [S4]) | Paste meeting link; host admits guest from lobby (U) | Paste link / calendar; lobby admit (U) | Marketplace app + host enables RTMS per account (U) | Tenant admin consent, Azure deployment (V [S9]) | REST: OAuth + scope verification (U) | Marketplace install per platform (U) |
| Infra cost per meeting hour (on top of STT+LLM ≈ $0.37) | ≈ $0 (user's browser) (V: README cost model) | One Chromium per meeting: ~1 vCPU, ~1 GB RAM (U, to measure) | $0.50/h recording, +$0.15/h own transcription (V [S12]) | RTMS 0.01 credit/min ≈ $0.60/h without transcription (U: Zoom staff forum reply [S8], not on a pricing page we could read) | Windows Server VM with public IP per instance (V [S9]); price U | Media API: n/a after 2027-01-15 (V [S1]) | n/a |
| Platform review / approval | Chrome Web Store review (U) | None, but ToS risk (U) | Vendor handles it (U) | Zoom Marketplace review + Developer Pack (V [S8]) | Tenant admin consent for Graph permissions (V [S9], [S11]) | Restricted scopes need verification (V [S1] guides) | Marketplace review per platform (U) |
| What participants see | Nothing; only the extension user knows → consent UI needed (#3) (U) | A participant "Minuvo Notetaker" (U) | A bot participant (V [S12]) | Zoom shows that an app is accessing meeting content (U) | Bot participant; transcript only if Teams transcription is on (V [S11]) | Media API showed a notice and anyone could stop it (V [S1]) | Panel visible to the user (U) |
| Speaker identity | Not in the audio; DOM scraping of active speaker / names (U, #3) | Same DOM scraping as A (U) | Per-participant speaker events (U) | Multi-stream: up to 3 active speakers per 20 ms; names reported empty in some versions (V [S5], U [forum]) | App-hosted: active/dominant speaker ids (U); callTranscript has speaker names (V [S11]) | REST participants: displayName for signed-in and anonymous users (V [S2]) | n/a |
| Latency | Same as today (≤ 3 s target) (V: DURUM live test) | Adds bot→server hop, small (U) | Real-time stream, vendor-dependent (U) | 20 ms frames, send interval ≥ 20 ms (V [S5]) | 20 ms frames (U) | Post-meeting only (REST) (V [S2]) | n/a |
| Maintenance risk | Medium: Chrome API changes; Meet/Teams DOM for names (U) | High: Meet/Zoom UI changes break joining; ToS (U) | Low for us, vendor lock-in and per-hour cost (U) | Medium: young API, forum reports of metadata issues (U) | High: C#/.NET + Windows runtime, new owner role; Microsoft says not recommended for AI agents (V [S10]) | Media API: dead (V [S1]) | Low, but no audio (U) |

### 6.2 Decision (proposed)

1. **Build first: A, the Chrome MV3 extension** (issue #2). It covers Meet, Teams web and Zoom web with no per-hour cost
   and no platform approval beyond the Web Store, reuses the existing `/ws` protocol, and keeps the ≤ 3 s latency.
2. **Second: D, Zoom RTMS**, only after the user approves Developer Pack spend and a prototype confirms the audio format,
   per-speaker streams and names (spike B). It is the only official way to reach Zoom **desktop** meetings.
3. **Deferred, with exit criteria:**
   - **B, self-hosted Meet bot:** reopen only if a prototype in a team-owned meeting joins ≥ 9 of 10 times, uses
     ≤ 1 vCPU / 1 GB per meeting, and Google's terms for automated guests are confirmed acceptable.
   - **C, vendor bot:** reopen if desktop-app coverage becomes a must for Meet/Teams before our own bot exists; budget
     $0.50–0.65 per meeting hour.
   - **E, Teams media bot:** reopen only if the team accepts a C#/.NET + Windows Server service and a new owner role.
     **Graph callTranscript** (post-meeting import) can come earlier with issue #8-style OAuth, when a customer asks.
   - **F, Meet Media API:** closed. It is turned off on 2027-01-15. **Meet REST** is kept for post-meeting names and
     transcript/smart-notes import (#3).
   - **G, in-client panels:** reopen as UI shells only after A ships; none gives live audio.
4. The expected outcome in the issue is confirmed: extension first, Zoom RTMS second if spike B is positive, Meet bot only
   if spike A is positive, Teams media bot deferred.

### 6.3 Calendar (design only; implementation in issue #3 phase D)

- Worth building in **reminder mode** first: read-only Google Calendar / Microsoft 365 events with a Meet, Zoom or Teams
  link; the extension shows "Your meeting starts in 2 min — open Minuvo". Scopes: `calendar.events.readonly` (Google),
  `Calendars.Read` (Microsoft). Tokens stored per user (accounts from #5).
- **Bot auto-join mode** only if B or C ships. Not designed now.

### 6.4 Sources (checked 2026-12-02)

- [S1] Google Meet REST API release notes — https://developers.google.com/workspace/meet/release-notes
- [S2] Meet REST `conferenceRecords.participants` — https://developers.google.com/workspace/meet/api/reference/rest/v2/conferenceRecords.participants
- [S3] Meet add-ons quickstart — https://developers.google.com/workspace/meet/add-ons/guides/use-SDK
- [S4] Chrome `tabCapture` reference — https://developer.chrome.com/docs/extensions/reference/api/tabCapture
- [S5] Zoom RTMS media parameters — https://developers.zoom.us/docs/rtms/media-parameter-definition/
- [S6] Zoom RTMS working with streams — https://developers.zoom.us/docs/rtms/meetings/work-with-streams/
- [S7] Zoom webhooks (signature) — https://developers.zoom.us/docs/api/webhooks
- [S8] Zoom Developer Forum, staff answer on RTMS credits — https://devforum.zoom.us/t/rtms-credit-consumption-per-minute-and-whether-the-initiating-participant-needs-a-paid-plan/145391
- [S9] Teams application-hosted media bot requirements — https://learn.microsoft.com/en-us/microsoftteams/platform/bots/calls-and-meetings/requirements-considerations-application-hosted-media-bots
- [S10] Teams real-time media concepts ("not recommended for AI agent scenarios") — https://learn.microsoft.com/en-us/microsoftteams/platform/bots/calls-and-meetings/real-time-media-concepts
- [S11] Microsoft Graph `callTranscript` get — https://learn.microsoft.com/en-us/graph/api/calltranscript-get
- [S12] Recall.ai pricing — https://www.recall.ai/pricing

---

## 7. Speakers (protocol v3, issue #4) — status: **implemented 2026-12-02, real-service eval pending**

Contract and plan: `ARCHITECTURE.md` §17. **No new dependencies** (the eval script reuses `ws` and the existing
script helpers; the assignment solver is ~40 lines of our own code).

### 7.1 Soniox speaker diarization: facts checked 2026-12-02
Legend as in §1.2: ✅ verified on the vendor's official page · ❓ not confirmed.

| Fact | Status | Source |
|---|---|---|
| Config flag `enable_speaker_diarization: true` (boolean) in the first WS message | ✅ | Diarization concept page; WebSocket API reference |
| Token field `speaker` (optional string, e.g. `"1"`, `"2"`), "Speaker label (if diarization enabled)" | ✅ | WebSocket API reference |
| Up to 15 speakers per transcription session; accuracy drops with many similar voices | ✅ | Diarization concept page, feature page |
| Real-time has higher attribution errors than async; temporary speaker switches stabilize with more context | ✅ | Diarization concept page, feature page |
| Endpoint detection and manual finalization force early finalization and lower diarization accuracy | ✅ | Diarization concept page |
| The API reference's example config uses `model: "stt-rt-v6"` with `enable_speaker_diarization: true` and shows a token with `"speaker": "1"`; the v6 release note (2026-11-03) says "Improved meeting transcription and speaker diarization for AI note taking" | ✅ (indirect) | WebSocket API reference; Models changelog |
| A per-model feature table that states real-time diarization support for `stt-rt-v6` | ❓ none exists; the eval confirms it empirically | Models page |
| Labels restart per stream (a new connection is a new "transcription session") | ❓ inferred from "per transcription session"; the design assumes it (safe either way) | — |
| Whether diarization adds finalization latency | ❓ measured by the eval (`off@1000` vs `on@1000`) | — |
| `stt-rt-v5` is deprecated and removed 2026-12-15 (routes to v6); we already use v6 | ✅ | Models page |
| **Price: real-time $0.12 per audio hour (async $0.10); "Speaker diarization, language identification, and smart formatting are bundled into the hourly rate"** | ✅ | Pricing page; diarization feature page FAQ |

So turning diarization on does **not** change the STT price (confirms §1.2).
Sources: [diarization concept](https://docs.soniox.com/stt/concepts/speaker-diarization) ·
[WebSocket API](https://docs.soniox.com/stt/api-reference/websocket-api) ·
[models](https://docs.soniox.com/stt/models) ·
[diarization feature page](https://soniox.com/speech-to-text/features/diarization) ·
[pricing](https://soniox.com/pricing)

### 7.2 Default and the eval that decides it
- `DIARIZATION=false` until the real eval (`speech/scripts/diarization-eval.ts`, ARCHITECTURE §17.6) has run on at
  least one labelled 2–5 min recording with 2–3 speakers. Running it needs the user's approval.
- **Pre-registered rule.** Default becomes `true` (with `STT_MAX_ENDPOINT_DELAY_MS=1000`) only if `on@1000` gives, on
  every recording: duration-weighted attribution accuracy ≥ 85%; hypothesis speaker count within ±1 of the reference;
  p95 `pipelineMs` ≤ 3000 ms (with `--translate`; without it p95 `sttFinalMs` ≤ 1300 ms); and p95 `sttFinalMs` at most
  300 ms worse than `off@1000`. If only `on@2000` reaches the accuracy bar, the default stays `false` and the user
  decides (2000 ms breaks the ≤ 3 s budget, ARCHITECTURE §7). Otherwise it stays `false`; v3 clients can still turn it
  on per meeting.
- **Eval cost:** STT $0.002 per audio minute. One 5-min recording × 3 runs (`off@1000`, `on@1000`, `on@2000`) ≈ $0.03,
  ≈ $0.04 with `--translate` (Haiku). Minimum (one 3-min recording) ≈ $0.02. Three 5-min recordings ≈ $0.12.
  Wall time ≈ 3 × recording length sequentially, or ≈ 1 × with `--parallel`.

### 7.3 Protocol versioning
- The server accepts v2 and v3 per connection and projects every message to the v2 shape by **whitelist** for v2
  connections. REST stays unversioned (additive fields only).
- `PROTOCOL_VERSION` stays 2 and `LATEST_PROTOCOL_VERSION = 3` is added, instead of bumping `PROTOCOL_VERSION`: the
  web app sends `PROTOCOL_VERSION`, and it must not silently claim v3 before #14 teaches it v3. The v2 message unions
  stay unchanged because the web reducer's exhaustive switch would stop type-checking (ARCHITECTURE §17.10 D1, D2).

### 7.4 Notes cost of speaker attribution (measured on the notes fixture 2026-12; cost table is an estimate)
Assumptions from §5.1 (≈ 420 compact tokens/min, ≈ 15 lines/min). A prefix like `Ayşe: ` or `Speaker 2: ` adds
≈ 3–4 tokens per line, so ≈ +45–60 tokens/min (+11–14% input). The `<speakers>` block, prompt rules and the larger
schema add ≈ 250 tokens per call; `ownerRef`/`speakerRefs` add ≈ 120 visible output tokens per final call.

**Measured (2026-12, real key, `notes-eval.ts --speakers --yes`, notes fixture, ≈ $0.05):**

| Metric | Without speakers | With speakers | Change |
|---|---|---|---|
| Notes input tokens | 4,323 | 5,484 | +26.9% |
| Notes latency | 7.1 s | 8.1 s | +1.0 s |
| Action-item owner correct | 2/5 | 5/5 | — |

The measured delta is ≈ 2× the estimate: +1,161 tokens on ~100 lines, against ≈ +550–650 predicted (+3–4 tokens/line plus
≈ 250 fixed). The short fixture's fixed overhead does not explain the gap alone; the measured per-line cost is ≈ 8–9
tokens/line. The cost table below keeps the original estimate rows; the measured-rate row gives the corrected figure.
Re-measure on a longer recording before relying on either number.

| Item (60-min meeting) | Change |
|---|---|
| Final notes (Opus 5.5): input +3.0–3.9k × $4/MTok, output +0.12k × $20/MTok (estimate) | ≈ +$0.015–0.018 |
| Final notes at the measured rate (≈ 8–9 tokens/line × ≈ 900 lines ≈ +7.9k input, +0.12k output) | ≈ +$0.035 |
| Live notes (Haiku 5.5, 20 calls × ≈ +360 input tokens) | ≈ +$0.001 |
| STT (diarization included in the price) | $0 |
| **Total (estimate)** | **≈ +$0.02 per meeting hour** (meeting total ≈ $0.37 → ≈ $0.39) |
| **Total (measured rate)** | **≈ +$0.03–0.035 per meeting hour** (meeting total ≈ $0.37 → ≈ $0.40–0.41; to be re-measured on a longer recording) |

With diarization off, every notes request is byte-identical to today, so the cost does not change.

### 7.4b Auto names from self-introductions
Rule-based detector ("my name is X", "benim adım X"; `AUTO_SPEAKER_NAMES`, default true) names a speaker live; a manual name always wins, two voices in one cluster show "A / B". No LLM, no new dependency (ARCHITECTURE §17.12).

### 7.5 Risks
| Risk | Mitigation |
|---|---|
| Real-time labels are wrong or unstable; endpointing lowers accuracy | Eval before the default changes; short-flip rule; majority speaker per segment; rename and merge; notes prompt says labels can be wrong and forbids guessing owners |
| Every reconnect / client resume / rotation restarts Soniox numbering, so one person becomes several speakers | Expected and namespaced (`s<n>:<label>`); merge is cheap and pushes to every view; #3 later names speakers from the meeting page |
| A model rejects the flag | If the session's first stream fails with `STT_BAD_REQUEST` before any final, it reopens once without diarization, silently for clients; the meeting continues unattributed |
| Personal data: display names of people who did not install the app | Names stay in `speakers.json` with the session, never logged at `info`, deleted with the session (#6); consent flow is #3 |
| Unchanged web app and future v3 changes | It stays on v2 (D1); the server strips by whitelist |

### 7.6 First real test (2026-12-17, 6 speakers, tab + mic, `stt-rt-v6`): changes
One line per change; evidence and the open provider-side issues are in the speech report of that day.
- **Backfill of pending labels** (backend, ARCHITECTURE §17.5, D11): the earlier finals of a label that reaches 1500 ms
  get its speaker and are re-sent (v3 only). Both null-speaker finals of the test were a new speaker's first line.
- **Short replies after a pause** (speech assembler, ARCHITECTURE §17.4, D10): a < 500 ms run of another speaker is a
  turn, not a flip, only if it starts after a ≥ 650 ms pause AND is a self-contained reply (a short answer such as
  yes/no/right/okay/sure/mhm/evet/hayır/tamam/peki, ≤ 3 words; in the middle of a segment also a run with its own
  sentence end, and then a pause after it too). Ordinary words after a pause stay in the sentence ("I think · maybe ·
  we should ship.", "We ship on · Friday."), so fragments are not translated alone. `STT_TURN_GAP_MS` (default 650,
  `0`/`off` = old behaviour) turns it off without a rebuild.
- **Soniox endpoint options, opt-in** (speech env): `STT_ENDPOINT_SENSITIVITY` (-1..1 → `endpoint_sensitivity`) and
  `STT_ENDPOINT_LATENCY_LEVEL` (0..3 → `endpoint_latency_adjustment_level`), both documented in the WebSocket API
  reference (supported by `stt-rt-v5`/`v6`). Unset by default, so the start message is byte-identical. Negative
  sensitivity = fewer endpoints = better diarization (docs: endpointing lowers diarization accuracy) but later finals;
  positive / higher level = the opposite. Not tuned without a real A/B run.
- **Not done, by the docs:** Soniox has no number-of-speakers / min-max speakers option (diarization concept page and API
  reference list only `enable_speaker_diarization`). Mid-utterance manual `finalize` to cut latency is not used: the
  docs say to finalize only after ≈ 200 ms of silence and that it "can significantly reduce diarization accuracy".

### 7.7 Post-meeting speaker pass with Soniox async (2026-12-17, user-approved)
- **Why.** The first real test showed real-time diarization undercounting (6 → 4) and mixing voices. Soniox states
  that real-time attribution is less accurate than async and that endpointing (which our ≤ 3 s budget needs) lowers it
  further (§7.1). The notes are produced after the meeting, so they can wait for a second, better attribution of the
  whole recording without touching live latency. No number-of-speakers option exists to tune instead (§7.6).
- **What.** At "End meeting" the session audio goes to `stt-async-v6` with `enable_speaker_diarization`; segments are
  re-attributed by time overlap before the final notes are generated (ARCHITECTURE §17.13). Live speaker ids are
  reused one to one so manual names survive; any failure or timeout keeps the live attribution.
- **Cost.** Async is **$0.10 per audio hour**, diarization included ([pricing](https://soniox.com/pricing), checked
  2026-12-17). A 1-hour meeting: live $0.12 + pass $0.10 → STT ≈ $0.22 (meeting total ≈ $0.39 → ≈ $0.49). Recorded in
  the usage ledger as cost only (`stt-async-v6` in `prices.ts`); free in mock mode (no pass).
- **Privacy.** Audio is now kept **temporarily**: a local temp file (`DATA_DIR/tmp-audio`, 0600, never served or
  committed) deleted when the pass ends, plus the uploaded copy at Soniox, deleted by us right after (Soniox otherwise
  removes files after 30 days). `POST_DIARIZATION=false` keeps no audio at all. The consent notice was updated to say
  so (new version, old one still accepted).
- **Limits.** File ≤ 300 min (Soniox); we cap at `POST_DIARIZATION_MAX_MINUTES` = 180. Upload is raw 16-bit PCM in a
  WAV container (≈ 115 MB per hour); compressing (FLAC/Opus) would need a dependency and is left for later.
- **No new dependency** (Node `fetch`, `FormData`, `fs.openAsBlob`).
- Sources: [async transcription](https://docs.soniox.com/stt/async/async-transcription) ·
  [create transcription](https://docs.soniox.com/api-reference/stt/transcriptions/create_transcription) ·
  [upload file](https://docs.soniox.com/api-reference/stt/files/upload_file) ·
  [get transcript](https://docs.soniox.com/api-reference/stt/transcriptions/get_transcription_transcript) ·
  [delete file](https://docs.soniox.com/api-reference/stt/files/delete_file) ·
  [limits](https://docs.soniox.com/stt/async/limits-and-quotas) · [models](https://docs.soniox.com/stt/models) ·
  [pricing](https://soniox.com/pricing).

### 7.8 Meeting page speakers beat voice separation (2026-12-17, user-approved)
- The meeting page knows who is speaking and their names; when exactly one participant covers ≥ 60 % of a segment it
  wins over diarization, otherwise diarization stays (fail-safe, no cost). Raw events stay in memory only (no
  `meeting-events.jsonl`), names are never logged; no new dependency (ARCHITECTURE §16.5).

---

## 8. Meetings on the database (issue #6) — status: **designed 2026-12-04**

Contract: ARCHITECTURE §20. Plan: `docs/issues/backlog/06-meetings-db-plan.md`. **No new npm dependency.**

### 8.1 Database access: `node:sqlite`, same file and connection as accounts
The meeting tables go into the issue #5 database (`DATABASE_PATH`) through the same `openDatabase` and migration runner.
One file keeps owner foreign keys real (`sessions.owner_id → users`), makes account deletion one cascade, and needs no
second backup. `better-sqlite3` stays rejected (native build, §4). Added pragma: `synchronous = NORMAL` (with WAL,
committed data survives a process crash; only power loss can drop the last transactions, like today's un-fsynced
appends). FTS5 is compiled into Node's SQLite (lead's probe on Node 22.23.5 / SQLite 3.54.1); a migration test asserts it.
Postgres stays issue #11's decision; the `MeetingRepository` / `SessionStore` interfaces keep that move local.

### 8.2 Search folding: a folded shadow column is always the indexed text
Probe (lead, 2026-12-04): `unicode61 remove_diacritics 2` folds `İ`→`i` and handles Arabic, but "ILIK" does not find
"ılık". So FTS5 indexes only `body_norm = foldForSearch(body)` and queries use the same function (ARCHITECTURE §20.4).
The fold maps **all four I forms (`I İ ı i`) to `i`** instead of Turkish lower-casing (`I`→`ı`): the segment language can
be wrong or missing, English text uses "I", and users type without Turkish letters ("isik" for "ışık"). It also strips
combining marks (Turkish/Latin diacritics, Arabic harakat and hamza seats, Cyrillic ё/й) and normalises tatweel and
alef/yaa variants. Price: a few extra matches (e.g. "kır" also finds "kir"); for meeting search recall matters more.
Snippets are cut from the original text with an offset map, so users never see folded text. Every query token is a
prefix term, because Turkish suffixes ("İstanbul'da", "toplantıda") must match the stem. Rejected: trigram tokenizer
(needs ≥ 3 characters, bigger index, no stem behaviour), a custom C tokenizer (impossible in `node:sqlite`).

### 8.3 `STORAGE_BACKEND` default `db`; the files path is removed in the next release
`db` is the default because the new screens (list, search, rename, account export) only exist there, and the importer
moves existing folders automatically at startup without touching them. `files` stays for exactly one release as a
rollback switch (new endpoints answer 503 there; per-meeting DELETE still works). Switching back to `db` later imports
the folders created meanwhile. The release after #6 deletes the files path; `FileSessionStore.load` remains only as the
importer's reader for old folders.

### 8.4 Pagination and ordering: opaque keyset cursors, newest first
Cursors are base64url JSON with the last row's sort key and a hash of the filters/query, so pages stay stable while
live meetings keep adding rows, and a cursor reused with other filters is a clean 400. Offset pagination was rejected
(duplicates and gaps as rows arrive). Search is ordered by meeting date and transcript position, not by bm25: a
relevance order has no stable keyset over growing data, and the screen answers "which meeting, when". bm25 can be added
later as a second mode without changing the hit shape.

### 8.5 Rendered files: on demand, no cache
In db mode no `transcript.md/.txt` or `notes.md` is written. The routes already render them from the session view on
every request, renders take milliseconds, and a stored copy would be one more place to delete. The §13.7 export LRU stays
the only cache and is evicted on deletion.

### 8.6 Deletion, account deletion, retention
- Hard delete, files first, then rows in one transaction, then related job/share rows and caches; a failed step can
  be repeated. Live meetings → 409. The importer's idempotency row (`legacy_imports`, an id only) survives, so a
  deleted meeting is never re-imported.
- Account deletion needs the password again; a wrong password answers **403** `INVALID_CREDENTIALS` (not 401, which
  the web app treats as "logged out"). Integrations are revoked best effort, then the user row cascades.
- Account deletion blocks the user first (`SessionManager.blockUser`): `session.start`/`session.resume` are refused
  with `INVALID_STATE` while it runs, so no new meeting can start during deletion. A failure unblocks in `finally`.
- `SESSION_RETENTION_DAYS` is **off by default** (deleting data must be the operator's explicit choice). When set, a
  job runs 60 s after start and then every 24 h, measures age from the meeting's end, applies to all meetings
  (ownerless too), skips live ones and is tested on a fake clock.

---

## 9. Going online (issue #11) — status: **designed 2026-12-04; hosting and email provider pending user approval**

Contract: ARCHITECTURE §21. Operations: `docs/DEPLOY.md`. Privacy draft: `docs/PRIVACY-DRAFT.md`. Plan:
`docs/issues/backlog/11-launch-readiness-plan.md`. **No new npm dependency** (`node:net` `BlockList`,
`perf_hooks.monitorEventLoopDelay`, `node:sqlite` `VACUUM INTO` are built in). Prices below were researched on
2026-12-04 and change often; check them again before paying for anything.

### 9.1 Scaling: one instance + SQLite (decided)
- Every live meeting is an in-memory `Session` holding an upstream Soniox socket, a 10 s audio ring buffer, the
  resume token and the translation queue (§9). Resume works only on the process that holds the session. Several
  instances would need sticky routing on a session id that today travels inside the first WS message, not in the URL.
- `node:sqlite` is synchronous and single-writer; it is fast for one process and keeps backups to one file.
- Expected launch load (tens of concurrent meetings): one meeting is ≈ 32 KB/s in and ≈ 32 KB/s out to Soniox plus a
  few small LLM calls; CPU work per meeting is small. A 2 vCPU / 4 GB VM covers that with room for PDF renders
  (Chromium ≈ 100 MB per render, concurrency 2, §4).
- Cost of the choice: no zero-downtime deploys (a backend restart ends running meetings, transcripts are kept) and no
  failover. Acceptable for a first public version; deploys go in quiet hours after checking metrics (DEPLOY.md §7).
- Path to several instances and the triggers to revisit: ARCHITECTURE §21.12 (sticky `?sid=`, Postgres behind the
  existing store interfaces, Redis/Postgres for limiters and jobs, pub/sub for `sendToUser` and listener links).
  **SQLite → Postgres: not now**; decided again when a §21.12 trigger fires.

### 9.2 Reverse proxy: Caddy recommended, nginx documented (decided, vendor-neutral)
Caddy gets and renews Let's Encrypt certificates by itself, proxies WebSockets without extra directives, and keeps
upgraded connections open until a side closes them. nginx needs explicit `Upgrade`/`Connection` headers and
`proxy_read_timeout` (default 60 s, so we set 3600 s; our heartbeats run every 10–15 s). Both configs are in
DEPLOY.md. Both are free software; neither is a paid service.

### 9.3 Hosting: options only — **pending user approval, nothing is created**
Requirements: an EU region (data location, PRIVACY-DRAFT), a persistent disk for SQLite, long-lived WebSockets,
2 vCPU / 4 GB, a daily off-host backup copy.

| Option | What | Rough monthly cost (to verify) | Notes |
|---|---|---|---|
| A | EU VPS, e.g. Hetzner Cloud (Germany/Finland), 2–4 vCPU / 4–8 GB | ≈ €6–20 + €0.50 IPv4 | Cheapest. Sources disagree after Hetzner's June 2026 price change, and new-order availability was reported as limited ([Better Stack review](https://betterstack.com/community/guides/web-servers/hetzner-cloud-review/), [findstack](https://findstack.com/resources/hetzner-price-increase-2026), [Hetzner price adjustment](https://docs.hetzner.com/general/infrastructure-and-availability/price-adjustment/)). We run Caddy + systemd ourselves |
| B | DigitalOcean Droplet in Frankfurt/Amsterdam, 2 vCPU / 4 GB | ≈ $24 (+ 20 % for their weekly backups, optional) | Listed price for 4 GiB / 2 vCPU ([pricing](https://www.digitalocean.com/pricing/droplets)); per-second billing since 2026-01-01. Same self-managed setup as A |
| C | PaaS with a volume, e.g. Fly.io (Frankfurt), one 2 GB machine + 10 GB volume | ≈ $12–20 + $1.50 volume + egress | Managed TLS, deploys from a Dockerfile; a volume attaches to one machine (fits §9.1). Pricing update effective 2026-10-01 lists shared-cpu-8x 2 GB at $17.56/month, volumes $0.15/GB ([pricing](https://fly.io/docs/about/pricing/), [update](https://fly.io/pricing-update/)) |

Extra for every option: a domain (≈ $10–20/year), off-host backup storage (object storage or a storage box,
≈ $1–6/month, to verify), the email provider (§9.10). Architect's suggestion, not a choice: A or B (a plain VM keeps
the topology of DEPLOY.md and costs least); C if the user prefers not to manage a server.

### 9.4 Cost per meeting hour and the default cost limit
From §5.4 and §7.4 (list prices): STT $0.12 + translation ≈ $0.03 + notes ≈ $0.22 + speaker attribution ≈ $0.02 (≈ $0.035 at the measured rate, §7.4) ≈
**$0.39 per meeting hour** (≈ $0.41 at the measured rate; ≈ $0.42 if US-only inference is chosen later: Anthropic charges 1.1× for
`inference_geo: "us"`, [docs](https://platform.claude.com/docs/en/manage-claude/data-residency)). Hosting at ≈ $25/month
adds ≈ $0.08 per meeting hour at 300 meeting hours/month. Suggested start value `DAILY_COST_LIMIT_USD=20` (≈ 50
meeting hours a day); the user sets the real value (it decides how much money can be spent per day).
Per-user defaults: 2 running meetings, 480 minutes/day (≈ $3.1/day worst case per user).

### 9.5 Usage records outlive meeting deletion (exception to the §20.3 rule)
`usage_sessions` has no FK to `sessions`: otherwise deleting meetings would reset a user's daily minutes and erase
cost accounting. The row has numbers only (no text, no title, no names). It is pseudonymised on account deletion
(`user_id → NULL`), included in the account export, and deleted after 400 days. Daily server totals carry no personal
data and are kept.

**Shared `translation_estimated` flag (decided):** one flag for translations and notes calls. It is 1 when any call was counted with the input-token estimate (unreported, failed, timed-out or aborted notes calls, and failed translations), so cost stays conservative and the flag shows which numbers are estimates.

### 9.6 Provider data retention and training (API traffic) — checked 2026-12-04
| Provider | Training on our API data | Retention of content | Location | Settings to apply | Confidence |
|---|---|---|---|---|---|
| **Anthropic** (Claude API: translation, notes) | Not used for training without express permission: "Retained data is never used for model training without your express permission." | Standard commercial retention: inputs/outputs deleted within 30 days (privacy center, seen only in a search snippet: **to verify by the user**). The docs say conversation content "is not retained by default; the exception is Covered Models, which require 30-day retention"; Covered Models are Fable/Mythos 5.x, **not** our models (Haiku 5.5, Opus 5.5). Flagged content: up to 2 years, even under ZDR. Structured outputs cache only the JSON schema for ≤ 24 h | Inference `global` (default) or `us` (1.1× price); workspace (at-rest) geo only `us` → **international transfer to the US** | Optional: Zero Data Retention via Anthropic sales (Haiku 5.5 / Opus 5.5 are eligible); create a dedicated workspace for Minuvo; DPA is part of the Commercial Terms (to read by the user/lawyer) | Confirmed on [API and data retention](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention) and [Data residency](https://platform.claude.com/docs/en/manage-claude/data-residency); 30-day figure from [privacy center article](https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data) via search, to verify |
| **Soniox** (real-time STT) | Not used for training (security and data-residency docs, via search results) | Real-time audio/transcripts processed transiently, not stored unless storage is requested (async API stores up to 30 days; we don't use it). Logs hold no content, only usage/billing | Default US endpoint; **EU region on request** (`stt-rt.eu.soniox.com`, needs an EU project and its own key; system/billing data may leave the region) | Request EU region in the Soniox Console ("Security & compliance" → region access) before launch if the user wants EU processing; then `SONIOX_WS_URL=wss://stt-rt.eu.soniox.com/transcribe-websocket` (path to verify) | **To verify by the user**: soniox.com could not be fetched from this environment; facts come from search-result summaries of [security and privacy](https://soniox.com/docs/stt/security-and-privacy), [data residency](https://soniox.com/docs/stt/data-residency), [privacy policy](https://soniox.com/policies/privacy-policy) |
| Email provider (§9.10) | — | Message logs/content per provider | — | Choose an EU-region provider or sign its DPA | to verify when chosen |
| Notion, Google (only when a user connects them, §18) | Their terms; data is sent at the user's request to the user's own workspace | Content stays in the user's Notion/Google account | Provider's | Nothing on our side beyond scopes (`drive.file`) | to verify by the user |

### 9.7 Backups: `VACUUM INTO` from a separate process (decided)
`VACUUM INTO` gives a consistent, compact single-file copy while the server keeps writing (WAL), works on every
supported Node/SQLite, and runs in its own process so the synchronous call never blocks the server. The copy is
verified (`integrity_check`, foreign keys, FTS) before it replaces the temp name. Schedule: daily 03:15 UTC plus before
every deploy; keep 14 local copies; off-host copy encrypted (operator's tool, e.g. restic or age + rclone), 30 daily +
12 monthly. Backups contain personal data: deleted meetings disappear from backups after the backup retention (stated
in the privacy draft). Restore drill monthly (DEPLOY.md §6). Rejected: copying the DB file (unsafe with WAL), the
`backup()` API of `node:sqlite` (only in newer Node 22 minors; same result).

### 9.8 FTS owner scope fixed now (decided)
The §20.14 limit (FTS matches across all users before the owner filter) becomes a denial-of-service risk once many
users share one synchronous SQLite: one short prefix query can block every live meeting. An indexed owner scope token
(ARCHITECTURE §21.13, migration 007) bounds work to the caller's own documents at the cost of one `rebuild` at migration
time. Rejected: an `UNINDEXED` owner column (still scans all matches), a per-session id prefilter (FTS still computes
the full match list).

### 9.9 Production check is strict (decided)
Besides the issue's `MOCK_MODE`/`AUTH_REQUIRED` rules the server refuses blank provider keys (they silently fall back
to mocks), `LOG_LEVEL=debug` (debug logs transcript text), `REQUIRE_CONSENT=false` (the privacy position relies on the
recording notice), a missing `TRUST_PROXY` (per-IP limits would be useless) and a missing `DAILY_COST_LIMIT_USD`.
- **P14 (decided):** a `TRUST_PROXY` entry with prefix length 0 (`0.0.0.0/0`, `::/0`) is refused in production, because it trusts every peer and lets clients spoof their IP; the message names the variable only. Split full ranges are not detected, so operators list proxy addresses only.
- **W7 (decided):** a non-loopback `HOST` in production is a warning, not an error, because the backend is meant to sit behind the local proxy.
`STORAGE_BACKEND=files` is only a warning so the #6 rollback switch stays usable in an emergency.

### 9.10 Email provider for share emails and the DNS records — **pending user approval**
`SmtpEmailSender` works with any SMTP provider (§4, nodemailer). Candidates the user may compare (prices not verified
in this session: the search failed): Amazon SES (pay per message, EU regions), Postmark (monthly plans), Brevo (EU
company, free daily quota). Requirements: EU data location or a DPA, SMTP submission on 587/465, DKIM signing for our
domain. SPF, DKIM and DMARC records: DEPLOY.md §9.

### 9.11 Metrics as JSON on a protected endpoint (decided)
`GET /api/metrics` returns the shared `MetricsResponse` (no dependency, easy to test). A Prometheus text format can be
added later as a second representation. Access: Bearer `METRICS_TOKEN` or direct loopback only; the proxy refuses the
path anyway.

## 10. Notes and languages (issue #10) — status: **implemented 2026-12-05, real-service eval pending**
Contract: `ARCHITECTURE.md` §22. Cost: §2 (extra languages) and §5.7 (moments, glossary, bookmarks).

### 10.1 Soniox context / custom vocabulary (checked 2026-12-05, lead research)
Sources: [context](https://docs.soniox.com/stt/concepts/context) and
[real-time transcription](https://docs.soniox.com/stt/rt/real-time-transcription).
- **Docs-verified:** the session config accepts a top-level `context` object next to `language_hints` with the optional
  sections `general` (key/value pairs), `text`, `terms` (string array, for transcription) and `translation_terms` (only for
  Soniox's own translation, not used). Maximum 8,000 tokens (≈ 10,000 characters), more returns `invalid_request`. The context
  is sent once at the start and used for the whole session (no update during it).
- **Wired:** when a session has a glossary, the start message gets `context: {terms: [...]}` with the glossary terms (unique,
  at most 500 terms and 8,000 serialized characters, `buildStartMessage` in `speech/src/stt/soniox/messages.ts`). Without a
  glossary the key is absent and the message is byte-identical to before (tests). It was a small additive change, so it is
  in this issue.
- **Data flow (privacy):** the glossary terms (the term texts only, no translations or notes) now also go to Soniox, in the start
  message of every meeting that has a glossary, besides the audio. Anthropic receives only the glossary entries that match
  the sentence (term, translation, note) and the bookmark notes of a notes request. Recorded in `docs/PRIVACY-DRAFT.md`
  (processor tables). A user who puts personal data into terms sends it to these processors.
- **Unverified:** the raw WebSocket key path in the API reference (not read) and the effect on recognition quality and price
  (not mentioned in the docs). Nothing was sent to the real service; no network in tests. A real-service eval (Turkish
  names and product terms with and without terms) needs the user's approval before the effect is claimed.

### 10.2 Decisions
- **No new dependencies** for issue #10 (CSV, the glossary matcher, the migration and the REST routes are plain code).
- Glossary matching reuses the Turkish-aware fold of the meeting search (§8.2) so "İstanbul", "ISTANBUL" and "istanbul" are one term.
- Bookmarks have no foreign key to `sessions` (the files backend has no such row); `MeetingDeletion` removes them explicitly (§8.6).
- Glossaries have a foreign key to `users` with `ON DELETE CASCADE` and are also deleted explicitly with the account.
- Key moments take their time from the first source segment, never from the model, and the model may not write the kind
  `bookmark` unless the request had bookmarks; the notes golden request files were re-recorded once for the `moments` field.
