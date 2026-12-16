import { execFile, execFileSync } from 'child_process';
import fs from 'fs';
import http from 'http';
import { AddressInfo } from 'net';
import os from 'os';
import path from 'path';

/**
 * `ops/server/kapelka-ops.sh` (#453): the one entry point GitHub Actions calls on the cloud server. Each test runs the
 * real script in a scratch "live copy" — a clone of a scratch main — with live-update.sh, npm and systemctl replaced
 * by stubs that log what they were asked, and a local health server whose answer the test picks.
 */

const SCRIPT = path.join(__dirname, '..', 'ops', 'server', 'kapelka-ops.sh');

jest.setTimeout(30000);

let root: string;
let app: string;
let log: string;
let healthStatus = 200;
let server: http.Server;
let healthUrl: string;

beforeAll(async () => {
  server = http.createServer((_req, res) => {
    res.writeHead(healthStatus, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: healthStatus === 200 ? 'healthy' : 'unhealthy', telegramBot: { state: 'running' } }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  healthUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/health`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  healthStatus = 200;
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'kapelka-ops-'));
  const origin = path.join(root, 'origin');
  app = path.join(root, 'live');
  log = path.join(root, 'calls.log');
  fs.writeFileSync(log, '');

  git(root, 'init', '--quiet', '--initial-branch=main', origin);
  fs.mkdirSync(path.join(origin, 'ops', 'server'), { recursive: true });
  fs.copyFileSync(SCRIPT, path.join(origin, 'ops', 'server', 'kapelka-ops.sh'));
  fs.writeFileSync(path.join(origin, '.nvmrc'), '22\n');
  fs.writeFileSync(path.join(origin, '.gitignore'), 'data/\n.env.local\n');
  commit(origin, 'first');
  fs.writeFileSync(path.join(origin, 'feature.txt'), 'v2\n');
  commit(origin, 'second');

  git(root, 'clone', '--quiet', origin, app);
  // The first commit answered healthy once: the tag a rollback goes back to
  git(app, 'tag', 'live-good', 'HEAD~1');
  fs.mkdirSync(path.join(app, 'data'));
  fs.writeFileSync(path.join(app, '.env.local'), 'PORT=3000\nOPENAI_MODEL=gpt-4.1-mini\n');
  sql(
    path.join(app, 'data', 'database.sqlite'),
    "CREATE TABLE migrations(id INTEGER PRIMARY KEY, name TEXT); INSERT INTO migrations(name) VALUES ('one'), ('two');" +
      'CREATE TABLE transactions(id INTEGER); INSERT INTO transactions VALUES (1), (2), (3);',
  );

  // npm: logs its arguments; `run migration:revert` drops the newest migration row, unless REVERT_FAILS is set
  stub(
    'npm',
    `echo "npm $*" >> "${log}"
if [ "$*" = "run --silent migration:revert" ]; then
  [ -z "\${REVERT_FAILS:-}" ] || exit 1
  sqlite3 -init /dev/null data/database.sqlite 'DELETE FROM migrations WHERE id = (SELECT max(id) FROM migrations);' </dev/null
fi`,
  );
  stub(
    'systemctl',
    `echo "systemctl $*" >> "${log}"
[ "$1" != is-active ] || echo active
if [ "$1" = is-enabled ]; then echo "\${UNIT_BOOT:-enabled}"; [ "\${UNIT_BOOT:-enabled}" = enabled ]; fi`,
  );
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' },
  }).trim();
}

function commit(cwd: string, message: string): void {
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '--quiet', '-m', message);
}

function sql(file: string, statement: string): string {
  return execFileSync('sqlite3', ['-init', '/dev/null', file, statement], { encoding: 'utf8' }).trim();
}

function stub(name: string, body: string): string {
  const file = path.join(root, `stub-${name}`);
  fs.writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  return file;
}

/** live-update.sh: applies one migration when MIGRATE is set, then exits with UPDATE_EXIT */
function liveUpdate(exitCode: number, migrate = false): string {
  return stub(
    'live-update',
    `echo "live-update" >> "${log}"
git pull --quiet --ff-only origin main
${migrate ? "sqlite3 -init /dev/null data/database.sqlite \"INSERT INTO migrations(name) VALUES ('three');\" </dev/null" : ''}
exit ${exitCode}`,
  );
}

interface Run {
  code: number;
  out: string;
}

function run(args: string[], extraEnv: Record<string, string> = {}, input?: string): Promise<Run> {
  return new Promise((resolve) => {
    const child = execFile(
      'bash',
      [path.join(app, 'ops', 'server', 'kapelka-ops.sh'), ...args],
      {
        cwd: app,
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH ?? '',
          // Not the disk of the machine that runs the tests
          KAPELKA_DISK_MAX_PERCENT: '101',
          HOME: root,
          KAPELKA_SYSTEMCTL: path.join(root, 'stub-systemctl'),
          KAPELKA_NPM: path.join(root, 'stub-npm'),
          KAPELKA_SKIP_NVM: '1',
          KAPELKA_HEALTH_URL: healthUrl,
          KAPELKA_HEALTH_ATTEMPTS: '2',
          KAPELKA_HEALTH_PAUSE: '0.1',
          ...extraEnv,
        },
      },
      (error, stdout, stderr) => {
        resolve({ code: error ? Number((error as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` });
      },
    );
    if (input !== undefined) child.stdin?.end(input);
    else child.stdin?.end();
  });
}

