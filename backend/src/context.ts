import type { SpeechServices } from '@p01/shared';
import type { AuthService } from './auth/service';
import type { AppConfig } from './config';
import type { IntegrationService } from './integrations/service';
import type { ExportService } from './export/service';
import type { Logger } from './log';
import type { ShareService } from './share/service';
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
  /** Accounts, login sessions and extension credentials (§14). */
  auth: AuthService;
  /** OAuth integrations and export jobs (§18). */
  integrations: IntegrationService;
  /** Email, Slack and webhook sharing (§19). */
  share: ShareService;
  /** Date.now() at process/app start. */
  startedAtMs: number;
}
