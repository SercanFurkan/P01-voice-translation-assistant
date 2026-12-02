/**
 * MANUAL smoke test for the real Soniox STT. Needs SONIOX_API_KEY (spends a little money). NOT part of `npm test`.
 *
 *   npx tsx speech/scripts/stt-smoke.ts <audio.wav> [tr,en]
 *
 * Streams a 16 kHz / mono / 16-bit WAV at REAL-TIME speed (100 ms frames), prints partials/finals,
 * and reports for every final: how long after the end of its audio it arrived (STT finalization latency),
 * plus p50/p95. Target (ARCHITECTURE §7): <= ~1000 ms.
 */
import { readFileSync } from 'node:fs';
import { AUDIO_FORMAT, AUDIO_FRAME_BYTES, AUDIO_FRAME_DURATION_MS } from '@p01/shared';
import type { LanguageCode, SttStream } from '@p01/shared';
import { parseSpeechEnv } from '../src/env';
import { SonioxSttProvider } from '../src/stt/soniox/provider';
import { assertPipelineFormat, fmtMs, loadDotEnv, parseWav, summarizeLatencies } from './lib';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const diarization = args.includes('--diarization');
  const [file, hintsArg] = args.filter((a) => !a.startsWith('--'));
  if (!file) {
    console.error('Usage: npx tsx speech/scripts/stt-smoke.ts <audio.wav> [language hints, default tr,en] [--diarization]');
    process.exit(2);
  }
  loadDotEnv();
  const env = parseSpeechEnv(process.env);
  if (!env.sonioxApiKey) {
    console.error('SONIOX_API_KEY is not set (add it to .env; get it at https://console.soniox.com -> API Keys).');
    process.exit(2);
  }
  const wav = parseWav(readFileSync(file));
  assertPipelineFormat(wav);
  const hints = (hintsArg ?? 'tr,en').split(',').map((s) => s.trim()) as LanguageCode[];

  const provider = new SonioxSttProvider({ apiKey: env.sonioxApiKey, model: env.sonioxModel, wsUrl: env.sonioxWsUrl });
  const latencies: number[] = [];
  const firstPartialLatencies: number[] = [];
  let t0 = 0;
  let lastFinalEnd = 0;
  const speakerTime = new Map<string, number>();
  const seenPartialFor = new Set<number>();

  const openedAt = Date.now();
  const stream: SttStream = await provider.openStream(
    { languageHints: hints, audio: AUDIO_FORMAT, maxEndpointDelayMs: env.maxEndpointDelayMs, clientReferenceId: 'stt-smoke', ...(diarization ? { diarization: true } : {}) },
    {
      onPartial: (e) => {
        if (e.text && !seenPartialFor.has(e.startMs)) {
          seenPartialFor.add(e.startMs);
          // Time from the start of the segment's audio until the first partial text appeared.
          firstPartialLatencies.push(Date.now() - (t0 + e.startMs));
        }
      },
      onFinal: (e) => {
        const lat = Date.now() - (t0 + e.endMs);
        latencies.push(lat);
        lastFinalEnd = e.endMs;
        if (e.speaker !== undefined) speakerTime.set(e.speaker, (speakerTime.get(e.speaker) ?? 0) + (e.endMs - e.startMs));
        const who = diarization ? ` spk=${e.speaker ?? '-'}` : '';
        console.log(`[final ${(e.startMs / 1000).toFixed(1)}-${(e.endMs / 1000).toFixed(1)}s] (${e.language ?? '??'})${who} ${e.text}  <- ${fmtMs(lat)} after end of audio`);
      },
      onClose: (e) => console.log(`[close] ${e.reason}${e.error ? ` ${e.error.code}: ${e.error.message}` : ''}`),
    },
  );
  console.log(`Connected in ${Date.now() - openedAt} ms. Streaming ${(wav.pcm.length / 32000).toFixed(1)} s of audio in real time...`);

  t0 = Date.now();
  for (let offset = 0, i = 0; offset < wav.pcm.length; offset += AUDIO_FRAME_BYTES, i++) {
    stream.write(wav.pcm.subarray(offset, offset + AUDIO_FRAME_BYTES));
    const due = t0 + (i + 1) * AUDIO_FRAME_DURATION_MS;
    const wait = due - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  }
  const audioEndWall = Date.now();
  await stream.end();

  const fin = summarizeLatencies(latencies);
  const par = summarizeLatencies(firstPartialLatencies);
  console.log('\n=== STT latency (wall clock vs audio timeline) ===');
  console.log(`finals: n=${fin.n}  p50=${fmtMs(fin.p50)}  p95=${fmtMs(fin.p95)}  max=${fmtMs(fin.max)}   (target ~1000 ms)`);
  console.log(`first partial of each segment, after its audio started: p50=${fmtMs(par.p50)}  p95=${fmtMs(par.p95)}`);
  if (diarization) {
    const parts = [...speakerTime].map(([label, ms]) => `"${label}" ${(ms / 1000).toFixed(1)} s`);
    console.log(`speakers (raw Soniox labels, this stream only): ${speakerTime.size}  ${parts.join(', ')}`);
  }
  console.log(`last final ended at ${(lastFinalEnd / 1000).toFixed(1)} s of audio; stream closed ${fmtMs(Date.now() - audioEndWall)} after the last frame was sent`);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? `${e.name}: ${e.message}` : e);
  process.exit(1);
});
