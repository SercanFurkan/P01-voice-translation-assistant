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

export const NOTES_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'overview', 'keywords', 'keyPoints', 'decisions', 'actionItems', 'openQuestions'],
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
  },
} as const;
