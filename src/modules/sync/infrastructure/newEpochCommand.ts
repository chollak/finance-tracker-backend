import 'reflect-metadata';
import path from 'path';
import { OPEN_READWRITE } from 'sqlite3';
import { DataSource } from 'typeorm';
import { DATABASE_BUSY_TIMEOUT_MS, DATABASE_FILE } from '../../../shared/infrastructure/database/database.config';
import { readSyncCounter, startNewEpoch } from './syncCounter';

/**
 * `npm run sync:new-epoch` (#480): a new random `epoch` in `sync_counter`, so every iOS app throws its copy away and
 * loads it again. A step of restoring the database from a backup and of the rollback (live-instance.md) and of moving
 * it (#453): a backup keeps the epoch the database had when it was copied, and without a new one a phone would notice
 * only once its cursor is past the counter. Changes nothing else. `--db=<file>` names another file than
 * `data/database.sqlite`; a missing file is an error — it is never created.
 */
async function main(): Promise<void> {
  const argument = process.argv.slice(2).find(arg => arg.startsWith('--db='));
  const file = argument ? path.resolve(argument.slice('--db='.length)) : DATABASE_FILE;
  const dataSource = new DataSource({ type: 'sqlite', database: file, flags: OPEN_READWRITE, busyTimeout: DATABASE_BUSY_TIMEOUT_MS });
  await dataSource.initialize();
  try {
    const before = await readSyncCounter(dataSource);
    await startNewEpoch(dataSource);
    const shown = path.relative(process.cwd(), file);
    console.log(`New sync epoch in ${shown.startsWith('..') ? file : shown}: every iOS app loads its copy again (counter at ${before.seq}).`);
  } finally {
    await dataSource.destroy();
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