function migrations(): string {
  return sql(path.join(app, 'data', 'database.sqlite'), 'SELECT count(*) FROM migrations;');
}

function calls(): string {
  return fs.readFileSync(log, 'utf8');
}

describe('deploy', () => {
  it('deploys main and records what a rollback needs', async () => {
    git(app, 'reset', '--quiet', '--hard', 'HEAD~1');
    const result = await run(['deploy', 'abc1234'], { KAPELKA_LIVE_UPDATE: liveUpdate(0) });

    expect(result.code).toBe(0);
    expect(result.out).toMatch(/deployed .*healthy, migrations 2/);
    const state = path.join(root, '.local', 'state', 'kapelka');
    expect(fs.readFileSync(path.join(state, 'previous-good'), 'utf8').trim()).toBe(git(app, 'rev-parse', '--short', 'live-good'));
    expect(fs.readFileSync(path.join(state, 'migrations-before-deploy'), 'utf8').trim()).toBe('2');
    expect(fs.readdirSync(path.join(app, 'data', 'backups')).filter((f) => f.startsWith('pre-deploy-'))).toHaveLength(1);
  });

  it('rolls back to live-good and reverts the migration the failed update applied', async () => {
    const good = git(app, 'rev-parse', 'live-good');
    const result = await run(['deploy'], { KAPELKA_LIVE_UPDATE: liveUpdate(1, true) });

    expect(result.code).toBe(2);
    expect(result.out).toContain('rolled back to');
    expect(migrations()).toBe('2');
    expect(git(app, 'rev-parse', 'HEAD')).toBe(good);
    // The revert runs with the service stopped, the old build is rebuilt and restarted
    expect(calls()).toMatch(/stop kapelka\.service[\s\S]*migration:revert[\s\S]*npm ci[\s\S]*restart kapelka\.service/);
  });

  it('leaves the database alone when the failed update applied no migration', async () => {
    const result = await run(['deploy'], { KAPELKA_LIVE_UPDATE: liveUpdate(1) });

    expect(result.code).toBe(2);
    expect(calls()).not.toContain('migration:revert');
    expect(migrations()).toBe('2');
  });

  it('exits 3 when the revert fails, with the service stopped', async () => {
    const result = await run(['deploy'], { KAPELKA_LIVE_UPDATE: liveUpdate(1, true), REVERT_FAILS: '1' });

    expect(result.code).toBe(3);
    expect(result.out).toContain('the rollback failed too');
    expect(calls()).not.toContain('restart kapelka.service');
  });

  it('exits 3 when there is no live-good to roll back to', async () => {
    git(app, 'tag', '-d', 'live-good');
    const result = await run(['deploy'], { KAPELKA_LIVE_UPDATE: liveUpdate(1) });

    expect(result.code).toBe(3);
  });

  it('returns to main after a rollback before it updates', async () => {
    git(app, 'switch', '--quiet', '--detach', 'live-good');
    const result = await run(['deploy'], { KAPELKA_LIVE_UPDATE: liveUpdate(0) });

    expect(result.code).toBe(0);
    expect(git(app, 'symbolic-ref', '--short', 'HEAD')).toBe('main');
  });
});

