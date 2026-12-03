import type { ExportDocument } from '../../export/doc-model';
import { NOTION_VERSION } from '../providers/notion';
import { callWithRetry, type RetryDeps, type TokenAccess } from '../http';
import { ExportError } from '../errors';
import { buildNotionBlocks, chunkBlocks, splitText, type NotionRichText } from './blocks';

export interface NotionClientOptions {
  apiBase: string;
  tokens: TokenAccess;
  retry: RetryDeps;
}

/** `8-4-4-4-12` UUID from 32 hex digits (with or without dashes); null for anything else. */
export function normalizePageId(raw: string): string | null {
  if (!/^([0-9a-fA-F]{32}|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/.test(raw)) return null;
  const h = raw.replace(/-/g, '').toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const NO_PAGE_SHARED = 'Share a Notion page with Minuvo first.';

export class NotionClient {
  constructor(private readonly options: NotionClientOptions) {}

  private async request(method: string, path: string, body: unknown): Promise<Record<string, any>> {
    const res = await callWithRetry(this.options.retry, this.options.tokens, (token, signal) =>
      fetch(`${this.options.apiBase}${path}`, {
        method,
        signal,
        headers: { Authorization: `Bearer ${token}`, 'Notion-Version': NOTION_VERSION, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
    try {
      return (await res.json()) as Record<string, any>;
    } catch {
      throw new ExportError('EXPORT_FAILED', 'The provider answered with an unreadable body.', true, res.status);
    }
  }

  /** First page the integration can see (used when the user gave no parent page). */
  private async firstSharedPage(): Promise<string> {
    const body = await this.request('POST', '/v1/search', { filter: { property: 'object', value: 'page' }, page_size: 1 });
    const id = (body.results as Array<{ id?: unknown }> | undefined)?.[0]?.id;
    if (typeof id !== 'string') throw new ExportError('EXPORT_FAILED', NO_PAGE_SHARED, false);
    return id;
  }

  /** Creates the page, then appends the remaining chunks in order. Returns the page URL. */
  async exportDocument(doc: ExportDocument, parentPageId?: string): Promise<{ url: string }> {
    const page = buildNotionBlocks(doc);
    const chunks = chunkBlocks(page.blocks);
    const parent = parentPageId ?? (await this.firstSharedPage());
    const title: NotionRichText[] = splitText(page.title).map((content) => ({ type: 'text', text: { content } }));

    // A first chunk that is an oversized toggle cannot go into the create call (its id would be unknown).
    const first = chunks[0] && !chunks[0].overflow ? chunks.shift()! : null;
    const created = await this.request('POST', '/v1/pages', {
      parent: { page_id: parent },
      properties: { title: { title } },
      ...(first ? { children: first.blocks } : {}),
    });
    const pageId = created.id;
    const url = created.url;
    if (typeof pageId !== 'string' || typeof url !== 'string') throw new ExportError('EXPORT_FAILED', 'The provider answered with an unexpected body.', true);

    for (const chunk of chunks) {
      const appended = await this.request('PATCH', `/v1/blocks/${pageId}/children`, { children: chunk.blocks });
      if (!chunk.overflow) continue;
      const toggleId = (appended.results as Array<{ id?: unknown }> | undefined)?.[0]?.id;
      if (typeof toggleId !== 'string') throw new ExportError('EXPORT_FAILED', 'The provider answered with an unexpected body.', true);
      for (const children of chunk.overflow) await this.request('PATCH', `/v1/blocks/${toggleId}/children`, { children });
    }
    return { url };
  }
}
