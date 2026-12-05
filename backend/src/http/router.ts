import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AppContext } from '../context';
import { sendApiError } from './respond';

export interface RouteContext {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  params: Readonly<Record<string, string>>;
  app: AppContext;
}

export type RouteHandler = (ctx: RouteContext) => void | Promise<void>;

interface Route {
  method: string;
  segments: string[];
  handler: RouteHandler;
}

/** Called for non-API GET/HEAD requests nobody else handled (static files). Return true if handled. */
export type FallbackHandler = (req: IncomingMessage, res: ServerResponse, url: URL) => boolean | Promise<boolean>;

/** Tiny exact-match router: `/api/sessions/:id/transcript`. No regexes, no wildcards. */
export class Router {
  private readonly routes: Route[] = [];
  private fallback: FallbackHandler | null = null;

  add(method: string, pattern: string, handler: RouteHandler): this {
    this.routes.push({ method: method.toUpperCase(), segments: split(pattern), handler });
    return this;
  }

  get(pattern: string, handler: RouteHandler): this {
    return this.add('GET', pattern, handler);
  }

  post(pattern: string, handler: RouteHandler): this {
    return this.add('POST', pattern, handler);
  }

  delete(pattern: string, handler: RouteHandler): this {
    return this.add('DELETE', pattern, handler);
  }

  put(pattern: string, handler: RouteHandler): this {
    return this.add('PUT', pattern, handler);
  }

  patch(pattern: string, handler: RouteHandler): this {
    return this.add('PATCH', pattern, handler);
  }

  setFallback(fn: FallbackHandler): void {
    this.fallback = fn;
  }

  async handle(req: IncomingMessage, res: ServerResponse, app: AppContext): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase();
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      sendApiError(res, 400, 'INVALID_MESSAGE', 'Malformed request URL.');
      return;
    }
    const parts = split(url.pathname);
    let pathMatched = false;
    const allowed = new Set<string>();

    for (const route of this.routes) {
      const params = match(route.segments, parts);
      if (!params) continue;
      pathMatched = true;
      allowed.add(route.method);
      const effective = method === 'HEAD' && route.method === 'GET' ? 'HEAD' : route.method;
      if (effective !== method) continue;
      try {
        await route.handler({ req, res, url, params, app });
      } catch (err) {
        app.log.error('route handler failed', { path: url.pathname, err });
        if (!res.headersSent) sendApiError(res, 500, 'INTERNAL_ERROR', 'Internal server error.', true);
        else res.destroy();
      }
      return;
    }

    if (pathMatched) {
      sendApiError(res, 405, 'INVALID_MESSAGE', `Method ${method} not allowed.`, false, {
        Allow: [...allowed].join(', '),
      });
      return;
    }

    const isApi = url.pathname === '/api' || url.pathname.startsWith('/api/');
    if (!isApi && this.fallback && (method === 'GET' || method === 'HEAD')) {
      if (await this.fallback(req, res, url)) return;
    }
    sendApiError(res, 404, 'NOT_FOUND', 'Not found.');
  }
}

function split(path: string): string[] {
  return path.split('/').filter((s) => s !== '');
}

function match(pattern: string[], parts: string[]): Record<string, string> | null {
  if (pattern.length !== parts.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < pattern.length; i++) {
    const p = pattern[i]!;
    const part = parts[i]!;
    if (p.startsWith(':')) {
      try {
        params[p.slice(1)] = decodeURIComponent(part);
      } catch {
        return null;
      }
    } else if (p !== part) return null;
  }
  return params;
}
