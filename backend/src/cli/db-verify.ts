/**
 * npm run db:verify -w backend -- <file>
 *
 * Integrity, foreign keys, FTS, schema version and row counts of a database or backup file (ARCHITECTURE 21.14).
 * Exit 0 when the file is sound, 1 otherwise, 2 on bad usage.
 */
import { verifyDatabase } from '../db/backup';

function main(): number {
  const file = process.argv[2];
  if (!file) {
    console.error('Usage: npm run db:verify -w backend -- <file>');
    return 2;
  }
  const r = verifyDatabase(file);
  const counts = Object.entries(r.counts).map(([k, v]) => `${k}=${v}`).join(' ');
  if (r.ok) {
    console.log(`verify ok schema=${r.schema ?? 'unknown'} ${counts}`);
    return 0;
  }
  console.error(`verify failed ${r.problems.join('; ')}`);
  return 1;
}

process.exit(main());
