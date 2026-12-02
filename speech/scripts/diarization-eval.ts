/**
 * MANUAL evaluation of real Soniox speaker diarization (ARCHITECTURE §15.6). It spends money and needs
 * SONIOX_API_KEY (and ANTHROPIC_API_KEY with --translate). NOT part of `npm test`; run it only after the user approved it.
 *
 *   npx tsx speech/scripts/diarization-eval.ts --audio meeting-a.wav --ref meeting-a.labels.txt
 *       [--audio b.wav --ref b.json ...] [--hints tr,en] [--delays 1000,2000] [--translate] [--parallel]
 *       [--verbose] [--dump-tokens <file>] [--out <report.json>] --yes
 *
 * WITHOUT --yes it only prints the plan, the estimated cost and the wall time and exits: zero network calls, no key read.
 *
 * Audio: 16 kHz mono 16-bit WAV (recorded with everyone's consent, kept outside the repo). Reference: an Audacity label
 * export (`start<TAB>end<TAB>speaker`, seconds) or JSON `{"turns":[{"start":0.0,"end":5.2,"speaker":"Ayse"}]}`.
 * Each recording is streamed in real time (100 ms frames) through the real SonioxSttProvider + assembler:
 * `off@1000` (baseline), `on@1000`, `on@2000`. Keys are never printed; error texts are sanitized.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { AUDIO_FORMAT, AUDIO_FRAME_BYTES, AUDIO_FRAME_DURATION_MS } from '@p01/shared';
import type { LanguageCode, SttStream, TranslationContextLine } from '@p01/shared';
import { parseSpeechEnv } from '../src/env';
import { sanitizeMessage } from '../src/stt/soniox/errors';
import type { SonioxResponse } from '../src/stt/soniox/messages';
import { SonioxSttProvider } from '../src/stt/soniox/provider';
import { ClaudeTranslator } from '../src/translate/claude-translator';
import {
  computeRunMetrics,
  dominantReference,
  estimateCost,
  formatDuration,
  formatPlan,
  formatRecordingReport,
  parseEvalArgs,
  parseReference,
  planRuns,
  rawFinalTokenSpans,
  referenceSpeakers,
  runAllOrAbort,
  verdictFor,
} from './diarization-lib';
import type { EvalArgs, FinalRecord, PartialRecord, RefTurn, RunMetrics, RunSpec } from './diarization-lib';
import { assertPipelineFormat, loadDotEnv, parseWav } from './lib';

const USAGE =
  'Usage: npx tsx speech/scripts/diarization-eval.ts --audio <file.wav> --ref <labels.txt|.json> [--audio ... --ref ...]\n' +
  '       [--hints tr,en] [--delays 1000,2000] [--translate] [--parallel] [--verbose]\n' +
  '       [--dump-tokens <file>] [--out <report.json>] [--yes]\n' +
  'Without --yes only the plan and the estimated cost are printed (no network).';

interface Recording {
  name: string;
  pcm: Uint8Array;
  audioMs: number;
  turns: RefTurn[];
}

function loadRecordings(args: EvalArgs): Recording[] {
  return args.audio.map((file, i) => {
    const wav = parseWav(readFileSync(file));
    assertPipelineFormat(wav);
    const turns = parseReference(readFileSync(args.ref[i] as string, 'utf8'));
    return { name: file.split(/[\\/]/u).pop() ?? file, pcm: wav.pcm, audioMs: wav.pcm.length / 32, turns };
  });
}

interface Context {
  args: EvalArgs;
  sonioxKey: string;
  env: ReturnType<typeof parseSpeechEnv>;
  translator: ClaudeTranslator | null;
  dumps: Array<{ recording: string; run: string; responses: SonioxResponse[] }>;
}

async function runOne(ctx: Context, recording: Recording, spec: RunSpec, signal?: AbortSignal): Promise<{ name: string; metrics: RunMetrics; finals: FinalRecord[] }> {
  const { args, env } = ctx;
  const hints = args.hints as LanguageCode[];
  const responses: SonioxResponse[] = [];
  const finals: FinalRecord[] = [];
  const partials: PartialRecord[] = [];
  const translations: Promise<void>[] = [];
  const recent: TranslationContextLine[] = [];
  let t0 = 0;
  let closeError: string | null = null;

  const provider = new SonioxSttProvider({
    apiKey: ctx.sonioxKey,
    model: env.sonioxModel,
    wsUrl: env.sonioxWsUrl,
    onRawResponse: (r) => responses.push(r),
  });
  const stream: SttStream = await provider.openStream(
    {
      languageHints: hints,
      audio: AUDIO_FORMAT,
      maxEndpointDelayMs: spec.maxEndpointDelayMs,
      clientReferenceId: 'diarization-eval',
      ...(spec.diarization ? { diarization: true } : {}),
    },
    {
      onPartial: (e) => {
        if (e.text) partials.push({ startMs: e.startMs, label: e.speaker });
      },
      onFinal: (e) => {
        const record: FinalRecord = { text: e.text, startMs: e.startMs, endMs: e.endMs, label: e.speaker, arrivedMs: Date.now() - t0 };
        finals.push(record);
        const translator = ctx.translator;
        if (translator) {
          const source = e.language ?? hints[0] ?? 'en';
          const target = hints.find((h) => h !== source) ?? 'en';
          const context = recent.slice(-3);
          recent.push({ text: e.text, language: source });
          translations.push(
            translator
              .translate({ segmentId: `seg-${finals.length}`, text: e.text, sourceLanguage: source, targetLanguage: target, context })
              .then(() => {
                record.translatedMs = Date.now() - t0;
              })
              .catch(() => undefined), // a failed translation simply has no pipelineMs
          );
        }
      },
      onClose: (e) => {
        if (e.reason === 'error') closeError = `${e.error?.code ?? 'ERROR'}: ${e.error?.message ?? ''}`;
      },
    },
  );

  if (signal?.aborted) {
    stream.abort();
    throw new Error('aborted: another run failed');
  }
  t0 = Date.now();
  for (let offset = 0, i = 0; offset < recording.pcm.length; offset += AUDIO_FRAME_BYTES, i++) {
    if (signal?.aborted) {
      stream.abort(); // stop streaming and billing at once
      throw new Error('aborted: another run failed');
    }
    stream.write(recording.pcm.subarray(offset, offset + AUDIO_FRAME_BYTES));
    const wait = t0 + (i + 1) * AUDIO_FRAME_DURATION_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  }
  await stream.end();
  await Promise.all(translations);
  if (closeError) console.warn(`  [${recording.name} ${spec.name}] stream closed with an error: ${sanitizeMessage(closeError, [ctx.sonioxKey])}`);

  if (args.dumpTokens) ctx.dumps.push({ recording: recording.name, run: spec.name, responses });
  const metrics = computeRunMetrics({
    diarization: spec.diarization,
    finals,
    partials,
    rawTokenSpans: spec.diarization ? rawFinalTokenSpans(responses) : [],
    turns: recording.turns,
    audioMs: recording.audioMs,
  });
  return { name: spec.name, metrics, finals };
}

function printVerbose(recording: Recording, run: { name: string; metrics: RunMetrics; finals: FinalRecord[] }): void {
  const mapping = new Map(run.metrics.mapping.map((m) => [m.label, m.speaker]));
  for (const f of run.finals) {
    const ref = dominantReference(f.startMs, f.endMs, recording.turns);
    const hyp = f.label === undefined ? '-' : `${f.label}${mapping.has(f.label) ? `=${mapping.get(f.label)}` : ''}`;
    console.log(`  ${run.name} [${formatDuration(f.startMs)}] hyp ${hyp} ref ${ref.speaker ?? '-'} (${Math.round(ref.coverage * 100)}%)  ${f.text}`);
  }
}

async function main(): Promise<void> {
  const parsed = parseEvalArgs(process.argv.slice(2));
  if ('error' in parsed) {
    console.error(`${parsed.error}\n\n${USAGE}`);
    process.exit(2);
  }
  const { args } = parsed;
  let recordings: Recording[];
  try {
    recordings = loadRecordings(args);
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(2);
  }

  const runs = planRuns(args.delays);
  const cost = estimateCost(recordings.map((r) => r.audioMs / 60_000), runs.length, args.translate, args.parallel);
  const plan = formatPlan(
    recordings.map((r) => ({ name: r.name, minutes: r.audioMs / 60_000, refSpeakers: referenceSpeakers(r.turns).length, turns: r.turns.length })),
    runs,
    cost,
    { translate: args.translate, parallel: args.parallel },
  );
  for (const line of plan) console.log(line);
  if (!args.yes) {
    console.log('\nNothing was sent. Add --yes to run it (needs SONIOX_API_KEY' + (args.translate ? ' and ANTHROPIC_API_KEY' : '') + ').');
    return;
  }

  loadDotEnv();
  const env = parseSpeechEnv(process.env);
  if (!env.sonioxApiKey) {
    console.error('SONIOX_API_KEY is not set (add it to .env; get it at https://console.soniox.com -> API Keys).');
    process.exit(2);
  }
  if (args.translate && !env.anthropicApiKey) {
    console.error('--translate needs ANTHROPIC_API_KEY (add it to .env; get it at https://platform.claude.com -> Settings -> API keys).');
    process.exit(2);
  }
  const ctx: Context = {
    args,
    sonioxKey: env.sonioxApiKey,
    env,
    translator: args.translate && env.anthropicApiKey
      ? ClaudeTranslator.fromApiKey(env.anthropicApiKey, { model: env.translationModel, timeoutMs: env.translationTimeoutMs })
      : null,
    dumps: [],
  };

  const report: unknown[] = [];
  for (const recording of recordings) {
    console.log(`\nStreaming ${recording.name} (${formatDuration(recording.audioMs)}) in ${args.parallel ? 'parallel' : 'sequence'}...`);
    const results: Array<{ name: string; metrics: RunMetrics; finals: FinalRecord[] }> = [];
    try {
      if (args.parallel) results.push(...(await runAllOrAbort(runs.map((spec) => (signal: AbortSignal) => runOne(ctx, recording, spec, signal)))));
      else for (const spec of runs) results.push(await runOne(ctx, recording, spec));
    } catch (e) {
      console.error(`  run failed: ${sanitizeMessage(e instanceof Error ? e.message : String(e), [env.sonioxApiKey])}`);
      process.exitCode = 1;
      continue;
    }
    console.log('');
    for (const line of formatRecordingReport(recording.name, recording.audioMs, recording.turns, results)) console.log(line);
    if (args.verbose) for (const run of results) printVerbose(recording, run);

    const off = results.find((r) => r.name === 'off@1000')?.metrics ?? null;
    const on1000 = results.find((r) => r.name === 'on@1000')?.metrics;
    let verdictText = 'verdict: on@1000 was not run (--delays without 1000)';
    if (on1000) {
      const v = verdictFor(on1000, off, args.translate);
      verdictText = v.passes
        ? 'verdict: on@1000 PASSES the default rule (DECISIONS §6.2)'
        : `verdict: on@1000 FAILS the default rule (DECISIONS §6.2): ${v.reasons.join('; ')}`;
      const on2000 = results.find((r) => r.name === 'on@2000')?.metrics;
      if (!v.passes && on2000 && verdictFor(on2000, off, false).reasons.every((x) => !x.startsWith('accuracy'))) {
        verdictText += '\n         on@2000 reaches the accuracy bar: the default stays false, the user decides (2000 ms breaks the 3 s budget)';
      }
    }
    console.log(verdictText);
    report.push({
      recording: recording.name,
      audioMs: recording.audioMs,
      referenceSpeakers: referenceSpeakers(recording.turns).length,
      referenceTurns: recording.turns.length,
      runs: results.map((r) => ({ name: r.name, metrics: r.metrics })),
      verdict: verdictText,
    });
  }

  if (args.out) {
    writeFileSync(args.out, JSON.stringify({ generatedAt: new Date().toISOString(), recordings: report }, null, 2));
    console.log(`\nReport written to ${args.out}`);
  }
  if (args.dumpTokens) {
    writeFileSync(args.dumpTokens, JSON.stringify(ctx.dumps, null, 2));
    console.log(`Raw tokens written to ${args.dumpTokens} (contains meeting text: keep it out of the repo)`);
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? `${e.name}: ${e.message}` : e);
  process.exit(1);
});
