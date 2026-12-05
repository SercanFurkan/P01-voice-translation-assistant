/**
 * JSON schema for `output_config.format` (structured outputs), identical for final and live notes
 * (ARCHITECTURE §12.9). `src` = supporting transcript line numbers (`segment.index`).
 * Every object has `additionalProperties: false` and lists all properties as required.
 */
const SRC = { type: 'array', items: { type: 'integer' }, description: 'Supporting transcript line numbers.' } as const;

const NOTE_ITEM = {
  type: 'object',
  additionalProperties: false,
  required: ['text', 'src'],
  properties: { text: { type: 'string' }, src: SRC },
} as const;

const MOMENT_KIND_ENUM = ['decision', 'action', 'question', 'key'];

const MOMENT = {
  type: 'object',
  additionalProperties: false,
  required: ['text', 'kind', 'src'],
  properties: {
    text: { type: 'string', description: 'One short sentence saying what happened at this moment.' },
    kind: { type: 'string', enum: MOMENT_KIND_ENUM },
    src: SRC,
  },
} as const;

export const NOTES_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'overview', 'keywords', 'keyPoints', 'decisions', 'actionItems', 'openQuestions', 'moments'],
  properties: {
    title: { type: 'string', description: 'Short meeting title (at most 10 words).' },
    overview: { type: 'string', description: '2-4 sentences: purpose and outcome.' },
    keywords: {
      type: 'array',
      items: { type: 'string' },
      description: '3-8 short keywords or key phrases (at most 4 words each), most important first.',
    },
    keyPoints: { type: 'array', items: NOTE_ITEM },
    decisions: { type: 'array', items: NOTE_ITEM },
    actionItems: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['owner', 'task', 'due', 'src'],
        properties: {
          owner: { type: ['string', 'null'] },
          task: { type: 'string' },
          due: { type: ['string', 'null'] },
          src: SRC,
        },
      },
    },
    openQuestions: { type: 'array', items: NOTE_ITEM },
    moments: {
      type: 'array',
      items: MOMENT,
      description: 'Turning points of the meeting only (a decision, a commitment, a question that changes direction, a number or date that matters); not a recap.',
    },
  },
} as const;

const SPEAKER_REFS = {
  type: 'array',
  items: { type: 'integer' },
  description: 'Numbers from the <speakers> block of who said, proposed or asked the item (may be empty).',
} as const;

const NOTE_ITEM_WITH_SPEAKERS = {
  type: 'object',
  additionalProperties: false,
  required: ['text', 'src', 'speakerRefs'],
  properties: { text: { type: 'string' }, src: SRC, speakerRefs: SPEAKER_REFS },
} as const;

/**
 * Schema used only in attribution mode (ARCHITECTURE §17.4): every note item gains required `speakerRefs`,
 * action items gain required `ownerRef` (integer or null). The plain NOTES_JSON_SCHEMA above never changes.
 */
export const NOTES_JSON_SCHEMA_WITH_SPEAKERS = {
  ...NOTES_JSON_SCHEMA,
  properties: {
    ...NOTES_JSON_SCHEMA.properties,
    keyPoints: { type: 'array', items: NOTE_ITEM_WITH_SPEAKERS },
    decisions: { type: 'array', items: NOTE_ITEM_WITH_SPEAKERS },
    actionItems: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['owner', 'ownerRef', 'task', 'due', 'src'],
        properties: {
          owner: { type: ['string', 'null'] },
          ownerRef: {
            type: ['integer', 'null'],
            description: 'Number from the <speakers> block of the person responsible, or null.',
          },
          task: { type: 'string' },
          due: { type: ['string', 'null'] },
          src: SRC,
        },
      },
    },
    openQuestions: { type: 'array', items: NOTE_ITEM_WITH_SPEAKERS },
  },
} as const;

/**
 * The schema for a request: with speaker fields in attribution mode, the unchanged one otherwise. With `bookmarks`
 * (final notes of a meeting with user bookmarks, ARCHITECTURE §22.4) the moment kind may also be "bookmark".
 */
export function notesSchemaFor(attribution: boolean, bookmarks = false): Record<string, unknown> {
  const base = (attribution ? NOTES_JSON_SCHEMA_WITH_SPEAKERS : NOTES_JSON_SCHEMA) as unknown as Record<string, unknown>;
  if (!bookmarks) return base;
  const schema = structuredClone(base) as { properties: { moments: { items: { properties: { kind: { enum: string[] } } } } } };
  schema.properties.moments.items.properties.kind.enum = [...MOMENT_KIND_ENUM, 'bookmark'];
  return schema as unknown as Record<string, unknown>;
}
