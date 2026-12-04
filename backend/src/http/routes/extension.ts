import { readJsonBody, sendBodyError } from '../body';
import { bearerToken, clientIp, requireUser } from '../auth';
import { sendApiError, sendJson } from '../respond';
import type { Router } from '../router';
import { sendAuthError } from './auth';

/** Extension credentials (ARCHITECTURE §14.5). Tokens travel only in bodies and Authorization headers. */
export function registerExtensionRoutes(router: Router): void {
  // Logged-in web app (cookie) hands a token to the extension.
  router.post('/api/extension/token', (ctx) => {
    const user = requireUser(ctx);
    if (!user) return;
    sendJson(ctx.res, 201, ctx.app.auth.issueExtensionToken(user.id));
  });

  // The extension revokes its own token (Authorization: Bearer <token>). Idempotent.
  router.delete('/api/extension/token', (ctx) => {
    const token = bearerToken(ctx.req);
    if (!token) {
      sendApiError(ctx.res, 401, 'UNAUTHENTICATED', 'Send the token as "Authorization: Bearer <token>".');
      return;
    }
    ctx.app.auth.revokeExtensionToken(token);
    ctx.res.writeHead(204, { 'Cache-Control': 'no-store' });
    ctx.res.end();
  });

  // Pairing fallback: the extension starts a pairing without any credential …
  router.post('/api/extension/pair', (ctx) => {
    try {
      sendJson(ctx.res, 201, ctx.app.auth.startPairing(clientIp(ctx.req, ctx.app.config.trustProxy)));
    } catch (err) {
      sendAuthError(ctx, err);
    }
  });

  // … the logged-in user types the code at /app/pair …
  router.post('/api/extension/pair/claim', async (ctx) => {
    const user = requireUser(ctx);
    if (!user) return;
    const parsed = await readJsonBody(ctx.req);
    if (!parsed.ok) {
      sendBodyError(ctx.req, ctx.res, parsed);
      return;
    }
    const b = parsed.value as { pairingId?: unknown; code?: unknown } | null;
    if (!b || typeof b.pairingId !== 'string' || typeof b.code !== 'string' || b.code.length > 32) {
      sendApiError(ctx.res, 400, 'INVALID_MESSAGE', 'pairingId and code must be strings.');
      return;
    }
    try {
      ctx.app.auth.claimPairing(user.id, b.pairingId, b.code);
      ctx.res.writeHead(204, { 'Cache-Control': 'no-store' });
      ctx.res.end();
    } catch (err) {
      sendAuthError(ctx, err);
    }
  });

  // … and the extension polls (Authorization: Bearer <pollToken>) until it receives its token.
  router.get('/api/extension/pair/:id', (ctx) => {
    try {
      sendJson(ctx.res, 200, ctx.app.auth.pollPairing(ctx.params.id ?? '', bearerToken(ctx.req)));
    } catch (err) {
      sendAuthError(ctx, err);
    }
  });
}
