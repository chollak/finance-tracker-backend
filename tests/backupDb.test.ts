import { execFileSync, spawn, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import sqlite3 from 'sqlite3';

/**
 * `scripts/backup-db.sh` (FT-157): the nightly copy of the live database into the folder Google Drive syncs. Each test
 * runs the real script, copied into a scratch "live copy" with its own data/ and .env.local, against the sqlite3 CLI.
 */

const SCRIPT = path.join(__dirname, '..', 'scripts', 'backup-db.sh');
const NAME = /^kapelka-\d{8}-\d{6}\.sqlite$/;

// Each test runs the script and sqlite3 as processes, and some wait on purpose: a second run in the same second waits
// for the next one. Hence the suite's own timeout, not Jest's 5 s (#582)
jest.setTimeout(30000);

let root: string;
let app: string;
let out: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-db-'));
  app = path.join(root, 'live');
  out = path.join(root, 'KapelkaBackup');
  fs.mkdirSync(path.join(app, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(app, 'data'));
  fs.mkdirSync(out);
  fs.copyFileSync(SCRIPT, path.join(app, 'scripts', 'backup-db.sh'));
  sql(databaseFile(), "CREATE TABLE records(note TEXT); INSERT INTO records VALUES ('кофе'), ('такси'), ('обед');");
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function databaseFile(): string {
  return path.join(app, 'data', 'database.sqlite');
}

function sql(file: string, statement: string): string {
  return execFileSync('sqlite3', ['-init', '/dev/null', file, statement], { encoding: 'utf8' }).trim();
}

/** A copy from an earlier run, with `count` rows in transactions — what the script compares the new copy with */
function earlierCopy(day: number, count: number): void {
  const file = path.join(out, `kapelka-${stamp(day)}.sqlite`);
  sql(file, `CREATE TABLE transactions(note TEXT); ${"INSERT INTO transactions VALUES ('x');".repeat(count)}`);
}

const hasFlock = spawnSync('sh', ['-c', 'command -v flock']).status === 0;

function envLocal(lines: string[]): void {
  fs.writeFileSync(path.join(app, '.env.local'), `${lines.join('\n')}\n`);
}

/** Runs the script with a clean environment: only PATH and HOME, plus what the test passes. A JSON file cut short is
 * read again after 0.1 s, not after 1 s (#582) */
function backup(env: Record<string, string> = {}) {
  const result = spawnSync('bash', [path.join(app, 'scripts', 'backup-db.sh')], {
    cwd: root,
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', HOME: root, BACKUP_ALLOW_SAME_DISK: '1', BACKUP_JSON_PAUSE: '0.1', ...env },
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

function backups(): string[] {
  return fs.readdirSync(out).filter((name) => NAME.test(name)).sort();
}

function stamp(day: number): string {
  const date = new Date(Date.UTC(2026, 0, day, 4, 0, 0));
  return date.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
}

describe('a backup', () => {
  it('is a checked copy of the database with the date in its name, and the JSON files of the same run', () => {
    fs.writeFileSync(path.join(app, 'data', 'patterns.json'), '{"merchants":{"evos":"cafe"}}');
    fs.writeFileSync(path.join(app, 'data', 'learning-data.json'), '[]');

    const { code, stdout } = backup({ BACKUP_DIR: out });

    expect(code).toBe(0);
    const [copy] = backups();
    expect(copy).toMatch(NAME);
    const base = copy.replace(/\.sqlite$/, '');
    expect(fs.readdirSync(out).sort()).toEqual(
      [`${base}.learning-data.json`, `${base}.patterns.json`, `${base}.sqlite`].sort()
    );
    expect(sql(path.join(out, copy), 'SELECT count(*) FROM records;')).toBe('3');
    expect(sql(path.join(out, copy), 'PRAGMA integrity_check;')).toBe('ok');
    expect(fs.readFileSync(path.join(out, `${base}.patterns.json`), 'utf8')).toBe('{"merchants":{"evos":"cafe"}}');
    expect(stdout).toContain('integrity ok');
  });

  it('ignores ~/.sqliterc: headers and box mode there must not fail the checks', () => {
    // sqlite3 finds its home through the password database, not HOME; since 3.44 it reads
    // $XDG_CONFIG_HOME/sqlite3/sqliterc first — that is how the test plants one
    fs.mkdirSync(path.join(root, '.config', 'sqlite3'), { recursive: true });
    fs.writeFileSync(path.join(root, '.config', 'sqlite3', 'sqliterc'), '.headers on\n.mode box\n');
    fs.writeFileSync(path.join(app, 'data', 'patterns.json'), '{"merchants":{}}');
    earlierCopy(1, 3);
    sql(databaseFile(), "CREATE TABLE transactions(note TEXT); INSERT INTO transactions VALUES ('a'), ('b'), ('c');");

    const { code, stdout, stderr } = backup({ BACKUP_DIR: out, XDG_CONFIG_HOME: path.join(root, '.config') });

    expect([code, stderr]).toEqual([0, '']);
    expect(stdout).not.toContain('WARNING');
    expect(fs.existsSync(path.join(out, backups()[1].replace(/\.sqlite$/, '.patterns.json')))).toBe(true);
  });

  it('warns, without failing, when the new copy has far fewer records than the one before', () => {
    earlierCopy(1, 40);
    sql(databaseFile(), "CREATE TABLE transactions(note TEXT); INSERT INTO transactions VALUES ('a');");

    const { code, stdout } = backup({ BACKUP_DIR: out });

    expect(code).toBe(0);
    expect(backups()).toHaveLength(2);
    expect(stdout).toContain(`WARNING: this copy has 1 records, the previous one (kapelka-${stamp(1)}.sqlite) has 40`);
  });

  it('does not warn when the number of records is about the same', () => {
    earlierCopy(1, 4);
    sql(databaseFile(), "CREATE TABLE transactions(note TEXT); INSERT INTO transactions VALUES ('a'), ('b'), ('c');");

    const { code, stdout } = backup({ BACKUP_DIR: out });

    expect(code).toBe(0);
    expect(stdout).not.toContain('WARNING');
  });

  (hasFlock ? it : it.skip)('refuses to run while another backup holds the lock, writing nothing', async () => {
    const lock = path.join(app, 'data', 'backups', '.backup-db.lock');
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    const holder = spawn('flock', [lock, 'sleep', '30'], { detached: true, stdio: 'ignore' });
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && spawnSync('flock', ['-n', lock, 'true']).status === 0) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    const { code, stderr } = backup({ BACKUP_DIR: out });

    process.kill(-(holder.pid as number), 'SIGKILL');
    expect(code).toBe(1);
    expect(stderr).toContain('another backup is running');
    expect(fs.readdirSync(out)).toEqual([]);
  });

  it('is taken while the app holds a write open: committed records are in it, the unfinished one is not', async () => {
    const db = new sqlite3.Database(databaseFile());
    const run = (statement: string) =>
      new Promise<void>((resolve, reject) => db.run(statement, (error) => (error ? reject(error) : resolve())));
    await run('BEGIN IMMEDIATE');
    await run("INSERT INTO records VALUES ('ещё не записано')");

    const { code } = backup({ BACKUP_DIR: out });

    await run('ROLLBACK');
    await new Promise<void>((resolve) => db.close(() => resolve()));
    expect(code).toBe(0);
    expect(sql(path.join(out, backups()[0]), 'SELECT count(*) FROM records;')).toBe('3');
  });

  it('is taken after a power cut left a hot journal: the unfinished write is rolled back, as the app would on start', async () => {
    const journal = `${databaseFile()}-journal`;
    const sizeBefore = fs.statSync(databaseFile()).size;
    // A writer with a tiny cache spills its pages into the file, then dies mid-transaction like a PC losing power.
    // Its own process group, so the kill takes the `sleep` that holds the transaction open with it
    const writer = spawn('sqlite3', [
      databaseFile(),
      'PRAGMA cache_size=5;',
      'PRAGMA cache_spill=5;',
      'BEGIN;',
      "WITH RECURSIVE n(k) AS (SELECT 1 UNION ALL SELECT k + 1 FROM n WHERE k < 3000) INSERT INTO records SELECT hex(randomblob(500)) FROM n;",
      '.shell sleep 30',
    ], { detached: true, stdio: 'ignore' });
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline && !(fs.existsSync(journal) && fs.statSync(databaseFile()).size > sizeBefore * 10)) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const exited = new Promise((resolve) => writer.on('exit', resolve));
    process.kill(-(writer.pid as number), 'SIGKILL');
    await exited;
    expect(fs.statSync(databaseFile()).size).toBeGreaterThan(sizeBefore * 10);
    expect(fs.statSync(journal).size).toBeGreaterThan(0);

    const { code, stderr } = backup({ BACKUP_DIR: out });

    expect(stderr).toBe('');
    expect(code).toBe(0);
    expect(sql(path.join(out, backups()[0]), 'SELECT count(*) FROM records;')).toBe('3');
    expect(sql(path.join(out, backups()[0]), 'PRAGMA integrity_check;')).toBe('ok');
  });

  it('run twice within a second — by hand, then through systemd — gives two copies, not an error', () => {
    const first = backup({ BACKUP_DIR: out });
    const second = backup({ BACKUP_DIR: out });

    expect([first.code, second.code, second.stderr]).toEqual([0, 0, '']);
    expect(backups()).toHaveLength(2);
  });

  it('names the copy by the clock in TZ from .env.local', () => {
    envLocal(['TZ=Pacific/Kiritimati', `BACKUP_DIR=${out}`]);
    const local = () => {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Pacific/Kiritimati', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
      }).formatToParts(new Date());
      const get = (type: string) => parts.find((part) => part.type === type)?.value;
      return `kapelka-${get('year')}${get('month')}${get('day')}-${get('hour')}`;
    };
    const before = local();

    const { code } = backup();

    expect(code).toBe(0);
    expect([before, local()]).toContain(backups()[0].slice(0, before.length));
  });

  it('leaves out the JSON files the app has not written yet', () => {
    const { code, stdout } = backup({ BACKUP_DIR: out });

    expect(code).toBe(0);
    expect(fs.readdirSync(out)).toEqual(backups());
    expect(stdout).toContain('skipped: data/patterns.json data/learning-data.json');
  });

  it('keeps the database and fails when a JSON file never reads as whole JSON', () => {
    fs.writeFileSync(path.join(app, 'data', 'patterns.json'), '{"merchants":');
    fs.writeFileSync(path.join(app, 'data', 'learning-data.json'), '[]');

    const { code, stderr } = backup({ BACKUP_DIR: out });

    expect(code).toBe(1);
    expect(stderr).toContain('the database is backed up, but data/patterns.json never read as whole JSON');
    const base = backups()[0].replace(/\.sqlite$/, '');
    expect(fs.readdirSync(out).sort()).toEqual([`${base}.learning-data.json`, `${base}.sqlite`]);
  });

  it("archives each user's own learning in data/learning/ beside the copy (#758, #823)", () => {
    for (const user of ['111', 'abc']) {
      fs.mkdirSync(path.join(app, 'data', 'learning', user), { recursive: true });
      fs.writeFileSync(path.join(app, 'data', 'learning', user, 'patterns.json'), `{"user":"${user}"}`);
      fs.writeFileSync(path.join(app, 'data', 'learning', user, 'learning-data.json'), '[]');
    }

    const { code, stdout } = backup({ BACKUP_DIR: out });

    expect(code).toBe(0);
    const base = backups()[0].replace(/\.sqlite$/, '');
    const archive = path.join(out, `${base}.learning.tar.gz`);
    expect(fs.existsSync(archive)).toBe(true);
    const listed = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' }).split('\n').filter((l) => l.endsWith('.json')).sort();
    expect(listed).toEqual([
      'learning/111/learning-data.json', 'learning/111/patterns.json', 'learning/abc/learning-data.json', 'learning/abc/patterns.json',
    ]);
    const unpacked = path.join(root, 'unpacked');
    fs.mkdirSync(unpacked);
    execFileSync('tar', ['-xzf', archive, '-C', unpacked]);
    expect(fs.readFileSync(path.join(unpacked, 'learning', 'abc', 'patterns.json'), 'utf8')).toBe('{"user":"abc"}');
    expect(stdout).toContain('learning: 2 user folder(s) archived');
  });

  it('leaves a learning file that never reads as whole JSON out of the archive and fails, keeping the rest', () => {
    fs.mkdirSync(path.join(app, 'data', 'learning', '111'), { recursive: true });
    fs.writeFileSync(path.join(app, 'data', 'learning', '111', 'patterns.json'), '{"merchants":');
    fs.writeFileSync(path.join(app, 'data', 'learning', '111', 'learning-data.json'), '[]');

    const { code, stderr } = backup({ BACKUP_DIR: out });

    expect(code).toBe(1);
    expect(stderr).toContain('data/learning/111/patterns.json never read as whole JSON');
    const base = backups()[0].replace(/\.sqlite$/, '');
    const listed = execFileSync('tar', ['-tzf', path.join(out, `${base}.learning.tar.gz`)], { encoding: 'utf8' });
    expect(listed).toContain('learning/111/learning-data.json');
    expect(listed).not.toContain('patterns.json');
  });

  it('writes nothing when the copy fails PRAGMA integrity_check', () => {
    sql(databaseFile(), 'CREATE INDEX records_note ON records(note);');
    const pageSize = Number(sql(databaseFile(), 'PRAGMA page_size;'));
    const indexRoot = Number(sql(databaseFile(), "SELECT rootpage FROM sqlite_master WHERE name = 'records_note';"));
    const file = fs.openSync(databaseFile(), 'r+');
    fs.writeSync(file, Buffer.alloc(12, 0xff), 0, 12, (indexRoot - 1) * pageSize);
    fs.closeSync(file);

    const { code, stderr } = backup({ BACKUP_DIR: out });

    expect(code).toBe(1);
    expect(stderr).toContain('fails PRAGMA integrity_check');
    expect(fs.readdirSync(out)).toEqual([]);
  });
});

describe('keeping 30', () => {
  it('never deletes the copy of this very run, even when the clock is far behind the copies there', () => {
    for (let day = 1; day <= 35; day += 1) {
      const future = `2099${stamp(day).slice(4)}`;
      for (const suffix of ['.sqlite', '.patterns.json']) {
        fs.writeFileSync(path.join(out, `kapelka-${future}${suffix}`), 'from a clock that ran ahead');
      }
    }

    const { code, stdout, stderr } = backup({ BACKUP_DIR: out });

    expect([code, stderr]).toEqual([0, '']);
    const kept = backups();
    expect(kept).toHaveLength(31);
    expect(kept[0]).toMatch(/^kapelka-20\d\d/);
    expect(kept[0].startsWith('kapelka-2099')).toBe(false);
    expect(sql(path.join(out, kept[0]), 'SELECT count(*) FROM records;')).toBe('3');
    expect(stdout).toContain('WARNING: the clock is behind the newest copy');
  });

  it('deletes the copies older than the newest 30 and nothing that is not its own', () => {
    for (let day = 1; day <= 35; day += 1) {
      for (const suffix of ['.sqlite', '.patterns.json', '.learning-data.json', '.learning.tar.gz']) {
        fs.writeFileSync(path.join(out, `kapelka-${stamp(day)}${suffix}`), 'old');
      }
    }
    const foreign = ['notes.txt', 'kapelka-manual.sqlite', `kapelka-${stamp(1)}.sqlite.bak`, 'desktop.ini'];
    foreign.forEach((name) => fs.writeFileSync(path.join(out, name), 'not ours'));
    const stalePartial = path.join(out, `.kapelka-${stamp(2)}.sqlite.partial`);
    const freshPartial = path.join(out, `.kapelka-${stamp(3)}.sqlite.partial`);
    fs.writeFileSync(stalePartial, 'killed run');
    fs.writeFileSync(freshPartial, 'a run going on now');
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    fs.utimesSync(stalePartial, twoHoursAgo, twoHoursAgo);

    const { code, stdout } = backup({ BACKUP_DIR: out });

    expect(code).toBe(0);
    const kept = backups();
    expect(kept).toHaveLength(30);
    expect(kept[0]).toBe(`kapelka-${stamp(7)}.sqlite`);
    expect(sql(path.join(out, kept[29]), 'SELECT count(*) FROM records;')).toBe('3');
    for (let day = 1; day <= 6; day += 1) {
      expect(fs.readdirSync(out).filter((name) => name.startsWith(`kapelka-${stamp(day)}.`) && !name.endsWith('.bak'))).toEqual([]);
    }
    expect(fs.existsSync(path.join(out, `kapelka-${stamp(7)}.patterns.json`))).toBe(true);
    foreign.forEach((name) => expect(fs.existsSync(path.join(out, name))).toBe(true));
    expect(fs.existsSync(stalePartial)).toBe(false);
    expect(fs.existsSync(freshPartial)).toBe(true);
    expect(stdout).toContain('copies kept: 30, old files removed: 24');
  });
});

describe('the backup folder', () => {
  it('comes from .env.local when the environment has none', () => {
    envLocal([`BACKUP_DIR="${out}"`]);

    expect(backup().code).toBe(0);
    expect(backups()).toHaveLength(1);
  });

  it.each([
    ['not set anywhere', [] as string[]],
    ['empty in .env.local', ['BACKUP_DIR=']],
  ])('is an error, not a quiet skip, when it is %s', (_case, lines) => {
    envLocal(lines);

    const { code, stderr } = backup();

    expect(code).toBe(1);
    expect(stderr).toContain('BACKUP_DIR is not set');
    expect(fs.readdirSync(out)).toEqual([]);
  });

  it('is an error when it does not exist, and the script does not create it', () => {
    const missing = path.join(root, 'mnt', 'c', 'KapelkaBackup');

    const { code, stderr } = backup({ BACKUP_DIR: missing });

    expect(code).toBe(1);
    expect(stderr).toContain('does not exist or is not a folder');
    expect(fs.existsSync(path.join(root, 'mnt'))).toBe(false);
  });

  it('is an error when it is a relative path', () => {
    const { code, stderr } = backup({ BACKUP_DIR: 'KapelkaBackup' });

    expect(code).toBe(1);
    expect(stderr).toContain('not an absolute path');
  });

  it('is refused on the same disk as the database, where a copy dies with it', () => {
    const { code, stderr } = backup({ BACKUP_DIR: out, BACKUP_ALLOW_SAME_DISK: '' });

    expect(code).toBe(1);
    expect(stderr).toContain('on the same disk');
    expect(fs.readdirSync(out)).toEqual([]);
  });
});

it('fails without a database and does not create one', () => {
  fs.rmSync(databaseFile());

  const { code, stderr } = backup({ BACKUP_DIR: out });

  expect(code).toBe(1);
  expect(stderr).toContain('no database at');
  expect(fs.existsSync(databaseFile())).toBe(false);
});
