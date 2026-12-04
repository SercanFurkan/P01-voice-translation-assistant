/**
 * npm run data:import -w backend
 *
 * Imports the DATA_DIR/sessions/* meeting folders that are not in the database yet. Safe while the server runs
 * (WAL + busy timeout). Exit code 0, or 1 if any folder failed.
 */
import { ConfigError, loadDotEnv, parseConfig } from '../config';
import { openDatabase } from '../db/database';
import { createLogger } from '../log';
import { DbSessionStore } from '../storage/db-session-store';
import { importLegacySessions, type ImportReport } from '../storage/importer';
import { FileSessionStore } from '../storage/session-store';

export function formatReport(r: ImportReport): string {
  return `Imported ${r.imported}, already imported ${r.alreadyImported}, failed ${r.failed}, owner missing ${r.ownerMissing}.`;
}

async function main(): Promise<number> {
  loadDotEnv();
  const config = parseConfig(process.env);
  const log = createLogger({ level: config.logLevel });
  const db = openDatabase(config.databasePath);
  try {
    const report = await importLegacySessions({
      dataDir: config.dataDir,
      fileStore: new FileSessionStore(config.dataDir, log),
      dbStore: new DbSessionStore(db, log),
      db,
      log,
    });
    console.log(formatReport(report));
    return report.failed > 0 ? 1 : 0;
  } finally {
    db.close();
  }
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof ConfigError ? err.message : `Failed: ${err instanceof Error ? err.message : 'unknown error'}`);
    process.exit(1);
  },
);
