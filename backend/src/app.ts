import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { SpeechServices } from '@p01/shared';
import { defaultAllowedOrigins, parseConfig, type AppConfig, type Env } from './config';
import type { AppContext } from './context';
import { isClosingAfterBodyError } from './http/body';
import { createStaticHandler } from './http/static';
import { buildSecurityHeaders, setHeaders } from './http/security-headers';
import { checkProduction } from './production-check';
import { Router } from './http/router';
import { registerRoutes } from './http/routes';
import { ChromiumPdfRenderer } from './export/pdf/chromium-renderer';
import { loadFontCss } from './export/pdf/fonts';
import { ExportService, type ExportBuilders } from './export/service';
import type { PdfRenderer } from './export/pdf-renderer';
import { collectSecrets, createLogger, type Logger } from './log';
import { AuthService } from './auth/service';
import { SqliteUserStore } from './auth/user-store';
import { ExportJobRunner } from './integrations/jobs';
import { IntegrationService } from './integrations/service';
import type { IntegrationEndpointOverrides } from './integrations/endpoints';
import { ShareService } from './share/service';
import type { EgressOptions } from './share/egress';
import { SmtpEmailSender, type EmailSender } from './share/email/sender';
import { openDatabase } from './db/database';
import { RetentionJob, type RetentionClock } from './meetings/retention';
import { AccountService } from './meetings/account';
import { MeetingDeletion } from './meetings/deletion';
import { SqliteBookmarkRepository } from './bookmarks/repository';
import { BookmarkService } from './bookmarks/service';
import { SqliteGlossaryRepository } from './glossary/repository';
import type { MeetingRepository } from './meetings/repository';
import { MetricsRegistry } from './metrics/registry';
import type { HealthProbe } from './metrics/types';
import { UsageLedger } from './usage/ledger';
import type { UsagePrices } from './usage/prices';
import { SessionManager } from './session/session-manager';
import { sweepTempAudio, tempAudioDir } from './session/audio-retention';
import { createSessionStorage } from './storage/factory';
import { loadSpeechServices } from './services';
import { WsGateway } from './ws/gateway';
import type { HeartbeatOptions } from './ws/heartbeat';

export interface CreateAppOptions {
  /** Parsed like process.env. PORT=0 picks a random port. */
  env: Env;
  /** Default: createSpeechServices(env) from @p01/speech. */
  services?: SpeechServices;
  /** Default: JSON logger on stdout honoring LOG_LEVEL. */
  logger?: Logger;
  /** Folder served for non-API requests. Default: <repo>/frontend/dist (only used when it exists). */
  frontendDistDir?: string;
  /** PDF renderer (tests inject a fake). Default: headless Chromium (PDF answers 503 when none is installed). */
  pdfRenderer?: PdfRenderer;
  /** Overrides of the DOCX/ZIP builders (tests). */
  exportBuilders?: Partial<ExportBuilders>;
  /** WS-level heartbeat tuning (tests). */
  wsHeartbeat?: HeartbeatOptions;
  /** Provider base URLs (tests point them at fake local servers). Not configurable by env. */
  integrationEndpoints?: IntegrationEndpointOverrides;
  /** Clock of the integrations (token expiry, state TTL). Default Date.now. */
  integrationsNow?: () => number;
  /** Sleep of the export retries/throttle (tests inject a fake). */
  integrationsSleep?: (ms: number) => Promise<void>;
  /** Minimum gap between Notion requests (tests use 0). */
  notionGapMs?: number;
  /** Egress guard options of webhook deliveries. Tests allow plain http to 127.0.0.1 and inject a resolver; never from env. */
  egress?: EgressOptions;
  /** Email sender (tests inject a mock). Default: SMTP from SMTP_URL, or none (email disabled). */
  emailSender?: EmailSender;
  /** Test-only: replaces the repository of the storage backend (route tests use an in-memory fake). Never from env. */
  meetingRepository?: MeetingRepository;
  /** Test-only clock of the retention job (fake timers). Never from env. */
  meetingsClock?: RetentionClock;
  /** Test-only clock of the usage ledger (fake UTC days). Never from env. */
  usageClock?: { now(): number };
  /** Clock of the bookmark rate limit (tests). */
  bookmarksNow?: () => number;
  /** Test-only price table of the usage ledger. Never from env. */
  usagePrices?: UsagePrices;
}

