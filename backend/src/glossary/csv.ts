import { LANGUAGE_CODES, MAX_GLOSSARY_ENTRIES, type GlossaryEntry, type LanguageCode } from '@p01/shared';

/*
 * Glossary CSV (ARCHITECTURE §22.2): RFC 4180 with a header row. Columns: `term`, language codes, `doNotTranslate`
 * (true/false/empty), `note`. Export neutralises spreadsheet formulas (a cell that starts with = + - @ TAB CR, optionally
 * after apostrophes, gets one more leading apostrophe); import removes one apostrophe again, so export -> import is
 * lossless, also for a value that really starts with "'=". The export starts with a UTF-8 BOM so Excel reads Turkish
 * characters correctly; import accepts files with or without it.
 */

const BOM = '\ufeff';
const FORMULA_START = /^'*[=+\-@\t\r]/;
const ESCAPED_FORMULA = /^'+[=+\-@\t\r]/;

export type CsvResult<T> = { ok: true; value: T } | { ok: false; message: string };

/** Split CSV text into rows of cells. Handles a BOM, CRLF/LF/CR, quoted cells with "" and line breaks inside quotes. */
export function parseCsv(text: string): CsvResult<string[][]> {
  const input = text.startsWith(BOM) ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let cellStarted = false;
  let closedQuote = false; // a quoted cell ended: only a comma or a line end may follow
  const endCell = (): void => {
    row.push(cell);
    cell = '';
    cellStarted = false;
    closedQuote = false;
  };
  const endRow = (): void => {
    endCell();
    rows.push(row);
    row = [];
  };
  for (let i = 0; i < input.length; i++) {
    const c = input[i]!;
    if (quoted) {
      if (c === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
          closedQuote = true;
        }
      } else cell += c;
      continue;
    }
    if (c === '"') {
      if (closedQuote) return { ok: false, message: 'The CSV has text after the closing quote of a cell.' };
      if (cellStarted) return { ok: false, message: 'The CSV has a quote inside an unquoted cell.' };
      quoted = true;
      cellStarted = true;
    } else if (c === ',') endCell();
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && input[i + 1] === '\n') i++;
      endRow();
    } else {
      if (closedQuote) return { ok: false, message: 'The CSV has text after the closing quote of a cell.' };
      cell += c;
      cellStarted = true;
    }
    if (rows.length > MAX_GLOSSARY_ENTRIES + 1) return { ok: false, message: `A glossary has at most ${MAX_GLOSSARY_ENTRIES} entries.` };
  }
  if (quoted) return { ok: false, message: 'The CSV has an unterminated quote.' };
  if (cellStarted || cell !== '' || row.length > 0) endRow();
  return { ok: true, value: rows };
}

function cellOut(value: string): string {
  const safe = FORMULA_START.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

function cellIn(value: string): string {
  return ESCAPED_FORMULA.test(value) ? value.slice(1) : value;
}

/** CSV text of the entries (header + one row per entry, "\r\n" line ends). */
export function entriesToCsv(entries: readonly GlossaryEntry[]): string {
  const languages = LANGUAGE_CODES.filter((code) => entries.some((e) => (e.translations[code] ?? '') !== ''));
  const header = ['term', ...languages, 'doNotTranslate', 'note'];
  const lines = [header.join(',')];
  for (const e of entries) {
    const cells = [e.term, ...languages.map((l) => e.translations[l] ?? ''), e.doNotTranslate === true ? 'true' : '', e.note ?? ''];
    lines.push(cells.map(cellOut).join(','));
  }
  return BOM + lines.join('\r\n') + '\r\n';
}

/** Raw entries of CSV text (not validated yet: the caller runs normalizeGlossaryEntries). */
export function csvToEntries(text: string): CsvResult<unknown[]> {
  const parsed = parseCsv(text);
  if (!parsed.ok) return parsed;
  const rows = parsed.value.filter((r) => !(r.length === 1 && r[0] === '')); // blank lines
  const header = rows.shift();
  if (!header) return { ok: false, message: 'The CSV needs a header row.' };
  const columns = header.map((h) => h.trim());
  const allowed = new Set<string>(['term', 'doNotTranslate', 'note', ...LANGUAGE_CODES]);
  const seen = new Set<string>();
  for (const name of columns) {
    if (!allowed.has(name)) return { ok: false, message: 'The CSV header has an unknown column.' };
    if (seen.has(name)) return { ok: false, message: 'The CSV header has a duplicate column.' };
    seen.add(name);
  }
  if (!seen.has('term')) return { ok: false, message: 'The CSV header needs a "term" column.' };

  const entries: unknown[] = [];
  for (let r = 0; r < rows.length; r++) {
    const cells = rows[r]!;
    if (cells.length > columns.length) return { ok: false, message: `CSV row ${r + 2} has more cells than the header.` };
    const entry: Record<string, unknown> = { translations: {} as Partial<Record<LanguageCode, string>> };
    columns.forEach((name, c) => {
      const value = cellIn(cells[c] ?? '');
      if (name === 'term') entry.term = value;
      else if (name === 'note') {
        if (value.trim() !== '') entry.note = value;
      } else if (name === 'doNotTranslate') {
        entry.doNotTranslate = value.trim().toLowerCase();
      } else if (value.trim() !== '') (entry.translations as Record<string, string>)[name] = value;
    });
    const flag = entry.doNotTranslate;
    if (flag === undefined || flag === '' || flag === 'false') delete entry.doNotTranslate;
    else if (flag === 'true') entry.doNotTranslate = true;
    else return { ok: false, message: `CSV row ${r + 2}: doNotTranslate must be true, false or empty.` };
    entries.push(entry);
  }
  return { ok: true, value: entries };
}
