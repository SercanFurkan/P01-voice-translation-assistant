import type { SpeechServices } from '@p01/shared';
import type { AppConfig } from './config';
import type { ExportService } from './export/service';
import type { Logger } from './log';
import type { SessionManager } from './session/session-manager';
import type { SessionStore } from './storage/session-store';

/** Dependencies shared by HTTP routes, the WS gateway and sessions. Grows with each task. */
export interface AppContext {
  config: AppConfig;
  services: SpeechServices;
  log: Logger;
  sessions: SessionManager;
  store: SessionStore;
  exports: ExportService;
  /** Date.now() at process/app start. */
  startedAtMs: number;
}
