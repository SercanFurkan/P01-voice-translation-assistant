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

/** Words (lower-case) that may precede "I'm X" without making it a different sentence. */
const EN_LEAD = new Set([
  'and', 'so', 'uh', 'um', 'er', 'erm', 'hi', 'hello', 'hey', 'hiya', 'good', 'morning', 'afternoon', 'evening', 'everyone', 'everybody',
  'all', 'guys', 'folks', 'team', 'thanks', 'thank', 'you', 'yes', 'yeah', 'ok', 'okay', 'well', 'again', 'welcome', 'first', 'then', 'now',
]);
const EN_STOP = new Set([
  'sorry', 'sure', 'not', 'fine', 'here', 'back', 'glad', 'happy', 'just', 'afraid', 'really', 'going', 'trying', 'so', 'very', 'still',
  'also', 'curious', 'excited', 'pleased', 'good', 'great', 'ok', 'okay', 'done', 'ready', 'calling', 'looking', 'wondering', 'talking',
  'saying', 'thinking', 'now', 'late', 'new', 'in', 'on', 'at', 'with', 'about', 'using', 'doing', 'having', 'being', 'getting', 'working',
  'sorry', 'wrong', 'right', 'correct', 'certain', 'aware', 'interested', 'worried', 'concerned', 'thrilled', 'delighted', 'honored',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december', 'the', 'a', 'an', 'it', 'that', 'this', 'what', 'why', 'how', 'yes', 'no',
]);
/** Lower-case words that may follow a name when no punctuation does. */
const EN_AFTER = new Set([
  'and', 'the', 'a', 'an', 'from', 'with', 'who', 'i', 'your', 'here', 'calling', 'joining', 'working', 'one', 'new', 'head', 'senior',
  'manager', 'director', 'lead', 'engineer', 'ceo', 'cto', 'cfo', 'coo', 'founder', 'co-founder', 'product', 'part', 'responsible', 'based',
  'looking', 'speaking', 'at', 'of', 'in', 'on', 'for', 'as', 'your', 'today', 'will', 'am', 'is', 'was', 'have', 'and',
]);

const TR_LEAD = new Set([
  'merhaba', 'merhabalar', 'selam', 'selamlar', 'iyi', 'günler', 'gunler', 'günaydın', 'gunaydin', 'akşamlar', 'herkese', 'arkadaşlar',
  'arkadaslar', 'hoş', 'geldiniz', 'evet', 'tamam', 'şey', 'sey', 'ee', 'ıı', 'efendim', 'peki', 'o', 'zaman', 've', 'hepinize', 'tekrar',
  'öncelikle', 'oncelikle', 'herkes', 'sevgili', 'değerli', 'degerli', 'hocam', 'hanım', 'hanim', 'bey',
]);
const TR_STOP = new Set([
  'de', 'da', 'şimdi', 'simdi', 'bu', 'şu', 'su', 'o', 'çok', 'cok', 'sadece', 'bir', 'yeni', 'hala', 'hâlâ', 'buradayım', 'burada', 'geldim',
  'iyiyim', 'katılıyorum', 'katiliyorum', 'de', 'ise', 'bence', 'ama', 'ancak', 'gerçekten', 'gercekten',
]);
const TR_AFTER = new Set([
  've', 'ile', 'olarak', 'şirketin', 'sirketin', 'yeni', 'buradan', 'bu', 'şu', 'su', 'burada', 'bugün', 'bugun', 'yöneticisiyim', 'müdürü',
  'mudur', 'müdür', 'yönetici', 'mühendis', 'muhendis', 'takım', 'takim', 'ekip', 'ekibinden', 'firmasından', 'sizinle', 'şirketinde',
]);

