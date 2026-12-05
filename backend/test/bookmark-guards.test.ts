import { describe, expect, it } from 'vitest';
import { MAX_BOOKMARK_NOTE_LENGTH } from '@p01/shared';
import { parseClientMessage } from '../src/ws/guards';

const mark = (over: Record<string, unknown> = {}) => JSON.stringify({ type: 'moment.mark', clientId: 'c1', ...over });
const parse = (over: Record<string, unknown> = {}, version: 2 | 3 = 3) => parseClientMessage(mark(over), version);
const rejected = (r: ReturnType<typeof parse>) => r.ok === false && r.fatal === false && r.error.code === 'INVALID_MESSAGE';

describe('moment.mark guards (ARCHITECTURE §22.4)', () => {
  it('accepts the shortest form and every optional field', () => {
    expect(parse()).toEqual({ ok: true, message: { type: 'moment.mark', clientId: 'c1' } });
    expect(parse({ atMs: 0, note: 'Ask finance' })).toEqual({ ok: true, message: { type: 'moment.mark', clientId: 'c1', atMs: 0, note: 'Ask finance' } });
  });

  it('a v2 connection gets the same answer as for any unknown type', () => {
    const v2 = parse({}, 2);
    expect(rejected(v2)).toBe(true);
    expect(v2).toEqual(parseClientMessage(JSON.stringify({ type: 'nope' }), 2));
    // and the same before a session started (default version)
    expect(rejected(parseClientMessage(mark()))).toBe(true);
  });

  it.each([
    ['no clientId', { clientId: undefined }],
    ['an empty clientId', { clientId: '' }],
    ['a 65 character clientId', { clientId: 'x'.repeat(65) }],
    ['a clientId with a space', { clientId: 'a b' }],
    ['a clientId with a slash', { clientId: 'a/b' }],
    ['a non-string clientId', { clientId: 5 }],
    ['a negative atMs', { atMs: -1 }],
    ['a fractional atMs', { atMs: 1.5 }],
    ['a string atMs', { atMs: '5' }],
    ['a null atMs', { atMs: null }],
    ['a note over 200 characters', { note: 'n'.repeat(MAX_BOOKMARK_NOTE_LENGTH + 1) }],
    ['a note with a line break', { note: 'a\nb' }],
    ['a note with a control character', { note: 'a\u0000b' }],
    ['a note with a bidi override', { note: 'a‮b' }],
    ['a non-string note', { note: 5 }],
    ['a null note is fine but an object is not', { note: {} }],
  ])('non-fatal INVALID_MESSAGE for %s', (_name, over) => {
    expect(rejected(parse(over))).toBe(true);
  });

  it('the note length counts characters: 200 pass, 201 do not', () => {
    expect(parse({ note: 'ş'.repeat(200) }).ok).toBe(true);
    expect(parse({ note: '😀'.repeat(200) }).ok).toBe(true);
    expect(rejected(parse({ note: '😀'.repeat(201) }))).toBe(true);
  });

  it('a blank or null note is no note; a note is collapsed to one line', () => {
    expect(parse({ note: null })).toEqual({ ok: true, message: { type: 'moment.mark', clientId: 'c1' } });
    expect(parse({ note: '   ' })).toEqual({ ok: true, message: { type: 'moment.mark', clientId: 'c1' } });
    expect(parse({ note: '  a   b  ' })).toMatchObject({ ok: true, message: { note: 'a b' } });
  });

  it('unknown extra fields are ignored (the message is rebuilt from the known ones)', () => {
    expect(parse({ evil: 'x', __proto__: { a: 1 } })).toEqual({ ok: true, message: { type: 'moment.mark', clientId: 'c1' } });
  });

  it('error messages never echo the note', () => {
    const r = parse({ note: 'secret-note\u0007' });
    expect(JSON.stringify(r)).not.toContain('secret');
  });
});
