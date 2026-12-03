import type { Database } from '../db/database';
import type { IntegrationService } from '../integrations/service';
import type { Logger } from '../log';
import { DestinationStore } from './destinations';
import { EgressClient, type EgressOptions } from './egress';

export interface ShareServiceOptions {
  db: Database;
  integrations: IntegrationService;
  log: Logger;
  now: () => number;
  egress?: EgressOptions;
}

/** Everything about sharing (ARCHITECTURE §19). Needs the integrations key; unusable while `enabled` is false. */
export class ShareService {
  readonly egressOptions: EgressOptions;
  readonly egress: EgressClient;
  /** Null while integrations (the encryption key) are disabled. */
  readonly destinations: DestinationStore | null;

  constructor(private readonly options: ShareServiceOptions) {
    this.egressOptions = options.egress ?? {};
    this.egress = new EgressClient(this.egressOptions);
    const key = options.integrations.encryptionKey;
    this.destinations = key ? new DestinationStore(options.db, key, options.now) : null;
  }

  get enabled(): boolean {
    return this.destinations !== null;
  }
}
