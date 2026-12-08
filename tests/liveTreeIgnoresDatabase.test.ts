import { execFileSync } from 'child_process';
import path from 'path';

/**
 * #861: live-update refuses to deploy over a working tree with changes (`git status --porcelain`). The database lives in
 * the live copy's `data/`; in WAL mode (#827) SQLite keeps `-wal` and `-shm` beside it while it is open, and every
 * deploy after #849 was rolled back on them. Everything SQLite writes there must be ignored by git.
 */
it.each([
  'data/database.sqlite',
  'data/database.sqlite-journal',
  'data/database.sqlite-wal',
  'data/database.sqlite-shm',
  'data/database.sqlite.before-migration',
])('git ignores %s', file => {
  const root = path.join(__dirname, '..');
  expect(() => execFileSync('git', ['check-ignore', '-q', '--no-index', file], { cwd: root })).not.toThrow();
});

// #864 committed the stand's -wal and -shm by mistake: on the server a pull would put them beside the live database
it('no file SQLite writes beside the database is in git', () => {
  const root = path.join(__dirname, '..');
  const tracked = execFileSync('git', ['ls-files', 'data'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
  expect(tracked.filter(file => /\.sqlite/.test(file))).toEqual([]);
});
