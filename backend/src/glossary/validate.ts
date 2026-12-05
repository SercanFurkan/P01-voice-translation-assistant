import {
  LANGUAGE_CODES,
  MAX_GLOSSARY_ENTRIES,
  MAX_GLOSSARY_NAME_LENGTH,
  MAX_GLOSSARY_NOTE_LENGTH,
  MAX_GLOSSARY_TERM_LENGTH,
  type GlossaryEntry,
  type LanguageCode,
} from '@p01/shared';
import { normalizeLine } from '../meetings/line-text';
import { foldForSearch } from '../meetings/search-text';

export type Checked<T> = { ok: true; value: T } | { ok: false; message: string };

const ENTRY_KEYS = ['term', 'translations', 'doNotTranslate', 'note'];

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Key of a term for the uniqueness rule: folded (all Turkish I forms equal) with collapsed whitespace. */
export function termKey(term: string): string {
  return foldForSearch(term).replace(/\s+/gu, ' ').trim();
}

export function normalizeGlossaryName(value: unknown): Checked<string> {
  if (typeof value !== 'string') return { ok: false, message: 'name must be a string.' };
  const line = normalizeLine(value, 'name', 1, MAX_GLOSSARY_NAME_LENGTH);
  return line.ok ? { ok: true, value: line.value } : line;
}

function normalizeEntry(raw: unknown, n: number): Checked<GlossaryEntry> {
  const at = `entries[${n}]`;
  if (!isRecord(raw)) return { ok: false, message: `${at} must be an object.` };
  for (const key of Object.keys(raw)) {
    if (!ENTRY_KEYS.includes(key)) return { ok: false, message: `${at} has an unknown field.` };
  }
  if (typeof raw.term !== 'string') return { ok: false, message: `${at}.term must be a string.` };
  const term = normalizeLine(raw.term, `${at}.term`, 1, MAX_GLOSSARY_TERM_LENGTH);
  if (!term.ok) return term;

  const translations: Partial<Record<LanguageCode, string>> = {};
  if (raw.translations !== undefined) {
    if (!isRecord(raw.translations)) return { ok: false, message: `${at}.translations must be an object.` };
    for (const code of LANGUAGE_CODES) {
      const value = raw.translations[code];
      if (value === undefined || value === null) continue;
      if (typeof value !== 'string') return { ok: false, message: `${at}.translations.${code} must be a string.` };
      const line = normalizeLine(value, `${at}.translations.${code}`, 0, MAX_GLOSSARY_TERM_LENGTH);
      if (!line.ok) return line;
      if (line.value !== '') translations[code] = line.value;
    }
    for (const key of Object.keys(raw.translations)) {
      if (!(LANGUAGE_CODES as readonly string[]).includes(key)) return { ok: false, message: `${at}.translations has an unsupported language.` };
    }
  }

  if (raw.doNotTranslate !== undefined && typeof raw.doNotTranslate !== 'boolean') {
    return { ok: false, message: `${at}.doNotTranslate must be a boolean.` };
  }
  const doNotTranslate = raw.doNotTranslate === true;

  let note: string | undefined;
  if (raw.note !== undefined && raw.note !== null) {
    if (typeof raw.note !== 'string') return { ok: false, message: `${at}.note must be a string.` };
    const line = normalizeLine(raw.note, `${at}.note`, 0, MAX_GLOSSARY_NOTE_LENGTH);
    if (!line.ok) return line;
    if (line.value !== '') note = line.value;
  }

  if (!doNotTranslate && Object.keys(translations).length === 0) {
    return { ok: false, message: `${at} needs a translation or doNotTranslate.` };
  }
  return {
    ok: true,
    value: { term: term.value, translations, ...(doNotTranslate ? { doNotTranslate: true } : {}), ...(note !== undefined ? { note } : {}) },
  };
}

/** Validate and normalise the entries of a glossary: at most 500, every term unique after folding. */
export function normalizeGlossaryEntries(value: unknown): Checked<GlossaryEntry[]> {
  if (!Array.isArray(value)) return { ok: false, message: 'entries must be an array.' };
  if (value.length > MAX_GLOSSARY_ENTRIES) return { ok: false, message: `A glossary has at most ${MAX_GLOSSARY_ENTRIES} entries.` };
  const seen = new Set<string>();
  const entries: GlossaryEntry[] = [];
  for (let i = 0; i < value.length; i++) {
    const entry = normalizeEntry(value[i], i);
    if (!entry.ok) return entry;
    const key = termKey(entry.value.term);
    if (seen.has(key)) return { ok: false, message: `entries[${i}].term is a duplicate of an earlier entry.` };
    seen.add(key);
    entries.push(entry.value);
  }
  return { ok: true, value: entries };
}
