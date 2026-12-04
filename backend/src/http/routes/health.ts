import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { HealthResponse, LivenessResponse, ReadinessResponse } from '@p01/shared';
import { VERSION } from '../../version';
import { bearerToken } from '../auth';
import { clientIp } from '../client-ip';
import { sendApiError, sendJson } from '../respond';
import type { Router } from '../router';

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

/** Any of these means the request passed through a proxy, so it is not local. */
const PROXY_HEADERS = ['x-forwarded-for', 'forwarded', 'x-real-ip', 'via', 'x-forwarded-host', 'x-forwarded-proto'];

/** True when the TCP peer is loopback and no proxy header is present (a request through the local proxy is not local). */
function isLocalRequest(req: IncomingMessage): boolean {
  if (PROXY_HEADERS.some((h) => req.headers[h] !== undefined)) return false;
  const peer = clientIp(req, []);
  return peer === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(peer);
}

export function registerHealthRoute(router: Router): void {
  router.get('/api/health', ({ res, app }) => {
    const body: HealthResponse = {
      status: 'ok',
      version: VERSION,
      uptimeSec: Math.floor((Date.now() - app.startedAtMs) / 1000),
      services: app.services.modes,
    };
    sendJson(res, 200, body);
  });

  // Liveness: the event loop is running. No DB, no auth.
  router.get('/healthz', ({ res }) => {
    const body: LivenessResponse = { status: 'ok' };
    sendJson(res, 200, body);
  });

  // Readiness: 503 while draining or when the database fails. No personal data.
  router.get('/readyz', ({ res, app }) => {
    const draining = app.health.draining;
    const databaseOk = app.health.databaseOk();
    const ready = !draining && databaseOk;
    const body: ReadinessResponse = {
      status: ready ? 'ready' : 'not_ready',
      checks: { database: databaseOk ? 'ok' : 'fail', draining },
    };
    sendJson(res, ready ? 200 : 503, body);
  });

  // Metrics (§21.9): Bearer METRICS_TOKEN, or loopback without proxy headers when no token is configured.
  router.get('/api/metrics', ({ req, res, app }) => {
    const token = app.config.metricsToken;
    let allowed: boolean;
    if (token !== null) {
      const presented = bearerToken(req);
      // Both sides are hashed first so the comparison has a fixed length.
      allowed = presented !== undefined && timingSafeEqual(digest(presented), digest(token));
    } else {
      allowed = isLocalRequest(req);
    }
    if (!allowed) return void sendApiError(res, 404, 'NOT_FOUND', 'Not found.');
    sendJson(res, 200, app.metrics.snapshot());
  });
}