export interface AppHandle {
  port: number;
  url: string;
  /** Ends sessions gracefully, then stops the HTTP server. */
  close(): Promise<void>;
  /** SIGTERM step 1 (ARCHITECTURE §21.11): /readyz answers 503 and new WS upgrades 503. Idempotent. */
  beginDrain(): void;
}

/** Internal handle with extras for tests/main. */
export interface RunningApp extends AppHandle {
  config: AppConfig;
  server: Server;
  gateway: WsGateway;
  context: AppContext;
}

export async function createApp(options: CreateAppOptions): Promise<AppHandle> {
  return startApp(options);
}

export async function startApp(options: CreateAppOptions): Promise<RunningApp> {
  const parsed = parseConfig(options.env);
  const config: AppConfig = options.frontendDistDir ? { ...parsed, frontendDistDir: options.frontendDistDir } : parsed;
  const log =
    options.logger ?? createLogger({ level: config.logLevel, secrets: collectSecrets(options.env) });
  const services = options.services ?? (loadSpeechServices(options.env));

  const db = openDatabase(config.databasePath);
  const metrics = new MetricsRegistry();
  const health: HealthProbe & { draining: boolean } = {
    draining: false,
    databaseOk: () => {
      try {
        db.prepare('SELECT 1').get();
        return true;
      } catch {
        return false;
      }
    },
  };
  const storage = createSessionStorage({
    config,
    db,
    log: log.child({ component: 'storage' }),
    hooks: { onWriteError: (sessionId) => sessions.get(sessionId)?.notifyStorageFailure() },
  });
  const store = storage.store;
  const glossaries = new SqliteGlossaryRepository(db);
  const bookmarks = new BookmarkService(new SqliteBookmarkRepository(db), options.bookmarksNow);
  const usage = new UsageLedger({
    db,
    log: log.child({ component: 'usage' }),
    dailyCostLimitUsd: config.dailyCostLimitUsd,
    sttModel: options.env.SONIOX_STT_MODEL?.trim() || 'stt-rt-v6',
    mock: {
      stt: services.modes.stt.mode === 'mock',
      translation: services.modes.translator.mode === 'mock',
      notes: services.modes.notes.mode === 'mock',
      liveNotes: services.modes.liveNotes.mode === 'mock',
    },
    ...(options.usageClock ? { clock: options.usageClock } : {}),
    ...(options.usagePrices ? { prices: options.usagePrices } : {}),
  });
  metrics.bind({ cost: () => usage.costSnapshot() });
  const sessions: SessionManager = new SessionManager({ config, services, log, store, usage, metrics, glossaries, bookmarks, isDraining: () => health.draining, ...(options.usageClock ? { now: () => options.usageClock!.now() } : {}), onPrimaryNotesReady: (event) => share.onPrimaryNotesReady(event) });
  const exports = new ExportService({
    log,
    pdfRenderTimeoutMs: config.pdfRenderTimeoutMs,
    renderer: options.pdfRenderer ?? new ChromiumPdfRenderer({ executablePath: config.pdfChromiumPath, sandbox: config.pdfChromiumSandbox }),
    fontCss: loadFontCss,
    ...(options.exportBuilders ? { builders: options.exportBuilders } : {}),
  });
  const auth = new AuthService({
    store: new SqliteUserStore(db),
    log: log.child({ component: 'auth' }),
    settings: {
      sessionTtlMs: config.sessionCookieTtlMs,
      sessionIdleTtlMs: config.sessionIdleTtlMs,
      extensionTokenTtlMs: config.extensionTokenTtlMs,
      rateLimitMax: config.loginRateLimitMax,
      rateLimitIpMax: config.loginRateLimitIpMax,
      pairingRateLimitIpMax: config.pairingRateLimitIpMax,
      rateLimitWindowMs: config.loginRateLimitWindowMs,
    },
  });
  const integrations = new IntegrationService({
    config: config.integrations,
    db,
    log: log.child({ component: 'integrations' }),
    ...(options.integrationEndpoints ? { endpoints: options.integrationEndpoints } : {}),
    ...(options.integrationsNow ? { now: options.integrationsNow } : {}),
  });
  if (config.sharing.emailDisabledReason) log.warn(`email disabled: ${config.sharing.emailDisabledReason}`);
  if (!config.integrations.enabled) log.warn(`integrations disabled: ${config.integrations.disabledReason}`);
  const share = new ShareService({
    db,
    integrations,
    log: log.child({ component: 'share' }),
    config,
    exports,
    auth,
    findSession: (id) => sessions.find(id),
    emailSender: options.emailSender ?? (config.sharing.emailEnabled ? new SmtpEmailSender(config.sharing.smtpUrl!) : null),
    now: options.integrationsNow ?? Date.now,
    sleep: options.integrationsSleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms))),
    ...(options.egress ? { egress: options.egress } : {}),
  });
  const meetings: MeetingRepository | null = options.meetingRepository ?? storage.repository;
  const meetingDeletion = new MeetingDeletion({
    dataDir: config.dataDir,
    sessions,
    repository: meetings,
    jobStore: integrations.jobStore,
    emailLog: share.emailLog,
    share,
    exportCache: exports.cache,
    bookmarks,
    log: log.child({ component: 'meetings' }),
  });
  const accounts = meetings
    ? new AccountService({
        repository: meetings,
        sessions,
        deletion: meetingDeletion,
        auth,
        integrations,
        usage,
        glossaries,
        bookmarks,
        closeUserSockets: (userId) => void gateway.closeUser(userId, 'account deleted'),
        log: log.child({ component: 'account' }),
      })
    : null;
  let retention: RetentionJob | null = null;
  if (config.sessionRetentionDays !== null) {
    if (storage.backend === 'files') {
      log.warn('SESSION_RETENTION_DAYS ignored: it needs STORAGE_BACKEND=db');
    } else if (meetings) {
      retention = new RetentionJob({
        days: config.sessionRetentionDays,
        repository: meetings,
        deletion: meetingDeletion,
        sessions,
        log: log.child({ component: 'retention' }),
        ...(options.meetingsClock ? { clock: options.meetingsClock } : {}),
      });
    }
  }
  const context: AppContext = { config, services, log, sessions, store, exports, meetings, meetingDeletion, accounts, glossaries, bookmarks, auth, integrations, share, metrics, health, usage, startedAtMs: Date.now() };
  const router = new Router();
  registerRoutes(router);
  const securityHeaders = buildSecurityHeaders(config);
  router.setFallback(createStaticHandler(config.frontendDistDir, { htmlHeaders: securityHeaders.html, assetHeaders: securityHeaders.asset, blockSourceMaps: config.production }));

  const server = createServer((req, res) => {
    // A request pipelined behind a 413 + `Connection: close` (sent during its lingering close) is never processed.
    if (isClosingAfterBodyError(req.socket)) {
      log.warn('request after 413 dropped', { kind: 'http' }); // no path, headers or body
      req.socket.destroy();
      return;
    }
    setHeaders(res, securityHeaders.api);
    res.on('finish', () => metrics.http(res.statusCode));
    void router.handle(req, res, context);
  });

  const gateway = new WsGateway(context, options.wsHeartbeat ? { heartbeat: options.wsHeartbeat } : {});
  gateway.attach(server);
  metrics.bind({ sessions: () => sessions.stateCounts(), wsConnections: () => gateway.connectionCount });
  integrations.jobs = new ExportJobRunner({
    service: integrations,
    log: log.child({ component: 'export-jobs' }),
    findSession: (id) => sessions.find(id),
    notify: (userId, message) => void gateway.sendToUser(userId, message),
    ...(options.integrationsNow ? { now: options.integrationsNow } : {}),
    ...(options.integrationsSleep ? { sleep: options.integrationsSleep } : {}),
    ...(options.notionGapMs !== undefined ? { notionGapMs: options.notionGapMs } : {}),
  });
  // Slack/webhook deliveries sleep between retries, so they get their own slots (§19.8): 4 running, 2 per user.
  integrations.deliveryJobs = new ExportJobRunner({
    service: integrations,
    log: log.child({ component: 'export-jobs' }),
    findSession: (id) => sessions.find(id),
    notify: (userId, message) => void gateway.sendToUser(userId, message),
    concurrency: 4,
    perUserLimit: 2,
    ...(options.integrationsNow ? { now: options.integrationsNow } : {}),
    ...(options.integrationsSleep ? { sleep: options.integrationsSleep } : {}),
  });
  integrations.jobs.peers.push(integrations.deliveryJobs);

  try {
    // Folders of earlier versions are imported before the first request (ARCHITECTURE §20.9); a bad folder never throws.
    await storage.importLegacy();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(config.port, config.host, () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (err) {
    metrics.close();
    db.close();
    throw err;
  }

  retention?.start();
  usage.start();
  // Temp audio of the speaker pass (ARCHITECTURE §17.13). At startup no session is running (one process), so every
  // leftover goes; afterwards files older than 24 h every 6 h.
  const audioLog = log.child({ component: 'tmp-audio' });
  void sweepTempAudio(tempAudioDir(config.dataDir), audioLog, Date.now(), Number.NEGATIVE_INFINITY);
  const audioSweep = setInterval(() => void sweepTempAudio(tempAudioDir(config.dataDir), audioLog), 6 * 3_600_000);
  audioSweep.unref();
  const port = (server.address() as AddressInfo).port;
  if (config.port === 0 && !options.env.ALLOWED_ORIGINS?.trim()) config.allowedOrigins = defaultAllowedOrigins(port);
  const host = config.host.includes(':') ? `[${config.host}]` : config.host;
  const url = `http://${host}:${port}`;
  log.info('server listening', {
    url,
    stt: `${services.modes.stt.provider}(${services.modes.stt.mode})`,
    translator: `${services.modes.translator.model}(${services.modes.translator.mode})`,
    notes: `${services.modes.notes.model}(${services.modes.notes.mode})`,
    liveNotes: services.modes.liveNotes.enabled ? `${services.modes.liveNotes.model}(${services.modes.liveNotes.mode})` : 'off',
    authRequired: config.authRequired,
    storage: config.storageBackend,
    speakerPass: config.postDiarization && services.postDiarizer ? services.postDiarizer.model : 'off',
  });

  if (config.production) for (const warning of checkProduction(options.env, config).warnings) log.warn(warning);
  const beginDrain = (): void => {
    health.draining = true;
  };
  let closing: Promise<void> | null = null;
  const close = (): Promise<void> => {
    closing ??= (async () => {
      beginDrain();
      log.info('closing: ending sessions');
      clearInterval(audioSweep);
      await retention?.close();
      await sessions.shutdown().catch((err: unknown) => log.error('session shutdown failed', { err }));
      gateway.closeAll('server closing');
      await Promise.race([integrations.jobs.whenIdle(), new Promise((resolve) => setTimeout(resolve, 5000).unref())]);
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      usage.close(); // final usage flush, after the last session ended
      metrics.close();
      db.close();
    })();
    return closing;
  };

  return { port, url, close, beginDrain, config, server, gateway, context };
}
