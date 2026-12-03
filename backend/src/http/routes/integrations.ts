import { INTEGRATION_PROVIDERS, type IntegrationProvider } from '@p01/shared';
import { sha256 } from '../../integrations/oauth-state';
import { requireAllowedOrigin } from '../body';
import { requireUser, sessionCookieValue } from '../auth';
import { sendApiError, sendJson } from '../respond';
import type { RouteContext, Router } from '../router';

const isProvider = (v: string): v is IntegrationProvider => (INTEGRATION_PROVIDERS as readonly string[]).includes(v);

/** 503 for every integration route when the server has no encryption key / redirect base (§18.2). Returns true if answered. */
export function answerIfDisabled(ctx: RouteContext): boolean {
  if (ctx.app.integrations.enabled) return false;
  sendApiError(ctx.res, 503, 'INTERNAL_ERROR', 'Integrations are not configured on this server.', false);
  return true;
}

function redirect(ctx: RouteContext, location: string): void {
  ctx.res.writeHead(302, { Location: location, 'Cache-Control': 'no-store' });
  ctx.res.end();
}

const resultUrl = (provider: IntegrationProvider, result: 'connected' | 'denied' | 'error'): string =>
  `/app/integrations?provider=${provider}&result=${result}`;

/** Provider from the path; answers 404 when unknown. */
function providerParam(ctx: RouteContext): IntegrationProvider | null {
  const id = ctx.params.provider ?? '';
  if (isProvider(id)) return id;
  sendApiError(ctx.res, 404, 'NOT_FOUND', 'Unknown integration provider.');
  return null;
}

export function registerIntegrationRoutes(router: Router): void {
  router.get('/api/integrations', (ctx) => {
    const user = requireUser(ctx);
    if (!user) return;
    sendJson(ctx.res, 200, ctx.app.integrations.list(user.id));
  });

  router.get('/api/integrations/:provider/connect', (ctx) => {
    const user = requireUser(ctx);
    if (!user) return;
    const provider = providerParam(ctx);
    if (!provider) return;
    if (answerIfDisabled(ctx)) return;
    if (!ctx.app.integrations.provider(provider)) {
      sendApiError(ctx.res, 503, 'INTERNAL_ERROR', 'This integration is not configured on this server.', false);
      return;
    }
    const cookie = sessionCookieValue(ctx.req) ?? '';
    redirect(ctx, ctx.app.integrations.begin(user.id, sha256(cookie), provider));
    ctx.app.log.info('integration connect started', { provider });
  });

  router.get('/api/integrations/:provider/callback', async (ctx) => {
    const user = requireUser(ctx);
    if (!user) return;
    const provider = providerParam(ctx);
    if (!provider) return;
    if (answerIfDisabled(ctx)) return;
    if (!ctx.app.integrations.provider(provider)) {
      sendApiError(ctx.res, 503, 'INTERNAL_ERROR', 'This integration is not configured on this server.', false);
      return;
    }
    const state = ctx.url.searchParams.get('state') ?? '';
    const binding = state
      ? ctx.app.integrations.states.consume(state, { userId: user.id, loginSessionHash: sha256(sessionCookieValue(ctx.req) ?? ''), provider })
      : null;
    if (!binding) {
      ctx.app.log.warn('integration callback rejected', { provider, reason: 'invalid state' });
      sendApiError(ctx.res, 400, 'INVALID_MESSAGE', 'Invalid or expired OAuth state.');
      return;
    }
    if (ctx.url.searchParams.has('error')) {
      ctx.app.log.info('integration connect denied', { provider });
      redirect(ctx, resultUrl(provider, 'denied'));
      return;
    }
    const code = ctx.url.searchParams.get('code');
    if (!code) {
      redirect(ctx, resultUrl(provider, 'error'));
      return;
    }
    try {
      await ctx.app.integrations.complete(user.id, provider, code, binding.codeVerifier);
    } catch (err) {
      ctx.app.log.warn('integration connect failed', { provider, httpStatus: (err as { status?: number }).status });
      redirect(ctx, resultUrl(provider, 'error'));
      return;
    }
    ctx.app.log.info('integration connected', { provider });
    redirect(ctx, resultUrl(provider, 'connected'));
  });

  router.delete('/api/integrations/:provider', async (ctx) => {
    if (!requireAllowedOrigin(ctx.req, ctx.res, ctx.app)) return;
    const user = requireUser(ctx);
    if (!user) return;
    const provider = providerParam(ctx);
    if (!provider) return;
    if (answerIfDisabled(ctx)) return;
    await ctx.app.integrations.disconnect(user.id, provider);
    ctx.res.writeHead(204, { 'Cache-Control': 'no-store' });
    ctx.res.end();
  });
}
