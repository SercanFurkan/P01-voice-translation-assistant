import type { ActionItem, MeetingSummary, SummaryDecision } from '@p01/shared';

/**
 * JSON schema for `output_config.format` (structured outputs). Mirrors `MeetingSummary` minus the
 * server-filled fields (`sessionId`, `generatedAt`, `model`, `language`). Every object has
 * `additionalProperties: false` and lists all properties as required, as structured outputs demand.
 */
export const SUMMARY_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'overview', 'keyPoints', 'decisions', 'actionItems'],
  properties: {
    title: { type: 'string', description: 'Short meeting title (max ~10 words).' },
    overview: { type: 'string', description: '3-8 sentence overview of the meeting.' },
    keyPoints: { type: 'array', items: { type: 'string' } },
    decisions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['text', 'sourceSegmentIds'],
        properties: {
          text: { type: 'string' },
          sourceSegmentIds: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    actionItems: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['owner', 'task', 'due', 'sourceSegmentIds'],
        properties: {
          owner: { type: ['string', 'null'] },
          task: { type: 'string' },
          due: { type: ['string', 'null'] },
          sourceSegmentIds: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
} as const;

export type ParsedSummaryBody = Pick<MeetingSummary, 'title' | 'overview' | 'keyPoints' | 'decisions' | 'actionItems'>;

const DEFAULT_TITLE = 'Meeting summary';

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function nonEmptyString(v: unknown): string | null {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : null;
}

function stringOrNull(v: unknown): string | null {
  return nonEmptyString(v);
}

function ids(v: unknown, known: ReadonlySet<string>): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const x of v) {
    if (typeof x === 'string' && known.has(x) && !out.includes(x)) out.push(x);
  }
  return out;
}

/**
 * Validate the model output and drop what is invalid instead of failing: bad items are skipped,
 * unknown segment ids are removed, a missing title falls back to a default.
 * Returns null only if the value is not an object or has neither title nor overview.
 */
export function validateSummaryBody(value: unknown, knownSegmentIds: ReadonlySet<string>): ParsedSummaryBody | null {
  if (!isRecord(value)) return null;
  const title = nonEmptyString(value.title);
  const overview = nonEmptyString(value.overview);
  if (title === null && overview === null) return null;

  const keyPoints = Array.isArray(value.keyPoints)
    ? value.keyPoints.map(nonEmptyString).filter((s): s is string => s !== null)
    : [];

  const decisions: SummaryDecision[] = [];
  if (Array.isArray(value.decisions)) {
    for (const d of value.decisions) {
      if (!isRecord(d)) continue;
      const text = nonEmptyString(d.text);
      if (text === null) continue;
      decisions.push({ text, sourceSegmentIds: ids(d.sourceSegmentIds, knownSegmentIds) });
    }
  }

  const actionItems: ActionItem[] = [];
  if (Array.isArray(value.actionItems)) {
    for (const a of value.actionItems) {
      if (!isRecord(a)) continue;
      const task = nonEmptyString(a.task);
      if (task === null) continue;
      actionItems.push({
        owner: stringOrNull(a.owner),
        task,
        due: stringOrNull(a.due),
        sourceSegmentIds: ids(a.sourceSegmentIds, knownSegmentIds),
      });
    }
  }

  return { title: title ?? DEFAULT_TITLE, overview: overview ?? '', keyPoints, decisions, actionItems };
}

/** Parse model text as JSON; tolerates a Markdown code fence or text around one JSON object. */
export function parseJsonLoose(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // fall through to repair
  }
  const fenced = /```(?:json)?\s*([\s\S]*?)```/iu.exec(trimmed);
  if (fenced?.[1]) {
    try {
      return JSON.parse(fenced[1].trim());
    } catch {
      // fall through
    }
  }
  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first !== -1 && last > first) {
    try {
      return JSON.parse(trimmed.slice(first, last + 1));
    } catch {
      // give up
    }
  }
  return undefined;
}
