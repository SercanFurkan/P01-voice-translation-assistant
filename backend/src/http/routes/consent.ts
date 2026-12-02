import type { ConsentNoticeResponse } from '@p01/shared';
import { noticeFor } from '../../consent/notices';
import { sendJson } from '../respond';
import type { Router } from '../router';

/** GET /api/consent/notice?lang=<code>: the current recording notice (§16). Public text, no auth. */
export function registerConsentRoute(router: Router): void {
  router.get('/api/consent/notice', (ctx) => {
    const body: ConsentNoticeResponse = noticeFor(ctx.url.searchParams.get('lang') ?? 'en');
    sendJson(ctx.res, 200, body);
  });
}
