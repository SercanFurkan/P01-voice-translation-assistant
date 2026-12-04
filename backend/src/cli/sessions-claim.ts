/**
 * npm run sessions:claim -w backend -- <email>
 *
 * Assigns every session without an owner (anonymous local mode, or created before accounts) to the account with
 * this email, so it stays visible when AUTH_REQUIRED=true. Stop the server first.
 */
import { SqliteUserStore } from '../auth/user-store';
import { normalizeEmail } from '../auth/validate';
import { ConfigError, loadDotEnv, parseConfig } from '../config';
import { openDatabase } from '../db/database';
import { claimLegacySessions } from '../storage/claim';

async function main(): Promise<number> {
  const email = process.argv[2];
  if (!email) {
    console.error('Usage: npm run sessions:claim -w backend -- <email>');
    return 2;
  }
  loadDotEnv();
  const config = parseConfig(process.env);
  const db = openDatabase(config.databasePath);
  try {
    const user = new SqliteUserStore(db).findUserByEmail(normalizeEmail(email));
    if (!user) {
      console.error('No account with this email. Sign up first, then run the command again.');
      return 1;
    }
    const { claimed, skipped, dbClaimed } = await claimLegacySessions(config.dataDir, user.id, db);
    console.log(`Assigned ${claimed.length} folder(s) and ${dbClaimed ?? 0} database meeting(s) to ${user.email}; ${skipped} folder(s) already had an owner.`);
    return 0;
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
