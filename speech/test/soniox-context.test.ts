import { describe, expect, it } from 'vitest';
import { MAX_CONTEXT_CHARS, MAX_CONTEXT_TERMS, buildStartMessage, capContextTerms } from '../src/stt/soniox/messages';

const base = { model: 'stt-rt-v6', languageHints: ['tr', 'en'], maxEndpointDelayMs: 1000, clientReferenceId: 'sess' };

/** Glossary terms as Soniox `context.terms` (DECISIONS §10: config shape docs-verified, real effect unverified). */
describe('Soniox start message with glossary terms', () => {
  it('without terms the message is byte-identical to the one before glossaries', () => {
    const before = JSON.stringify({
      model: 'stt-rt-v6',
      audio_format: 'pcm_s16le',
      sample_rate: 16000,
      num_channels: 1,
      language_hints: ['tr', 'en'],
      enable_language_identification: true,
      enable_endpoint_detection: true,
      max_endpoint_delay_ms: 1000,
      client_reference_id: 'sess',
    });
    for (const terms of [undefined, [], ['', '   ']]) {
      expect(JSON.stringify(buildStartMessage({ ...base, ...(terms ? { terms } : {}) }))).toBe(before);
    }
  });

  it('adds context.terms (unique, trimmed, in order) next to the other settings', () => {
    const message = buildStartMessage({ ...base, terms: ['Ar-Ge', ' Minuvo ', 'Ar-Ge', 'İstanbul'] });
    expect(message.context).toEqual({ terms: ['Ar-Ge', 'Minuvo', 'İstanbul'] });
    expect(message.language_hints).toEqual(['tr', 'en']);
    expect(JSON.parse(JSON.stringify(message)).context.terms).toHaveLength(3);
  });

  it('is capped: at most 500 terms and 8,000 characters serialized', () => {
    expect(capContextTerms(Array.from({ length: 800 }, (_, i) => `t${i}`))).toHaveLength(MAX_CONTEXT_TERMS);
    const long = capContextTerms(Array.from({ length: 400 }, (_, i) => `${'x'.repeat(95)}${i}`));
    expect(JSON.stringify(long).length).toBeLessThanOrEqual(MAX_CONTEXT_CHARS + 2);
    expect(long.length).toBeLessThan(400);
    const message = JSON.stringify(buildStartMessage({ ...base, terms: Array.from({ length: 500 }, (_, i) => `${'y'.repeat(99)}${i}`) }));
    expect(message.length).toBeLessThan(10_000);
  });
});
