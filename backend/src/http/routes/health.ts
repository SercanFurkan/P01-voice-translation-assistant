import type { HealthResponse } from '@p01/shared';
import { VERSION } from '../../version';
import { sendJson } from '../respond';
import type { Router } from '../router';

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
}
