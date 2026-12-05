import type { SpeechServices } from '@p01/shared';
import type { AuthService } from './auth/service';
import type { AppConfig } from './config';
import type { IntegrationService } from './integrations/service';
import type { ExportService } from './export/service';
import type { BookmarkService } from './bookmarks/service';
import type { GlossaryRepository } from './glossary/repository';
import type { Logger } from './log';
import type { HealthProbe, MetricsSink, MetricsSource } from './metrics/types';
import type { ShareService } from './share/service';
import type { AccountService } from './meetings/account';
import type { MeetingDeletion } from './meetings/deletion';
import type { MeetingRepository } from './meetings/repository';
import type { UsageLedger } from './usage/ledger';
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
  /** Past meetings: list, search, title, retention queries. Null with STORAGE_BACKEND=files (§20.6). */
  meetings: MeetingRepository | null;
  /** Deletes one meeting everywhere (§20.11). */
  meetingDeletion: MeetingDeletion;
  /** Account deletion and export; null with STORAGE_BACKEND=files (§20.12). */
  accounts: AccountService | null;
  /** Owner-scoped glossaries (§22.2). Always backed by the SQLite file, in both storage backends. */
  glossaries: GlossaryRepository;
  /** Bookmarks of meetings (§22.4); SQLite in both storage backends. */
  bookmarks: BookmarkService;
  /** Accounts, login sessions and extension credentials (§14). */
  auth: AuthService;
  /** OAuth integrations and export jobs (§18). */
  integrations: IntegrationService;
  /** Email, Slack and webhook sharing (§19). */
  share: ShareService;
  /** Counters and gauges (§21.9): read by /api/metrics, written by sessions, gateway and routes. */
  metrics: MetricsSource & MetricsSink;
  /** Usage and cost records, minute limits and the daily cost guard (§21.7, §21.8). */
  usage: UsageLedger;
  /** Inputs of /readyz (§21.10). */
  health: HealthProbe;
  /** Date.now() at process/app start. */
  startedAtMs: number;
}
