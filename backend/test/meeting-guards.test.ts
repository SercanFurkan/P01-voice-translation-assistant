import { describe, expect, it } from 'vitest';
import { parseClientMessage } from '../src/ws/guards';
import { MeetingMessageBudget, cleanParticipantName, cleanPid } from '../src/ws/meeting-guards';

const participants = (list: unknown[], over: Record<string, unknown> = {}) =>
  JSON.stringify({ type: 'meeting.participants', platform: 'meet', at: 1200, participants: list, ...over });
const speaking = (events: unknown[], over: Record<string, unknown> = {}) => JSON.stringify({ type: 'meeting.speaking', platform: 'teams', events, ...over });

describe('meeting.participants / meeting.speaking guards (§16.5)', () => {
  it('a v2 connection gets the non-fatal "Unknown message type" (as for any v3 type)', () => {
    for (const text of [participants([]), speaking([{ pid: 'a', speaking: true, at: 0 }])]) {
      const r = parseClientMessage(text, 2);
      expect(r).toMatchObject({ ok: false, fatal: false, error: { code: 'INVALID_MESSAGE', message: 'Unknown message type.' } });
    }
  });

  it('parses a roster, cleans names and pids, last duplicate wins', () => {
    const r = parseClientMessage(
      participants([
        { pid: ' p1 ', name: 'Ayşe‮ Yılmaz', isSelf: false },
        { pid: 'p2', name: '  Me\u0000​  ', isSelf: true },
        { pid: 'p1', name: 'Ayşe  Yılmaz', isSelf: false },
        { pid: 'p3', name: '​‎', isSelf: false },
      ]),
      3,
    );
    expect(r).toEqual({
      ok: true,
      message: {
        type: 'meeting.participants',
        platform: 'meet',
        at: 1200,
        participants: [
          { pid: 'p1', name: 'Ayşe Yılmaz', isSelf: false },
          { pid: 'p2', name: 'Me', isSelf: true },
          { pid: 'p3', name: '', isSelf: false },
        ],
      },
    });
  });

  it('rejects bad shapes and limits without echoing names', () => {
    const bad = [
      participants([], { platform: 'webex' }),
      participants([], { at: -1 }),
      participants([], { at: 'x' }),
      participants(Array.from({ length: 51 }, (_, i) => ({ pid: `p${i}`, name: 'N', isSelf: false }))),
      participants([{ pid: 'x'.repeat(129), name: 'N', isSelf: false }]),
      participants([{ pid: '', name: 'N', isSelf: false }]),
      participants([{ pid: 'p', name: 7, isSelf: false }]),
      participants([{ pid: 'p', name: 'Secret Name', isSelf: 'yes' }]),
      participants(['p']),
      speaking([]),
      speaking(Array.from({ length: 101 }, () => ({ pid: 'a', speaking: true, at: 0 }))),
      speaking([{ pid: 'a', speaking: 'on', at: 0 }]),
      speaking([{ pid: 'a', speaking: true, at: Number.MAX_SAFE_INTEGER }]),
      speaking([{ pid: 'a', speaking: true, at: 0 }], { platform: undefined }),
    ];
    for (const text of bad) {
      const r = parseClientMessage(text, 3);
      expect(r.ok, text.slice(0, 80)).toBe(false);
      if (!r.ok) {
        expect(r.fatal).toBe(false);
        expect(r.error.code).toBe('INVALID_MESSAGE');
        expect(r.error.message).not.toContain('Secret');
      }
    }
  });

  it('parses speaking edges', () => {
    expect(parseClientMessage(speaking([{ pid: 'a', speaking: true, at: 10 }, { pid: 'a', speaking: false, at: 900.5 }]), 3)).toEqual({
      ok: true,
      message: { type: 'meeting.speaking', platform: 'teams', events: [{ pid: 'a', speaking: true, at: 10 }, { pid: 'a', speaking: false, at: 900.5 }] },
    });
  });

  it('cleanParticipantName: speaker-name rules, 60 code points, control/bidi/zero-width stripped', () => {
    expect(cleanParticipantName('a'.repeat(80))).toBe('a'.repeat(60));
    expect(cleanParticipantName('⁦Rita⁩   Lopez\n')).toBe('Rita Lopez');
    expect(cleanParticipantName('​')).toBe('');
    expect(cleanParticipantName(undefined)).toBe('');
    expect(cleanPid('\u0000')).toBeNull();
    expect(cleanPid('spaces/devices/1')).toBe('spaces/devices/1');
  });

  it('MeetingMessageBudget: 20 per second, the first drop is reported once', () => {
    let t = 0;
    const b = new MeetingMessageBudget(20, 1000, () => t);
    const results = Array.from({ length: 23 }, () => b.take());
    expect(results.filter((r) => r === 'ok')).toHaveLength(20);
    expect(results.slice(20)).toEqual(['first_drop', 'dropped', 'dropped']);
    t = 1000;
    expect(b.take()).toBe('ok');
  });
});