/** Splits a word into the bare word and whether punctuation (a clause end or comma) trails it. */
function splitWord(raw: string): { word: string; punct: boolean } {
  const m = /^(.*?)([.,;:!?…)\]"”]+)?$/su.exec(raw);
  const word = (m?.[1] ?? raw).replace(/^["“(\[]+/u, '');
  return { word, punct: m?.[2] !== undefined && m[2] !== '' };
}

const isCapitalised = (w: string): boolean => /^\p{Lu}[\p{L}'’-]*$/u.test(w) && w.length >= 2;

/** Reads a name from `rest` (the text after the trigger). Null when it is not a clean introduction. */
function readName(rest: string, lang: 'en' | 'tr'): string | null {
  const stop = lang === 'tr' ? TR_STOP : EN_STOP;
  const after = lang === 'tr' ? TR_AFTER : EN_AFTER;
  const tokens = rest.trim().split(/\s+/u).filter(Boolean);
  const words: string[] = [];
  let i = 0;
  let ended = false;
  for (; i < tokens.length && words.length < MAX_NAME_WORDS + 1; i++) {
    const { word, punct } = splitWord(tokens[i]!);
    const lower = word.toLocaleLowerCase(lang);
    if (words.length > 0 && PARTICLES.has(lower)) {
      // A particle only counts when a capitalised word follows it.
      const next = splitWord(tokens[i + 1] ?? '').word;
      if (!punct && isCapitalised(next)) {
        words.push(word);
        continue;
      }
      break;
    }
    if (!isCapitalised(word) || (words.length === 0 && stop.has(lower))) break;
    words.push(word);
    if (punct) {
      ended = true;
      i++;
      break;
    }
  }
  if (words.length === 0 || words.length > MAX_NAME_WORDS) return null;
  if (words[words.length - 1] && PARTICLES.has(words[words.length - 1]!.toLocaleLowerCase(lang))) return null;
  if (!ended && i < tokens.length) {
    // No punctuation yet: the next word must be a known continuation, never another capitalised word.
    const { word } = splitWord(tokens[i]!);
    if (!after.has(word.toLocaleLowerCase(lang))) return null;
  }
  if (lang === 'tr') words[words.length - 1] = words[words.length - 1]!.replace(/['’](?:y?[ıiuü]m)$/iu, '');
  const check = normalizeSpeakerName(words.join(' '));
  return check.ok ? check.name : null;
}

/** True when everything before the trigger is a greeting / filler (or the sentence just started). */
function leadOk(prefix: string, lead: Set<string>, lang: 'en' | 'tr'): boolean {
  const trimmed = prefix.trim();
  if (trimmed === '' || /[.!?…]$/u.test(trimmed)) return true;
  const tokens = trimmed.toLocaleLowerCase(lang).split(/[^\p{L}'’]+/u).filter(Boolean);
  return tokens.length > 0 && tokens.every((t) => lead.has(t));
}

function detectEn(text: string): string | null {
  const strong = /\bmy\s+name(?:\s+is|['’]s)\s+/giu;
  for (const m of text.matchAll(strong)) {
    const name = readName(text.slice(m.index + m[0].length), 'en');
    if (name) return name;
  }
  const weak = /\b(?:i['’]m|i\s+am|this\s+is)\s+/giu;
  for (const m of text.matchAll(weak)) {
    if (!leadOk(text.slice(0, m.index), EN_LEAD, 'en')) continue;
    const name = readName(text.slice(m.index + m[0].length), 'en');
    if (name) return name;
  }
  return null;
}

function detectTr(text: string): string | null {
  const strong = /(?<![\p{L}])(?:benim\s+)?(?:ad[ıi]m|ismim)\s+/giu;
  for (const m of text.matchAll(strong)) {
    const name = readName(text.slice(m.index + m[0].length), 'tr');
    if (name) return name;
  }
  const weak = /(?<![\p{L}])ben\s+/giu;
  for (const m of text.matchAll(weak)) {
    if (!leadOk(text.slice(0, m.index), TR_LEAD, 'tr')) continue;
    const name = readName(text.slice(m.index + m[0].length), 'tr');
    if (name) return name;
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