describe('configure', () => {
  it('keeps only the known keys, readable by the owner only, and never prints a value', async () => {
    const result = await run(
      ['configure'],
      {},
      'RESTIC_PASSWORD=s3cr3t value\nHC_PING_URL=\nEVIL=1\nAWS_ACCESS_KEY_ID=key-id\n',
    );

    expect(result.code).toBe(0);
    const file = path.join(root, '.config', 'kapelka', 'ops.env');
    expect(fs.readFileSync(file, 'utf8')).toBe('RESTIC_PASSWORD=s3cr3t value\nAWS_ACCESS_KEY_ID=key-id\n');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(result.out).not.toContain('s3cr3t');
    expect(result.out).not.toContain('key-id');
    expect(result.out).toContain('2 key(s)');
  });

  it('writes the app’s own secrets into .env.local, not ops.env, and names only their keys (#704, #705)', async () => {
    const env = path.join(app, '.env.local');
    fs.appendFileSync(env, 'LOGS_SOURCE_TOKEN=old-token\n');
    const result = await run(
      ['configure'],
      {},
      'ERROR_TRACKING_DSN=https://dsn-secret@errors.example/1\nLOGS_SOURCE_TOKEN=new-token\nLOGS_INGEST_HOST=\n',
    );

    expect(result.code).toBe(0);
    const written = fs.readFileSync(env, 'utf8');
    expect(written).toContain('ERROR_TRACKING_DSN=https://dsn-secret@errors.example/1\n');
    expect(written).toContain('LOGS_SOURCE_TOKEN=new-token\n');
    expect(written).not.toContain('old-token');
    expect(written).not.toContain('LOGS_INGEST_HOST');
    expect(fs.readFileSync(path.join(root, '.config', 'kapelka', 'ops.env'), 'utf8')).toBe('');
    expect(result.out).toContain('app settings written: ERROR_TRACKING_DSN LOGS_SOURCE_TOKEN');
    expect(result.out).not.toContain('dsn-secret');
    expect(result.out).not.toContain('new-token');

    // Who may use the app (#778): a list of ids, written as given; an empty secret leaves the old one
    const allowed = await run(['configure'], {}, 'ALLOWED_TELEGRAM_IDS=597843119,222333444\n');
    expect(fs.readFileSync(env, 'utf8')).toContain('ALLOWED_TELEGRAM_IDS=597843119,222333444\n');
    expect(allowed.out).not.toContain('222333444');
    await run(['configure'], {}, 'ALLOWED_TELEGRAM_IDS=\n');
    expect(fs.readFileSync(env, 'utf8')).toContain('ALLOWED_TELEGRAM_IDS=597843119,222333444\n');

    // The same values again change nothing
    const again = await run(['configure'], {}, 'ERROR_TRACKING_DSN=https://dsn-secret@errors.example/1\n');
    expect(again.out).toContain('app settings unchanged');
  });
});

describe('start at boot (#912)', () => {
  it('restart enables the service before it restarts it', async () => {
    const result = await run(['restart']);

    expect(result.code).toBe(0);
    expect(calls()).toMatch(/enable kapelka\.service[\s\S]*restart kapelka\.service/);
  });

  it('a deploy restarts with the service enabled', async () => {
    const update = stub('live-update', `echo "restart: $LIVE_RESTART_CMD" >> "${log}"; git pull --quiet --ff-only origin main`);
    const result = await run(['deploy'], { KAPELKA_LIVE_UPDATE: update });

    expect(result.code).toBe(0);
    expect(calls()).toMatch(/restart: .*enable kapelka\.service; .*restart kapelka\.service/);
  });
});

describe('env-set', () => {
  it('changes an allowed setting', async () => {
    const result = await run(['env-set', 'OPENAI_MODEL', 'gpt-6-luna']);

    expect(result.code).toBe(0);
    expect(fs.readFileSync(path.join(app, '.env.local'), 'utf8')).toContain('OPENAI_MODEL=gpt-6-luna\n');
  });

  it('refuses a secret key and a value with shell characters', async () => {
    expect((await run(['env-set', 'TG_BOT_API_KEY', 'x'])).code).toBe(1);
    expect((await run(['env-set', 'LOG_LEVEL', 'debug;rm'])).code).toBe(1);
    expect(fs.readFileSync(path.join(app, '.env.local'), 'utf8')).not.toContain('TG_BOT_API_KEY');
  });
});

