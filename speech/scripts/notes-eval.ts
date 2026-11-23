/**
 * MANUAL evaluation of the real notes pipeline. Needs ANTHROPIC_API_KEY and spends money (about $0.15).
 * NOT part of `npm test`; run only after the user approved it (ARCHITECTURE §12.14, SN6).
 *
 *   npx tsx speech/scripts/notes-eval.ts
 *
 * Builds a synthetic 30-minute TR/EN transcript, then runs 10 live updates, 1 final notes call and 1 notes
 * translation, printing latency and token usage per call. Never prints the API key; notes text is printed
 * only for the final notes (synthetic data).
 */
import type { LiveNotesRequest, MeetingNotes, NotesUsage, SessionConfig, TranscriptSegment } from '@p01/shared';
import { parseSpeechEnv } from '../src/env';
import { ClaudeLiveNotesUpdater } from '../src/notes/claude-live-notes';
import { ClaudeNotesGenerator } from '../src/notes/claude-notes-generator';
import { ClaudeNotesTranslator } from '../src/notes/claude-notes-translator';
import { fmtMs, loadDotEnv } from './lib';

const LINES: ReadonlyArray<readonly ['tr' | 'en', string]> = [
  ['tr', 'Günaydın, bugün Aralık lansmanının kapsamını ve bütçesini konuşacağız.'],
  ['en', 'Thanks. First, the beta feedback: users love the product but keep asking for export.'],
  ['tr', 'Dışa aktarma özelliğini ilk sürüme almaya karar verdik.'],
  ['en', 'Great. Ayşe will prepare the pricing draft by next Friday.'],
  ['tr', 'Lansman tarihini 15 Aralık olarak sabitliyoruz.'],
  ['en', 'What about the European launch? We have not decided if it happens on the same day.'],
  ['tr', 'Hukuk ekibine sözleşmeyi gelecek hafta sormamız gerekiyor, kimse sahiplenmedi.'],
  ['en', 'The marketing budget is capped at forty thousand euros for the quarter.'],
  ['tr', 'Sunucu maliyetleri geçen aya göre yüzde yirmi arttı, bunu izlemeliyiz.'],
  ['en', 'Mehmet will check the infrastructure costs and report on Tuesday.'],
];

function makeSegments(count: number): TranscriptSegment[] {
  return Array.from({ length: count }, (_, i) => {
    const [language, text] = LINES[i % LINES.length] as readonly ['tr' | 'en', string];
    return {
      id: `seg-${i}`,
      index: i,
      text: `${text} (${i})`,
      language,
      startMs: i * 6000,
      endMs: i * 6000 + 5000,
      source: 'mixed',
      translation: null,
      finalizedAt: new Date(Date.UTC(2026, 10, 20, 14, 3, 0) + i * 6000).toISOString(),
    } as TranscriptSegment;
  });
}

function line(label: string, ms: number, usage: NotesUsage | undefined): void {
  const tokens = usage ? `in ${usage.inputTokens} / out ${usage.outputTokens} tokens` : 'no usage reported';
  console.log(`${label.padEnd(14)} ${fmtMs(ms).padStart(9)}  ${tokens}`);
}

async function timed<T>(label: string, run: (onUsage: (u: NotesUsage) => void) => Promise<T>): Promise<T> {
  let usage: NotesUsage | undefined;
  const t0 = Date.now();
  const result = await run((u) => (usage = u));
  line(label, Date.now() - t0, usage);
  return result;
}

async function main(): Promise<void> {
  loadDotEnv();
  const env = parseSpeechEnv(process.env);
  if (!env.anthropicApiKey) {
    console.error('ANTHROPIC_API_KEY is not set (add it to .env; get it at https://platform.claude.com -> Settings -> API keys).');
    process.exit(2);
  }
  const config: SessionConfig = {
    sourceLanguage: 'tr',
    targetLanguage: 'en',
    bidirectional: true,
    notesLanguages: ['tr', 'en'],
    audioSources: ['mic'],
    translatePartials: false,
    liveNotes: true,
  };
  const startedAt = '2026-11-20T14:03:00.000Z';
  const all = makeSegments(300); // ~30 min at 6 s per segment
  const live = ClaudeLiveNotesUpdater.fromApiKey(env.anthropicApiKey, { model: env.liveNotesModel, timeoutMs: env.liveNotesTimeoutMs });
  const generator = ClaudeNotesGenerator.fromApiKey(env.anthropicApiKey, {
    model: env.summaryModel,
    effort: env.summaryEffort,
    timeoutMs: env.summaryTimeoutMs,
  });
  const translator = ClaudeNotesTranslator.fromApiKey(env.anthropicApiKey, {
    model: env.translationModel,
    timeoutMs: env.notesTranslationTimeoutMs,
  });
  console.log(`Models: live=${live.model} final=${generator.model} translate=${translator.model}\n`);

  let previous: MeetingNotes | null = null;
  for (let n = 1; n <= 10; n++) {
    const segments = all.slice(0, n * 30);
    const request: LiveNotesRequest = { sessionId: 'eval', language: 'tr', config, segments, previous, startedAt };
    previous = await timed(`live ${n}/10`, (onUsage) => live.update(request, { onUsage }));
  }

  const final = await timed('final', (onUsage) =>
    generator.generate(
      { sessionId: 'eval', language: 'tr', config, segments: all, startedAt, endedAt: '2026-11-20T14:33:00.000Z' },
      { onUsage },
    ),
  );
  const translated = await timed('translate', (onUsage) =>
    translator.translateNotes({ notes: final, targetLanguage: 'en' }, { onUsage }),
  );
  console.log('\n--- final notes ---\n' + JSON.stringify(final, null, 2));
  console.log('\n--- translated notes (en) ---\n' + JSON.stringify(translated, null, 2));
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
