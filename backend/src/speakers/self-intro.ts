import { normalizeSpeakerName } from './names';

/**
 * Deterministic detection of "my name is X" style self-introductions in one final segment
 * (ARCHITECTURE §17.12). High precision over recall: no match is always an acceptable answer.
 */
export interface SelfIntroduction {
  name: string;
}

const MAX_NAME_WORDS = 3;

/** Lower-case particles that may sit inside a name ("Ludwig van Beethoven", "Ana de Armas"). */
const PARTICLES = new Set(['de', 'da', 'del', 'della', 'van', 'von', 'der', 'den', 'la', 'le', 'di', 'bin', 'al', 'el', 'dos', 'du']);

const WEEKDAYS_MONTHS_EN = [
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];
const WEEKDAYS_MONTHS_TR = [
  'pazartesi', 'salı', 'çarşamba', 'perşembe', 'cuma', 'cumartesi', 'pazar', 'ocak', 'şubat', 'mart', 'nisan', 'mayıs', 'haziran', 'temmuz',
  'ağustos', 'eylül', 'ekim', 'kasım', 'aralık',
];

/** Greeting words (lower-case): "this is X" and "ben X" with a loose continuation need one of them before the trigger. */
const EN_GREET = new Set(['hi', 'hello', 'hey', 'hiya', 'morning', 'afternoon', 'evening']);
/** Other words that may precede the trigger without making it a different sentence. */
const EN_FILLER = new Set([
  'and', 'so', 'uh', 'um', 'er', 'erm', 'good', 'everyone', 'everybody', 'all', 'guys', 'folks', 'team', 'thanks', 'thank', 'you', 'yes',
  'yeah', 'ok', 'okay', 'well', 'again', 'welcome', 'first', 'then', 'now',
]);
const EN_STOP = new Set([
  'sorry', 'sure', 'not', 'fine', 'here', 'back', 'glad', 'happy', 'just', 'afraid', 'really', 'going', 'trying', 'so', 'very', 'still',
  'also', 'curious', 'excited', 'pleased', 'good', 'great', 'ok', 'okay', 'done', 'ready', 'calling', 'looking', 'wondering', 'talking',
  'saying', 'thinking', 'now', 'late', 'new', 'in', 'on', 'at', 'with', 'about', 'using', 'doing', 'having', 'being', 'getting', 'working',
  'wrong', 'right', 'correct', 'certain', 'aware', 'interested', 'worried', 'concerned', 'thrilled', 'delighted', 'honored', 'the', 'a',
  'an', 'it', 'that', 'this', 'what', 'why', 'how', 'yes', 'no',
  // nationalities and languages
  'turkish', 'german', 'english', 'french', 'spanish', 'italian', 'american', 'british', 'dutch', 'russian', 'chinese', 'japanese',
  'indian', 'polish', 'greek', 'swedish', 'korean', 'arabic', 'brazilian', 'canadian', 'australian', 'irish', 'portuguese',
  // products that people mistake for names
  'google', 'meet', 'teams', 'zoom', 'jira', 'excel', 'figma', 'minuvo', 'slack', 'confluence', 'notion', 'apple', 'microsoft',
  ...WEEKDAYS_MONTHS_EN,
]);
/** Words that may follow a name when no punctuation does ("my name is X" is trusted most). */
const EN_AFTER_STRONG = new Set([
  'and', 'the', 'a', 'an', 'from', 'with', 'who', 'i', 'your', 'here', 'calling', 'joining', 'working', 'one', 'new', 'head', 'senior',
  'manager', 'director', 'lead', 'engineer', 'ceo', 'cto', 'cfo', 'coo', 'founder', 'co-founder', 'product', 'part', 'responsible', 'based',
  'looking', 'speaking', 'at', 'of', 'in', 'on', 'for', 'as', 'today', 'will',
]);
/** The same without "and" (a second name or another clause could follow). */
const EN_AFTER_WEAK = new Set([...EN_AFTER_STRONG].filter((w) => w !== 'and'));
/** "this is X <word>" with no greeting before: only these (someone speaking, not someone being introduced). */
const EN_THIS_IS_AFTER = new Set(['speaking', 'calling']);

