import { randomBytes, randomUUID } from 'node:crypto';
import {
  AUDIO_FORMAT,
  type ServerMessage,
  type ServiceHealth,
  type SessionConfig,
  type SessionConfigInput,
  type SessionId,
  type SessionState,
  type SpeechServices,
  type SttConnectionStatus,
  type SttStream,
  type TranscriptDownloads,
} from '@p01/shared';
import type { AppConfig } from '../config';
import { DEFAULT_BIDIRECTIONAL } from '@p01/shared';
import type { Logger } from '../log';
import type { ClientSink } from './types';

export interface SessionDeps {
  config: AppConfig;
  services: SpeechServices;
  log: Logger;
}

export function downloadsFor(id: SessionId): TranscriptDownloads {
  return {
    markdown: `/api/sessions/${id}/transcript?format=md`,
    text: `/api/sessions/${id}/transcript?format=txt`,
  };
}

export function resolveConfig(input: SessionConfigInput, translatePartials: boolean): SessionConfig {
  return {
    sourceLanguage: input.sourceLanguage,
    targetLanguage: input.targetLanguage,
    bidirectional: input.bidirectional ?? DEFAULT_BIDIRECTIONAL,
    summaryLanguage: input.summaryLanguage ?? input.targetLanguage,
    audioSources: input.audioSources,
    translatePartials,
  };
}

/** One meeting. Owns the STT stream, the pipeline state and the (possibly absent) client connection. */
export class Session {
  readonly id: SessionId = randomUUID();
  readonly resumeToken: string = randomBytes(32).toString('base64url');
  readonly config: SessionConfig;
  readonly startedAt = new Date();
  readonly log: Logger;

  state: SessionState = 'active';
  sttStatus: SttConnectionStatus = 'connecting';
  translationHealth: ServiceHealth = 'ok';
  /** Milliseconds of audio received (byte count / 32). */
  audioMsReceived = 0;

  private sink: ClientSink | null;
  private stream: SttStream | null = null;

  constructor(
    input: SessionConfigInput,
    sink: ClientSink,
    private readonly deps: SessionDeps,
  ) {
    this.config = resolveConfig(input, deps.config.translatePartials);
    this.sink = sink;
    this.log = deps.log.child({ sessionId: this.id });
  }

  /** Open the STT stream, then announce the session. Throws a ProviderError-shaped error on failure. */
  async open(): Promise<void> {
    const { config, services } = this.deps;
    const hints = this.config.bidirectional
      ? [this.config.sourceLanguage, this.config.targetLanguage]
      : [this.config.sourceLanguage];
    this.stream = await services.stt.openStream(
      {
        languageHints: hints,
        audio: AUDIO_FORMAT,
        maxEndpointDelayMs: config.sttMaxEndpointDelayMs,
        clientReferenceId: this.id,
      },
      {
        onPartial: () => {},
        onFinal: () => {},
        onClose: () => {},
      },
    );
    this.sttStatus = 'connected';
    this.send({
      type: 'session.started',
      sessionId: this.id,
      resumeToken: this.resumeToken,
      config: this.config,
      startedAt: this.startedAt.toISOString(),
      services: services.modes,
      downloads: downloadsFor(this.id),
    });
    this.sendStatus();
  }

  get isActive(): boolean {
    return this.state === 'active';
  }

  /** Accepts a validated PCM frame from the client. */
  writeAudio(pcm: Uint8Array): void {
    if (this.state !== 'active' || !this.stream) return;
    this.audioMsReceived += pcm.length / 32;
    this.stream.write(pcm);
  }

  statusMessage(): ServerMessage {
    return {
      type: 'status',
      sessionId: this.id,
      state: this.state,
      stt: this.sttStatus,
      translation: this.translationHealth,
      services: this.deps.services.modes,
    };
  }

  sendStatus(): void {
    this.send(this.statusMessage());
  }

  send(message: ServerMessage): void {
    this.sink?.send(message);
  }

  /** The browser connection went away. */
  detach(): void {
    this.sink = null;
    if (this.state === 'active') this.state = 'detached';
  }

  /** Release upstream resources (used on failed start and shutdown). */
  dispose(): void {
    this.stream?.abort();
    this.stream = null;
  }
}
