# @p01/speech

Speech services behind the contracts in `shared/src/protocol.ts` §9. Public entry: `src/index.ts`
(`createSpeechServices`, `isProviderError`, `MockSttProvider`, `MockTranslator`, `MockSummarizer`).

| Folder | What |
|---|---|
| `src/stt/soniox/` | `SonioxSttProvider` (raw WebSocket), token assembler (segmenter), error mapping |
| `src/stt/mock/` | `MockSttProvider` (scripted TR/EN, driven by the amount of audio written) |
| `src/translate/` | `ClaudeTranslator` (Haiku, streaming), prompt, `MockTranslator` |
| `src/notes/` | Smart meeting notes (protocol v2): `ClaudeNotesGenerator` (Opus, final), `ClaudeLiveNotesUpdater` (Haiku, live drafts), `ClaudeNotesTranslator` (Haiku), compact transcript, schema/validation, mocks |
| `scripts/` | manual smoke tools (need real keys, never part of `npm test`) |

## Tests

```bash
npx vitest run --project speech      # unit tests: no network, no keys, deterministic
npm run typecheck -w speech
```

## Manual smoke tools (real keys, spends a little money)

Put the keys in `.env` at the repo root (`SONIOX_API_KEY`, `ANTHROPIC_API_KEY`), then:

```bash
# STT: stream a 16 kHz mono 16-bit WAV in real time, print finals + finalization latency p50/p95
npx tsx speech/scripts/stt-smoke.ts path/to/meeting.wav tr,en

# Translation: 20 TR/EN sentences, latency p50/p95 (target: <= 600 ms first token, <= 1200 ms complete)
npx tsx speech/scripts/translate-eval.ts
```

Convert any audio to the expected format with
`ffmpeg -i input.m4a -ar 16000 -ac 1 -c:a pcm_s16le meeting.wav`.

## Notes eval (manual, spends ≈ $0.15)
`npx tsx speech/scripts/notes-eval.ts` runs 10 live updates, the final notes and one translation on a synthetic
30-minute TR/EN transcript and prints latency and token usage per call. Needs `ANTHROPIC_API_KEY`; not part of `npm test`.

## Speakers (protocol v3, issue #4)
- `stt-smoke.ts <wav> tr,en --diarization` asks Soniox for speaker labels and prints the raw label of every final
  (labels are per stream and can change before they settle; the assembler splits a segment when another speaker talks
  for 500 ms or more). No extra STT cost.
- `notes-eval.ts --speakers` compares final notes without and with speaker attribution on a synthetic 10-minute meeting
  with known owners (about $0.05). Without `--yes` it only prints the plan and the prompt size delta.
- `diarization-eval.ts --audio a.wav --ref a.labels.txt [--translate] [--parallel] --yes` measures real diarization
  accuracy and latency (ARCHITECTURE §15.6, about $0.03 per 5-minute recording). Without `--yes` it only prints the
  plan and the cost and makes no network call. Audio and labels stay outside the repo.