const TR_GREET = new Set(['merhaba', 'merhabalar', 'selam', 'selamlar', 'günaydın', 'gunaydin', 'günler', 'gunler', 'akşamlar']);
const TR_FILLER = new Set([
  'iyi', 'herkese', 'arkadaşlar', 'arkadaslar', 'hoş', 'geldiniz', 'evet', 'tamam', 'şey', 'sey', 'ee', 'ıı', 'efendim', 'peki', 'o',
  'zaman', 've', 'hepinize', 'tekrar', 'öncelikle', 'oncelikle', 'herkes', 'sevgili', 'değerli', 'degerli', 'hocam', 'hanım', 'hanim', 'bey',
]);
const TR_STOP = new Set([
  'de', 'da', 'şimdi', 'simdi', 'bu', 'şu', 'su', 'o', 'çok', 'cok', 'sadece', 'bir', 'yeni', 'hala', 'hâlâ', 'buradayım', 'burada', 'geldim',
  'iyiyim', 'katılıyorum', 'katiliyorum', 'ise', 'bence', 'ama', 'ancak', 'gerçekten', 'gercekten', 'bugün', 'bugun',
  'türk', 'turk', 'alman', 'ingiliz', 'amerikan', 'fransız', 'fransiz', 'rus', 'google', 'teams', 'zoom', 'jira', 'excel', 'figma',
  'minuvo', 'slack', 'confluence', 'notion', 'meet',
  ...WEEKDAYS_MONTHS_TR,
]);
/** Continuations after a name. Never "ile"/"ve" (they join a second name or object) and never "bugün/yeni/bu/şu". */
const TR_AFTER_STRONG = new Set([
  'olarak', 'şirketin', 'sirketin', 'buradan', 'burada', 'yöneticisiyim', 'müdürü', 'mudur', 'müdür', 'yönetici', 'mühendis', 'muhendis',
  'takım', 'takim', 'ekip', 'ekibinden', 'firmasından', 'sizinle', 'şirketinde',
]);
const TR_AFTER_WEAK = new Set(['olarak', 'yöneticisiyim', 'müdürü', 'mudur', 'müdür', 'yönetici', 'mühendis', 'muhendis', 'ekibinden', 'firmasından']);

