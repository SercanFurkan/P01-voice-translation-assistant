import type { Router } from '../router';
import { registerConfigRoute } from './config';
import { registerHealthRoute } from './health';
import { registerMeetingRoutes } from './meetings';
import { registerSessionRoutes } from './sessions';
import { registerNotesRoutes } from './notes';
import { registerExportRoute } from './export';
import { registerAuthRoutes } from './auth';
import { registerExtensionRoutes } from './extension';
import { registerConsentRoute } from './consent';
import { registerSpeakerRoutes } from './speakers';
import { registerIntegrationRoutes } from './integrations';
import { registerExportJobRoutes } from './export-jobs';
import { registerDestinationRoutes } from './destinations';
import { registerShareRoutes } from './share';
import { registerEmailRoutes } from './email';

export function registerRoutes(router: Router): void {
  registerHealthRoute(router);
  registerConfigRoute(router);
  // Before the session routes: `/api/sessions/search` must not reach `/api/sessions/:id`.
  registerMeetingRoutes(router);
  registerSessionRoutes(router);
  registerNotesRoutes(router);
  registerExportRoute(router);
  registerAuthRoutes(router);
  registerExtensionRoutes(router);
  registerConsentRoute(router);
  registerSpeakerRoutes(router);
  registerIntegrationRoutes(router);
  registerExportJobRoutes(router);
  registerDestinationRoutes(router);
  registerShareRoutes(router);
  registerEmailRoutes(router);
}
