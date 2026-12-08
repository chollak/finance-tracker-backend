import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';

/**
 * #829: `npm run check:bundle` fails when the Mini App grows over its budget (webapp/bundle-budget.json), names what
 * grew, and passes the real budget file's shape. Runs the script on a small fake build.
 */

const SCRIPT = path.join(__dirname, '..', 'scripts', 'check-bundle.js');

/** Base64 of random bytes: brotli keeps about three quarters of it. */
const noise = (bytes: number) => crypto.randomBytes(bytes).toString('base64').slice(0, bytes);

function fakeBuild(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), '829-build-'));
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

const INDEX =
  '<!doctype html><script type="module" crossorigin src="/assets/index-AAAAAAAA.js"></script>' +
  '<link rel="modulepreload" crossorigin href="/assets/react-vendor-BBBBBBBB.js">' +
  '<link rel="stylesheet" crossorigin href="/assets/index-CCCCCCCC.css">';

function run(build: string, budget: Record<string, number>) {
  const budgetFile = path.join(build, 'budget.json');
  fs.writeFileSync(budgetFile, JSON.stringify(budget));
  return spawnSync(process.execPath, [SCRIPT], {
    encoding: 'utf8',
    env: { ...process.env, CHECK_BUNDLE_DIR: build, CHECK_BUNDLE_BUDGET: budgetFile },
  });
}

describe('check:bundle (#829)', () => {
  let build: string;

  beforeEach(() => {
    build = fakeBuild({
      'index.html': INDEX,
      'assets/index-AAAAAAAA.js': noise(2000),
      'assets/react-vendor-BBBBBBBB.js': noise(5000),
      'assets/index-CCCCCCCC.css': noise(500),
      'assets/page-home-DDDDDDDD.js': noise(3000),
    });
  });

  afterEach(() => fs.rmSync(build, { recursive: true, force: true }));

  it('passes within the budget and prints each measure', () => {
    const result = run(build, { entryBytes: 4000, startBytes: 10000, largestChunkBytes: 8000, allBytes: 15000 });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('✓ входной чанк');
    expect(result.stdout).toContain('✓ стартовая загрузка');
  });

  it('fails when the start grows over its limit and lists its files, largest first', () => {
    const result = run(build, { entryBytes: 4000, startBytes: 4000, largestChunkBytes: 8000, allBytes: 15000 });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain('✗ стартовая загрузка');
    const listed = result.stdout.split('✗ стартовая загрузка')[1];
    expect(listed.indexOf('react-vendor-BBBBBBBB.js')).toBeLessThan(listed.indexOf('index-AAAAAAAA.js'));
    // A lazy screen is not part of the start
    expect(listed.split('✓')[0]).not.toContain('page-home');
    expect(result.stderr).toContain('bundle-budget.json');
  });

  it('fails on the largest chunk alone, whichever file it is', () => {
    const result = run(build, { entryBytes: 4000, startBytes: 10000, largestChunkBytes: 3000, allBytes: 15000 });

    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/✗ самый большой файл[\s\S]*react-vendor-BBBBBBBB\.js/);
  });

  it('says to build first when there is no build', () => {
    fs.rmSync(path.join(build, 'index.html'));

    const result = run(build, { entryBytes: 1, startBytes: 1, largestChunkBytes: 1, allBytes: 1 });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('build:webapp');
  });

  it('the real budget names every measure', () => {
    const budget = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'webapp', 'bundle-budget.json'), 'utf8'));

    for (const key of ['entryBytes', 'startBytes', 'largestChunkBytes', 'allBytes']) expect(typeof budget[key]).toBe('number');
  });
});