describe('check', () => {
  /** The nightly copy on the server's own disk ran `hours` ago (#823) */
  function localBackup(hours: number): void {
    const state = path.join(root, '.local', 'state', 'kapelka');
    fs.mkdirSync(state, { recursive: true });
    fs.writeFileSync(path.join(state, 'last-local-backup'), `${Math.floor(Date.now() / 1000) - hours * 3600}\n`);
  }

  it('reports a server with no local copy of the database yet (#823)', async () => {
    const result = await run(['check']);

    expect(result.code).toBe(1);
    expect(result.out).toContain('local_backup_age_hours=never');
    expect(result.out).toContain('копия базы на сервере: последняя never');
  });

  it('reports a local copy older than a day and a bit (#823)', async () => {
    localBackup(30);
    const result = await run(['check']);

    expect(result.code).toBe(1);
    expect(result.out).toContain('local_backup_age_hours=30');
  });

  it('reports a service that is not started at boot (#912)', async () => {
    localBackup(1);
    const result = await run(['check'], { UNIT_BOOT: 'disabled' });

    expect(result.code).toBe(1);
    expect(result.out).toContain('boot=disabled');
    expect(result.out).toContain('служба не в автозапуске (disabled)');
  });

  it('reports a server that is running out of memory', async () => {
    localBackup(1);
    const meminfo = path.join(root, 'meminfo');
    fs.writeFileSync(meminfo, 'MemTotal: 4009984 kB\nMemAvailable: 204800 kB\n');
    const result = await run(['check'], { KAPELKA_MEMINFO: meminfo });

    expect(result.code).toBe(1);
    expect(result.out).toContain('свободной памяти осталось 200 МБ');
  });

  it('is quiet about memory when there is enough of it', async () => {
    localBackup(1);
    const meminfo = path.join(root, 'meminfo');
    fs.writeFileSync(meminfo, 'MemAvailable: 2097152 kB\n');
    const result = await run(['check'], { KAPELKA_MEMINFO: meminfo });

    expect(result.out).toContain('memory_available_mb=2048');
    expect(result.out).not.toContain('свободной памяти');
  });

  it('lists the problems and fails when the health route does not answer 200', async () => {
    healthStatus = 503;
    const result = await run(['check']);

    expect(result.code).toBe(1);
    expect(result.out).toContain('health=503');
    expect(result.out).toContain('/api/health ответил 503');
    expect(result.out).not.toContain('бэкап вне сервера');
  });

  it('does not count an offsite backup that is not set up yet as a problem', async () => {
    localBackup(2);
    const result = await run(['check']);

    expect(result.out).toContain('offsite_backup_age_hours=off');
    expect(result.out).toContain('problems: none');
    expect(result.code).toBe(0);
  });

  it('reports an offsite backup that is set up but never ran', async () => {
    const config = path.join(root, '.config', 'kapelka');
    fs.mkdirSync(config, { recursive: true });
    fs.writeFileSync(path.join(config, 'ops.env'), 'RESTIC_REPOSITORY=s3:example/bucket\n');
    const result = await run(['check']);

    expect(result.code).toBe(1);
    expect(result.out).toContain('offsite_backup_age_hours=never');
    expect(result.out).toContain('бэкап вне сервера: последний never');
  });

  it('passes on a healthy server with a fresh offsite backup', async () => {
    localBackup(1);
    const state = path.join(root, '.local', 'state', 'kapelka');
    fs.mkdirSync(state, { recursive: true });
    fs.writeFileSync(path.join(state, 'last-offsite-backup'), `${Math.floor(Date.now() / 1000) - 3600}\n`);
    const result = await run(['check']);

    expect(result.out).toContain('offsite_backup_age_hours=1');
    expect(result.out).toContain('boot=enabled');
    expect(result.out).toContain('problems: none');
    expect(result.code).toBe(0);
  });
});

it('skips the restore test while the offsite backup is not set up', async () => {
  const result = await run(['restore-test']);

  expect(result.code).toBe(0);
  expect(result.out).toContain('offsite backup is off');
});

it('refuses an unknown action', async () => {
  const result = await run(['rm -rf /']);

  expect(result.code).toBe(1);
  expect(result.out).toContain('unknown action');
});
