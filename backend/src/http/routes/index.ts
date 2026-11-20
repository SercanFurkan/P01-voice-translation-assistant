import type { Router } from '../router';
import { registerConfigRoute } from './config';
import { registerHealthRoute } from './health';
import { registerSessionRoutes } from './sessions';
import { registerSummaryRoutes } from './summary';

export function registerRoutes(router: Router): void {
  registerHealthRoute(router);
  registerConfigRoute(router);
  registerSessionRoutes(router);
  registerSummaryRoutes(router);
}
