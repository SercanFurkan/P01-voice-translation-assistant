import type { Router } from '../router';
import { registerConfigRoute } from './config';
import { registerHealthRoute } from './health';
import { registerMeetingRoutes } from './meetings';
import { registerAccountRoutes } from './account';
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
import { registerBookmarkRoutes } from './bookmarks';
import { registerEmailRoutes } from './email';
import { registerGlossaryRoutes } from './glossaries';

export function registerRoutes(router: Router): void {
  registerHealthRoute(router);
  registerConfigRoute(router);
  // Before the session routes: `/api/sessions/search` must not reach `/api/sessions/:id`.
  registerMeetingRoutes(router);
  registerAccountRoutes(router);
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
  registerGlossaryRoutes(router);
  registerBookmarkRoutes(router);
}