/** Splits a word into the bare word and whether punctuation (a clause end or comma) trails it. */
function splitWord(raw: string): { word: string; punct: boolean } {
  const m = /^(.*?)([.,;:!?…)\]"”]+)?$/su.exec(raw);
  const word = (m?.[1] ?? raw).replace(/^["“(\[]+/u, '');
  return { word, punct: m?.[2] !== undefined && m[2] !== '' };
}

const isCapitalised = (w: string): boolean => /^\p{Lu}[\p{L}'’-]*$/u.test(w) && w.length >= 2;
const TR_COPULA_RE = /^(.+?)['’]y?[ıiuü]m$/iu;

interface ReadOptions {
  after: Set<string>;
  /** Only an end of text, a punctuation mark or the Turkish "'ım" suffix may follow the name. */
  endedOnly?: boolean;
}

/** Reads a name from `rest` (the text after the trigger). Null when it is not a clean introduction. */
function readName(rest: string, lang: 'en' | 'tr', opts: ReadOptions): { name: string; nextWord: string | null; ended: boolean } | null {
  const stop = lang === 'tr' ? TR_STOP : EN_STOP;
  const tokens = rest.trim().split(/\s+/u).filter(Boolean);
  const words: string[] = [];
  let i = 0;
  let ended = false;
  let suffixed = false;
  for (; i < tokens.length && words.length < MAX_NAME_WORDS + 1; i++) {
    let { word, punct } = splitWord(tokens[i]!);
    if (lang === 'tr' && /['’]/u.test(word)) {
      // Only the copula suffix ("Hasan'ım") may follow an apostrophe; "Ankara'dayım", "Ali'yle" are not names.
      const m = TR_COPULA_RE.exec(word);
      if (!m) return null;
      word = m[1]!;
      suffixed = true;
    }
    if (lang === 'en' && /['’]s$/iu.test(word)) return null; // "Hasan's", "Apple's"
    const lower = word.toLocaleLowerCase(lang);
    if (words.length > 0 && PARTICLES.has(lower)) {
      // A particle only counts when a capitalised word follows it.
      const next = splitWord(tokens[i + 1] ?? '').word;
      if (!punct && !suffixed && isCapitalised(next)) {
        words.push(word);
        continue;
      }
      break;
    }
    if (!isCapitalised(word) || stop.has(lower)) break;
    words.push(word);
    if (punct || suffixed) {
      ended = true;
      i++;
      break;
    }
  }
  if (words.length === 0 || words.length > MAX_NAME_WORDS) return null;
  if (PARTICLES.has(words[words.length - 1]!.toLocaleLowerCase(lang))) return null;
  const hasNext = i < tokens.length;
  const nextWord = hasNext ? splitWord(tokens[i]!).word.toLocaleLowerCase(lang) : null;
  if (!ended && hasNext) {
    // No punctuation yet: the next word must be a known continuation, never another capitalised word.
    if (opts.endedOnly || !opts.after.has(nextWord!)) return null;
  }
  const check = normalizeSpeakerName(words.join(' '));
  return check.ok ? { name: check.name, nextWord: ended ? null : nextWord, ended: ended || !hasNext } : null;
}

function tokensOf(prefix: string, lang: 'en' | 'tr'): string[] {
  return prefix.toLocaleLowerCase(lang).split(/[^\p{L}'’]+/u).filter(Boolean);
}

/** True when everything before the trigger is a greeting / filler (or the sentence just started). */
function leadOk(prefix: string, lang: 'en' | 'tr'): boolean {
  const trimmed = prefix.trim();
  if (trimmed === '' || /[.!?…]$/u.test(trimmed)) return true;
  const [greet, filler] = lang === 'tr' ? [TR_GREET, TR_FILLER] : [EN_GREET, EN_FILLER];
  const tokens = tokensOf(trimmed, lang);
  return tokens.length > 0 && tokens.every((t) => greet.has(t) || filler.has(t));
}

/** leadOk, and a greeting word is present ("Hi, ..." / "Merhaba, ..."). The last sentence before the trigger counts. */
function greetedLead(prefix: string, lang: 'en' | 'tr'): boolean {
  const trimmed = prefix.trim();
  const greet = lang === 'tr' ? TR_GREET : EN_GREET;
  // "Uh, hi. I'm X": a greeting in an earlier sentence still counts when only fillers/greetings are there.
  const tokens = tokensOf(trimmed, lang);
  const filler = lang === 'tr' ? TR_FILLER : EN_FILLER;
  return tokens.length > 0 && tokens.some((t) => greet.has(t)) && tokens.every((t) => greet.has(t) || filler.has(t));
}

function detectEn(text: string): string | null {
  for (const m of text.matchAll(/\bmy\s+name(?:\s+is|['’]s)\s+/giu)) {
    const r = readName(text.slice(m.index + m[0].length), 'en', { after: EN_AFTER_STRONG });
    if (r) return r.name;
  }
  for (const m of text.matchAll(/\b(?:i['’]m|i\s+am|this\s+is)\s+/giu)) {
    const prefix = text.slice(0, m.index);
    if (!leadOk(prefix, 'en')) continue;
    const thisIs = /^this/iu.test(m[0]);
    const rest = text.slice(m.index + m[0].length);
    const bare = thisIs && !greetedLead(prefix, 'en');
    const r = readName(rest, 'en', { after: bare ? EN_THIS_IS_AFTER : EN_AFTER_WEAK });
    if (!r) continue;
    if (bare && !(r.nextWord !== null && EN_THIS_IS_AFTER.has(r.nextWord))) continue;
    return r.name;
  }
  return null;
}

function detectTr(text: string): string | null {
  // "benim adım X" / "ismim X": trusted anywhere; a bare "adım X" is also the noun "step", so it needs a greeting.
  for (const m of text.matchAll(/(?<![\p{L}])(benim\s+)?(ad[ıi]m|ismim)\s+/giu)) {
    const bare = m[1] === undefined && /^ad/iu.test(m[2]!);
    if (bare && !greetedLead(text.slice(0, m.index), 'tr')) continue;
    const r = readName(text.slice(m.index + m[0].length), 'tr', { after: TR_AFTER_STRONG });
    if (r) return r.name;
  }
  for (const m of text.matchAll(/(?<![\p{L}])ben\s+/giu)) {
    const prefix = text.slice(0, m.index);
    if (!leadOk(prefix, 'tr')) continue;
    // After a greeting a few continuations are fine; otherwise the name must end the clause ("Ben Mehmet ile ..." is no intro).
    const r = readName(text.slice(m.index + m[0].length), 'tr', { after: TR_AFTER_WEAK, endedOnly: !greetedLead(prefix, 'tr') });
    if (r) return r.name;
  }
  return null;
}

/** The name a speaker gives for themselves in `text`, or null. Only English and Turkish are understood. */
export function detectSelfIntroduction(text: string, language: string): SelfIntroduction | null {
  if (typeof text !== 'string' || text.length > 2000) return null;
  const lang = language.toLowerCase().split('-')[0];
  const name = lang === 'tr' ? detectTr(text) : lang === 'en' ? detectEn(text) : null;
  return name ? { name } : null;
}
