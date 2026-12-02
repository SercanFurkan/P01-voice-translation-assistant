/** Meeting platforms the MVP recognises by URL only (richer detection is issue #3). */
export type MeetingPlatform = 'meet' | 'teams' | 'zoom';

const RULES: ReadonlyArray<{ platform: MeetingPlatform; test: (u: URL) => boolean }> = [
  { platform: 'meet', test: (u) => u.hostname === 'meet.google.com' && /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}/.test(u.pathname) },
  { platform: 'teams', test: (u) => u.hostname === 'teams.microsoft.com' || u.hostname === 'teams.live.com' },
  { platform: 'zoom', test: (u) => u.hostname === 'app.zoom.us' && u.pathname.startsWith('/wc/') },
];

export function meetingPlatform(url: string | undefined): MeetingPlatform | null {
  if (!url) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:') return null;
  return RULES.find((r) => r.test(u))?.platform ?? null;
}
