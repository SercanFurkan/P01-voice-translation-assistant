/**
 * MANUAL evaluation of the real Claude translator. Needs ANTHROPIC_API_KEY (spends a few cents). NOT part of `npm test`.
 *
 *   npx tsx speech/scripts/translate-eval.ts
 *
 * Translates 20 TR/EN meeting sentences (with up to 3 context lines, like the pipeline does), prints each
 * result and reports total latency, time to first streamed text, and p50/p95. Target (ARCHITECTURE §7):
 * <= 600 ms first token, <= 1200 ms complete.
 */
import type { TranslationContextLine, TranslationRequest } from '@p01/shared';
import { parseSpeechEnv } from '../src/env';
import { ClaudeTranslator } from '../src/translate/claude-translator';
import { fmtMs, loadDotEnv, summarizeLatencies } from './lib';

interface Sample {
  text: string;
  from: 'tr' | 'en';
}

export const SAMPLES: readonly Sample[] = [
  { from: 'tr', text: 'Herkese günaydın, bugünkü toplantıya hoş geldiniz.' },
  { from: 'en', text: "Thanks, let's start with the status of the release." },
  { from: 'tr', text: 'Test aşaması tamamlandı ve kritik bir hata kalmadı.' },
  { from: 'en', text: 'Great, so we decided to ship the new version on Friday.' },
  { from: 'tr', text: "Ahmet cuma gününe kadar kullanıcı dokümantasyonunu güncelleyecek." },
  { from: 'en', text: 'Maria will send the meeting notes to the whole team tomorrow.' },
  { from: 'tr', text: "Yarın deadline'ı kaçırmamak için PR'ı bugün merge etmemiz lazım." },
  { from: 'en', text: 'Can you share your screen so we can look at the dashboard together?' },
  { from: 'tr', text: 'Bütçe konusunda henüz net bir karar yok, gelecek hafta tekrar konuşalım.' },
  { from: 'en', text: 'The customer asked for a discount of fifteen percent on the annual plan.' },
  { from: 'tr', text: 'Bence önce müşteri geri bildirimlerini toplamalıyız.' },
  { from: 'en', text: 'I think the API latency is mostly caused by the database queries.' },
  { from: 'tr', text: 'Sprint planlaması perşembe günü saat ikide yapılacak.' },
  { from: 'en', text: "Let's move the demo to next Tuesday because Ayşe is on leave." },
  { from: 'tr', text: 'Sunucu maliyetleri geçen aya göre yüzde yirmi arttı.' },
  { from: 'en', text: 'Please update the Jira ticket and tag me when it is ready for review.' },
  { from: 'tr', text: 'Bu özelliği mobil uygulamada da kullanıma açacak mıyız?' },
  { from: 'en', text: 'We need to double check the numbers before sending them to finance.' },
  { from: 'tr', text: 'Toplantıyı burada bitirelim, herkese teşekkürler.' },
  { from: 'en', text: 'Thanks everyone, see you all next week.' },
];

async function main(): Promise<void> {
  loadDotEnv();
  const env = parseSpeechEnv(process.env);
  if (!env.anthropicApiKey) {
    console.error('ANTHROPIC_API_KEY is not set (add it to .env; get it at https://platform.claude.com -> Settings -> API keys).');
    process.exit(2);
  }
  const translator = ClaudeTranslator.fromApiKey(env.anthropicApiKey, {
    model: env.translationModel,
    timeoutMs: env.translationTimeoutMs,
  });
  console.log(`Model: ${translator.model}\n`);

  const totals: number[] = [];
  const firstTokens: number[] = [];
  const context: TranslationContextLine[] = [];
  let failures = 0;

  for (const [i, sample] of SAMPLES.entries()) {
    const target = sample.from === 'tr' ? 'en' : 'tr';
    const request: TranslationRequest = {
      segmentId: `seg-${String(i + 1).padStart(6, '0')}`,
      text: sample.text,
      sourceLanguage: sample.from,
      targetLanguage: target,
      context: context.slice(-3),
    };
    const started = Date.now();
    let firstToken: number | undefined;
    try {
      const result = await translator.translate(request, {
        onPartial: () => {
          firstToken ??= Date.now() - started;
        },
      });
      totals.push(result.latencyMs);
      if (firstToken !== undefined) firstTokens.push(firstToken);
      console.log(`${String(i + 1).padStart(2)}. (${sample.from}->${target}) ${fmtMs(result.latencyMs).padStart(8)}  ${sample.text}\n    => ${result.text}`);
    } catch (e) {
      failures++;
      const err = e as { code?: string; message?: string };
      console.log(`${String(i + 1).padStart(2)}. FAILED ${err.code ?? ''}: ${err.message ?? e}`);
    }
    context.push({ text: sample.text, language: sample.from });
  }

  const total = summarizeLatencies(totals);
  const first = summarizeLatencies(firstTokens);
  console.log('\n=== Translation latency ===');
  console.log(`complete:    n=${total.n}  p50=${fmtMs(total.p50)}  p95=${fmtMs(total.p95)}  max=${fmtMs(total.max)}   (target <= 1200 ms)`);
  console.log(`first token: n=${first.n}  p50=${fmtMs(first.p50)}  p95=${fmtMs(first.p95)}   (target <= 600 ms)`);
  console.log(`failures: ${failures}`);
  if (failures > 0) process.exitCode = 1;
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? `${e.name}: ${e.message}` : e);
  process.exit(1);
});
