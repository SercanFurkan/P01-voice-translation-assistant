/**
 * npm run db:backup -w backend
 *
 * Snapshot of DATABASE_PATH into BACKUP_DIR (ARCHITECTURE 21.14). Safe while the server runs (separate process,
 * WAL). Prints one line: `backup ok <file> <bytes> schema=<n> <ms>ms`, or `backup failed <reason>` with exit 1.
 */
import { ConfigError, loadDotEnv, parseConfig } from '../config';
import { BackupError, takeBackup } from '../db/backup';

function main(): number {
  process.umask(0o077); // new folders and files are private from the first byte
  try {
    loadDotEnv();
    const config = parseConfig(process.env);
    const r = takeBackup({ databasePath: config.databasePath, backupDir: config.backupDir, keep: config.backupKeep });
    console.log(`backup ok ${r.file} ${r.bytes} schema=${r.schema ?? 'unknown'} ${r.ms}ms`);
    return 0;
  } catch (err) {
    // Only our own short reasons are printed; config errors name the variable, never its value.
    const reason = err instanceof BackupError ? err.message : err instanceof ConfigError ? err.message : 'unexpected error';
    console.error(`backup failed ${reason}`);
    return 1;
  }
}

process.exit(main());
