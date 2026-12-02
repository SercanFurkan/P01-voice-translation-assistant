import type { Router } from '../router';
import { registerConfigRoute } from './config';
import { registerHealthRoute } from './health';
import { registerSessionRoutes } from './sessions';
import { registerNotesRoutes } from './notes';
import { registerSpeakerRoutes } from './speakers';

export function registerRoutes(router: Router): void {
  registerHealthRoute(router);
  registerConfigRoute(router);
  registerSessionRoutes(router);
  registerNotesRoutes(router);
  registerSpeakerRoutes(router);
}
