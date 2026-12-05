import { startApp, type CreateAppOptions, type RunningApp } from '../../src/app';
import { silentLogger } from '../../src/log';
import type { SpeechServices } from '@p01/shared';
import { createFakeServices } from './fake-services';
import { makeTmpDir } from './tmp';

export async function startTestApp(
  env: Record<string, string | undefined> = {},
  services: SpeechServices = createFakeServices(),
  extra: Partial<Pick<CreateAppOptions, 'pdfRenderer' | 'exportBuilders' | 'logger' | 'integrationEndpoints' | 'integrationsNow' | 'integrationsSleep' | 'notionGapMs' | 'egress' | 'emailSender' | 'bookmarksNow'>> = {},
): Promise<RunningApp> {
  return startApp({
    env: { PORT: '0', HOST: '127.0.0.1', MOCK_MODE: 'true', DATA_DIR: makeTmpDir('p01-data-'), ...env },
    services,
    logger: silentLogger,
    ...extra,
  });
}
