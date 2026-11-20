import type { Router } from '../router';
import { registerConfigRoute } from './config';
import { registerHealthRoute } from './health';

export function registerRoutes(router: Router): void {
  registerHealthRoute(router);
  registerConfigRoute(router);
}
