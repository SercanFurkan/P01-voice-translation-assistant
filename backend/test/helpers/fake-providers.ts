import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { IntegrationEndpointOverrides } from '../../src/integrations/endpoints';

export interface RecordedRequest {
  method: string;
  /** Path without query. */
  path: string;
  query: URLSearchParams;
  headers: IncomingMessage['headers'];
  body: Buffer;
  text(): string;
  json(): any;
}

export interface FakeReply {
  status?: number;
  json?: unknown;
  headers?: Record<string, string>;
}

export type FakeHandler = (req: RecordedRequest) => FakeReply | Promise<FakeReply>;

/** Local HTTP server on 127.0.0.1 that records every request and answers from a route table. */
export class FakeServer {
  readonly requests: RecordedRequest[] = [];
  private readonly routes = new Map<string, FakeHandler>();
  private server!: Server;
  url = '';

  /** Registers (or replaces) the answer of `METHOD /path`. */
  on(method: string, path: string, handler: FakeHandler | FakeReply): this {
    this.routes.set(`${method} ${path}`, typeof handler === 'function' ? handler : () => handler);
    return this;
  }

  count(method: string, path: string): number {
    return this.requests.filter((r) => r.method === method && r.path === path).length;
  }

  async start(): Promise<this> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
      this.server.closeAllConnections();
    });
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url ?? '/', 'http://x');
    const recorded: RecordedRequest = {
      method: req.method ?? 'GET',
      path: url.pathname,
      query: url.searchParams,
      headers: req.headers,
      body,
      text: () => body.toString('utf8'),
      json: () => JSON.parse(body.toString('utf8')),
    };
    this.requests.push(recorded);
    const handler = this.routes.get(`${recorded.method} ${recorded.path}`);
    const reply = handler ? await handler(recorded) : { status: 404, json: { error: 'no route' } };
    const payload = reply.json === undefined ? '' : JSON.stringify(reply.json);
    res.writeHead(reply.status ?? 200, { 'Content-Type': 'application/json', ...reply.headers });
    res.end(payload);
  }
}

export interface FakeProviders {
  notion: FakeServer;
  google: FakeServer;
  endpoints: IntegrationEndpointOverrides;
  close(): Promise<void>;
}

/** Notion + Google fakes with happy-path defaults for OAuth and both exports. Tests override with `.on`. */
export async function startFakeProviders(): Promise<FakeProviders> {
  const notion = await new FakeServer().start();
  const google = await new FakeServer().start();
  notion
    .on('POST', '/v1/oauth/token', { json: { access_token: 'notion-access-1', workspace_name: 'Acme Workspace' } })
    .on('POST', '/v1/oauth/revoke', { json: {} })
    .on('POST', '/v1/pages', { json: { id: 'aaaaaaaa-0000-0000-0000-000000000001', url: 'https://www.notion.so/fake-page' } })
    .on('POST', '/v1/search', { json: { results: [{ id: 'bbbbbbbb-0000-0000-0000-000000000002' }] } });
  google
    .on('POST', '/token', { json: { access_token: 'google-access-1', refresh_token: 'google-refresh-1', expires_in: 3600 } })
    .on('POST', '/revoke', { json: {} })
    .on('POST', '/upload/drive/v3/files', { json: { id: 'doc1', webViewLink: 'https://docs.google.com/document/d/doc1/edit' } });
  return {
    notion,
    google,
    endpoints: {
      notion: { apiBase: notion.url, authorizeUrl: `${notion.url}/v1/oauth/authorize` },
      google: {
        authorizeUrl: `${google.url}/auth`,
        tokenUrl: `${google.url}/token`,
        revokeUrl: `${google.url}/revoke`,
        uploadUrl: `${google.url}/upload/drive/v3/files`,
      },
    },
    close: async () => {
      await notion.close();
      await google.close();
    },
  };
}
