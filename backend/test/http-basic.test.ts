import { afterEach, describe, expect, it } from 'vitest';
import {
  AUDIO_FORMAT,
  LANGUAGES,
  LATEST_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  type ApiErrorResponse,
  type ConfigResponse,
  type HealthResponse,
} from '@p01/shared';
import type { RunningApp } from '../src/app';
import { createApp } from '../src/app';
import { silentLogger } from '../src/log';
import { FAKE_MODES, createFakeServices } from './helpers/fake-services';
import { startTestApp } from './helpers/app';

let app: RunningApp | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('GET /api/health', () => {
  it('returns ok, version and the service modes', async () => {
    app = await startTestApp();
    const res = await fetch(`${app.url}/api/health`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    const body = (await res.json()) as HealthResponse;
    expect(body.status).toBe('ok');
    expect(body.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(body.uptimeSec).toBeGreaterThanOrEqual(0);
    expect(body.services).toEqual(FAKE_MODES);
  });

  it('answers HEAD without a body', async () => {
    app = await startTestApp();
    const res = await fetch(`${app.url}/api/health`, { method: 'HEAD' });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('');
  });
});

describe('GET /api/config', () => {
  it('describes languages, defaults, audio format, features and limits', async () => {
    app = await startTestApp({ TRANSLATE_PARTIALS: 'true', MAX_SESSION_MINUTES: '60', SESSION_RESUME_GRACE_MS: '5000' });
    const res = await fetch(`${app.url}/api/config`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as ConfigResponse;
    expect(body.protocolVersion).toBe(LATEST_PROTOCOL_VERSION);
    expect(body.protocolVersion).toBe(3);
    expect(body.supportedProtocolVersions).toEqual([2, 3]);
    expect(PROTOCOL_VERSION).toBe(2);
    expect(body.languages).toEqual(LANGUAGES);
    expect(body.defaults).toEqual({ sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: true, notesLanguage: 'tr' });
    expect(body.audio).toEqual({ ...AUDIO_FORMAT, frameDurationMs: 100 });
    expect(body.features).toEqual({ translatePartials: true, liveNotes: true, diarization: false, platformSpeakers: true });
    expect(body.limits).toEqual({ maxSessionMinutes: 60, resumeGraceMs: 5000, liveNotesIntervalMs: 180_000 });
    expect(body.services).toEqual(FAKE_MODES);
  });
});

describe('GET /api/config (live notes)', () => {
  it('reflects LIVE_NOTES=false and the interval', async () => {
    app = await startTestApp({ LIVE_NOTES: 'false', LIVE_NOTES_INTERVAL_MS: '1000' });
    const body = (await (await fetch(`${app.url}/api/config`)).json()) as ConfigResponse;
    expect(body.protocolVersion).toBe(3);
    expect(body.features.liveNotes).toBe(false);
    expect(body.limits.liveNotesIntervalMs).toBe(1000);
  });
});

describe('GET /api/config (diarization)', () => {
  it('reports the DIARIZATION server default', async () => {
    app = await startTestApp({ DIARIZATION: 'true' });
    const body = (await (await fetch(`${app.url}/api/config`)).json()) as ConfigResponse;
    expect(body.features.diarization).toBe(true);
  });
});

describe('router errors', () => {
  it('404 NOT_FOUND for unknown paths, in ApiErrorResponse shape', async () => {
    app = await startTestApp();
    const res = await fetch(`${app.url}/api/nope`);
    expect(res.status).toBe(404);
    const body = (await res.json()) as ApiErrorResponse;
    expect(body.error.code).toBe('NOT_FOUND');
    expect(body.error.retryable).toBe(false);
  });

  it('405 with Allow header for a wrong method', async () => {
    app = await startTestApp();
    const res = await fetch(`${app.url}/api/health`, { method: 'POST' });
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toContain('GET');
  });

  it('never exposes env secrets in any response', async () => {
    app = await startTestApp({ ANTHROPIC_API_KEY: 'sk-ant-api03-LEAKCHECK0000', SONIOX_API_KEY: 'soniox-LEAKCHECK0000' });
    for (const path of ['/api/health', '/api/config']) {
      const text = await (await fetch(`${app.url}${path}`)).text();
      expect(text).not.toContain('LEAKCHECK');
    }
  });
});

describe('createApp (public API)', () => {
  it('starts on a random port and closes cleanly', async () => {
    const handle = await createApp({
      env: { PORT: '0', MOCK_MODE: 'true' },
      services: createFakeServices(),
      logger: silentLogger,
    });
    expect(handle.port).toBeGreaterThan(0);
    expect(handle.url).toBe(`http://127.0.0.1:${handle.port}`);
    expect((await fetch(`${handle.url}/api/health`)).status).toBe(200);
    await handle.close();
    await expect(fetch(`${handle.url}/api/health`)).rejects.toThrow();
  });

  it('rejects invalid configuration', async () => {
    await expect(createApp({ env: { PORT: 'x' }, services: createFakeServices(), logger: silentLogger })).rejects.toThrow(
      /PORT/,
    );
  });
});
