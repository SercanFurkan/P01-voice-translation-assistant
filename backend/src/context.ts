import type { SpeechServices } from '@p01/shared';
import type { AppConfig } from './config';
import type { Logger } from './log';

/** Dependencies shared by HTTP routes, the WS gateway and sessions. Grows with each task. */
export interface AppContext {
  config: AppConfig;
  services: SpeechServices;
  log: Logger;
  /** Date.now() at process/app start. */
  startedAtMs: number;
}
