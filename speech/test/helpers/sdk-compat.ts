/**
 * Compile-time only (never executed): proves our request bodies are accepted by the real SDK
 * types, so a fake-client test can't pass with parameters the real client would reject.
 */
import type Anthropic from '@anthropic-ai/sdk';
import type { FinalNotesRequestBody } from '../../src/notes/claude-notes-generator';
import type { LiveNotesRequestBody } from '../../src/notes/claude-live-notes';
import type { TranslationRequestBody } from '../../src/translate/claude-translator';

export function sdkAcceptsTranslationBody(client: Anthropic, body: TranslationRequestBody) {
  return client.messages.stream(body);
}

export function sdkAcceptsFinalNotesBody(client: Anthropic, body: FinalNotesRequestBody) {
  return client.beta.messages.stream(body);
}

export function sdkAcceptsLiveNotesBody(client: Anthropic, body: LiveNotesRequestBody) {
  return client.messages.create(body);
}
