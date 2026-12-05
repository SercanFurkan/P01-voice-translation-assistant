/** Small display helpers for the past-meetings screens. */

export function formatDuration(ms: number): string {
  const totalMin = Math.max(0, Math.round(ms / 60_000));
  if (totalMin < 1) return 'Under 1 min';
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

export function formatStarted(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date);
}

/** Code points, the unit the server's 1–120 title rule counts in. */
export const codePointLength = (text: string): number => Array.from(text).length;

/** True for a real calendar date written YYYY-MM-DD with a year of 1001 to 9998. */
export function isValidDay(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  // 1001-9998 only: a local-day conversion to UTC can shift the year by one in either direction.
  if (y < 1001 || y > 9998) return false;
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

/**
 * Start of the user's local day (plus `addDays`) as an ISO instant. Rows show local times, so the
 * date filters must cut at local midnight: a meeting at 01:30 on 5 Jan in Istanbul is 22:30Z on 4 Jan.
 */
export function localDayStartIso(day: string, addDays = 0): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d + addDays).toISOString();
}

/** True when the query has a word the server's search can use (at least 2 letters or digits in a row). */
export const isSearchable = (query: string): boolean => /[\p{L}\p{N}]{2,}/u.test(query);
