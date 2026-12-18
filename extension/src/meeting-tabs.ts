/** Meeting platforms the MVP recognises by URL only (richer detection is issue #3). */
export type MeetingPlatform = 'meet' | 'teams' | 'zoom';

/** Same list as the Teams adapter and the manifest (a test keeps the three together). */
const TEAMS_HOSTS: ReadonlySet<string> = new Set(['teams.microsoft.com', 'teams.live.com', 'teams.cloud.microsoft']);

const RULES: ReadonlyArray<{ platform: MeetingPlatform; test: (u: URL) => boolean }> = [
  { platform: 'meet', test: (u) => u.hostname === 'meet.google.com' && /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}/.test(u.pathname) },
  { platform: 'teams', test: (u) => TEAMS_HOSTS.has(u.hostname) },
  // Zoom web client: app.zoom.us today, but the join link can also land on <vanity>.zoom.us or zoom.us itself.
  { platform: 'zoom', test: (u) => (u.hostname === 'zoom.us' || u.hostname.endsWith('.zoom.us')) && /^\/wc\/[^/]+/.test(u.pathname) },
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
