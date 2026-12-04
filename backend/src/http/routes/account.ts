import type { AccountDeleteRequest } from '@p01/shared';
import { AuthError } from '../../auth/service';
import { clearSessionCookie } from '../../auth/cookies';
import { ExportBusyError } from '../../meetings/account';
import { requireUser, SESSION_COOKIE_NAME } from '../auth';
import { MAX_SPEAKER_BODY_BYTES, readJsonBody, requireAllowedOrigin, sendBodyError } from '../body';
import { sendApiError } from '../respond';
import type { Router } from '../router';
import { cookieSecure, sendAuthError } from './auth';
import { requireRepository } from './meetings';
import type { RouteContext } from '../router';

/** Account deletion and data export (ARCHITECTURE §20.12). Cookie users only: extension tokens are not accepted. */
/** The account service, or 503 in files mode (answered). */
function requireAccounts(ctx: RouteContext) {
  if (!requireRepository(ctx)) return null;
  return ctx.app.accounts;
}

class ClientClosedError extends Error {
  constructor() {
    super('client closed');
    this.name = 'ClientClosedError';
  }
}

export function registerAccountRoutes(router: Router): void {
  router.delete('/api/account', async (ctx) => {
    const user = requireUser(ctx);
    if (!user) return;
    const accounts = requireAccounts(ctx);
    if (!accounts) return;
    if (!requireAllowedOrigin(ctx.req, ctx.res, ctx.app)) return;
    const parsed = await readJsonBody(ctx.req, MAX_SPEAKER_BODY_BYTES);
    if (!parsed.ok) return void sendBodyError(ctx.req, ctx.res, parsed);
    const body = parsed.value as Partial<AccountDeleteRequest> | null;
    const keys = typeof body === 'object' && body !== null && !Array.isArray(body) ? Object.keys(body) : [];
    if (keys.length !== 1 || keys[0] !== 'password' || typeof body?.password !== 'string' || body.password.length < 1 || body.password.length > 1024) {
      return void sendApiError(ctx.res, 400, 'INVALID_MESSAGE', 'The body must be {"password": string} (1 to 1024 characters).');
    }
    let result;
    try {
      result = await accounts.deleteAccount(user.id, body.password);
    } catch (err) {
      if (err instanceof AuthError) return sendAuthError(ctx, err);
      ctx.app.log.error('account deletion failed', { userId: user.id, errName: err instanceof Error ? err.name : 'unknown' });
      return void sendApiError(ctx.res, 500, 'INTERNAL_ERROR', 'The account could not be deleted. Try again.', true);
    }
    if (!result.ok) {
      if (result.reason === 'wrong_password') return void sendApiError(ctx.res, 403, 'INVALID_CREDENTIALS', 'Password is incorrect.');
      if (result.reason === 'in_progress') return void sendApiError(ctx.res, 409, 'INVALID_STATE', 'Account deletion already in progress.');
      return void sendApiError(ctx.res, 409, 'INVALID_STATE', 'End your running meeting first.');
    }
    ctx.res.writeHead(204, { 'Set-Cookie': clearSessionCookie(SESSION_COOKIE_NAME, cookieSecure(ctx)), 'Cache-Control': 'no-store' });
    ctx.res.end();
  });

  router.get('/api/account/export', async (ctx) => {
    const user = requireUser(ctx);
    if (!user) return;
    const accounts = requireAccounts(ctx);
    if (!accounts) return;
    if (accounts.isExporting(user.id)) {
      return void sendApiError(ctx.res, 429, 'RATE_LIMITED', 'An export is already running. Try again in a few seconds.', true, { 'Retry-After': '5' });
    }
    const { res } = ctx;
    let headersSent = false;
    // Backpressure: wait for 'drain' when the socket buffer is full; stop when the client went away.
    const write = (chunk: string): Promise<void> =>
      new Promise<void>((resolve, reject) => {
        if (res.destroyed) return reject(new ClientClosedError());
        if (!headersSent) {
          headersSent = true;
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': `attachment; filename="minuvo-export-${new Date().toISOString().slice(0, 10)}.json"`,
            'Cache-Control': 'no-store',
          });
        }
        if (res.write(chunk)) return resolve();
        const done = (): void => {
          res.off('drain', done);
          res.off('close', gone);
          resolve();
        };
        const gone = (): void => {
          res.off('drain', done);
          reject(new ClientClosedError());
        };
        res.once('drain', done);
        res.once('close', gone);
      });
    try {
      const result = await accounts.exportAccount(user.id, write);
      if (result === null) return void sendApiError(res, 401, 'UNAUTHENTICATED', 'Log in to continue.');
      res.end();
    } catch (err) {
      if (err instanceof ExportBusyError) {
        return void sendApiError(res, 429, 'RATE_LIMITED', 'An export is already running. Try again in a few seconds.', true, { 'Retry-After': '5' });
      }
      if (err instanceof ClientClosedError) {
        // The user cancelled the download: not an error.
        ctx.app.log.debug('account export: client closed', { userId: user.id });
        return;
      }
      ctx.app.log.error('account export failed', { userId: user.id, errName: err instanceof Error ? err.name : 'unknown' });
      if (!headersSent) sendApiError(res, 500, 'INTERNAL_ERROR', 'The export failed. Try again.', true);
      else res.destroy();
    }
  });
}
