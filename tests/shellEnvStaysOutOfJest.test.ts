import fs from 'fs';
import path from 'path';
import { CLEARED_ENV_KEYS } from './setup/clearedEnvKeys';

/**
 * #406: Jest reads no env file since #393, but what a shell or CI exports still reached the tests —
 * ENABLE_TELEGRAM_POLLING=false failed 22 bot tests, NODE_ENV=production hundreds more. `tests/setup/env.ts` sets
 * NODE_ENV to `test` and removes every other variable the application reads; this test keeps that list complete.
 */
describe('a variable of the shell or CI does not decide a test (#406)', () => {
  // TEST_LOGS is a developer's own switch to see the application's log lines in a run, not a setting of the application
  const KEPT = new Set(['NODE_ENV', 'TEST_LOGS']);

  const sourceFiles = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return sourceFiles(full);
      return entry.name.endsWith('.ts') ? [full] : [];
    });

  /**
   * The variables a file reads (#612): `process.env.X`, `process.env['X']`, `const { X, Y: y = '1' } = process.env`,
   * and `X` or `['X']` of a name the file gives `process.env` (`const env = process.env`), each with `?.` too. The
   * name may carry a type, an `as`, or be a parameter's default (`(env = process.env)`, #618). Only names in capitals:
   * the application's settings are written so; a lowercase one is npm's own (`npm_package_version`), set by npm for
   * a script and never by a shell for a test.
   */
  const keysReadIn = (text: string): string[] => {
    const keys: string[] = [];
    const reads = (owner: string) =>
      new RegExp(
        `(?<![\\w$.])${owner}(?:\\??\\.([A-Z][A-Z0-9_]*)|(?:\\?\\.)?\\[\\s*['"]([A-Z][A-Z0-9_]*)['"]\\s*\\])`,
        'g',
      );
    for (const match of text.matchAll(reads('process\\.env'))) keys.push(match[1] ?? match[2]);
    for (const match of text.matchAll(/\{([^{}]*)\}\s*=\s*process\.env\b/g)) {
      for (const entry of match[1].split(',')) {
        const name = entry.trim().match(/^([A-Z][A-Z0-9_]*)\b/)?.[1];
        if (name) keys.push(name);
      }
    }
    // `process.env` itself given a name, not one of its values: no `.`, `?.` or `[` after it. Linear (PR #620): the
    // name starts only at the start of a word, its type is at most 200 characters, and the spaces after `=` are
    // taken once (`(?=(\s*))\2`), never given back one by one
    const aliases =
      /(?<![\w$])([A-Za-z_$][\w$]*)\s*(?::[^=;\n]{1,200})?(?<![=!<>])=(?=(\s*))\2process\.env\b(?!\s*(?:\??\.|\[))/g;
    for (const alias of text.matchAll(aliases)) {
      for (const match of text.matchAll(reads(alias[1]))) keys.push(match[1] ?? match[2]);
    }
    return keys;
  };

  /**
   * `src/` and the TypeScript scripts of `scripts/`, which tests import as modules (`capture-eval`, `capture-quality`).
   * The JavaScript scripts are tools a test runs with the variables it passes (`findCloudflared(env)`) or never runs
   * (`mobile-ui-audit.js`), so a shell's variable does not reach a test through them.
   */
  const keysReadByApplication = (): string[] => {
    const root = path.join(__dirname, '..');
    const files = [...sourceFiles(path.join(root, 'src')), ...sourceFiles(path.join(root, 'scripts'))];
    return [...new Set(files.flatMap((file) => keysReadIn(fs.readFileSync(file, 'utf8'))))].sort();
  };

  it.each([
    ['process.env.ALPHA', ['ALPHA']],
    ["process.env['ALPHA']", ['ALPHA']],
    ["const { ALPHA, BETA: beta = '1' } = process.env;", ['ALPHA', 'BETA']],
    ["const env = process.env;\nconst a = env.ALPHA ?? env['BETA'];", ['ALPHA', 'BETA']],
    ['const version = process.env.npm_package_version;', []],
    // #618: an optional chain, a name with a type, `as`, a parameter's default
    ['process.env?.ALPHA ?? process.env?.[\'BETA\']', ['ALPHA', 'BETA']],
    ['const env: NodeJS.ProcessEnv = process.env;\nconst a = env.ALPHA;', ['ALPHA']],
    ['const env = process.env as Record<string, string | undefined>;\nconst a = env.ALPHA;', ['ALPHA']],
    ['function read(env = process.env) {\n  return env.ALPHA;\n}', ['ALPHA']],
    ['export const read = (env: NodeJS.ProcessEnv = process.env) => env?.ALPHA;', ['ALPHA']],
    ['const a = process.env.ALPHA;\nconst b = a.length;', ['ALPHA']],
  ])('finds what %j reads (#612)', (text, keys) => {
    expect(keysReadIn(text)).toEqual(keys);
  });

  /**
   * Review of PR #620: a name not held to the start of a word, and a type running to the end of the line, made the
   * search start again at every letter — 40 s for a line of 160 000 letters. The test reads only our own files, but
   * it stays linear like the log's masks (`logRedaction.test.ts`).
   */
  it.each([
    ['a run of letters', 'a'.repeat(160_000)],
    ['an object on one line', `{ ${'a: b, '.repeat(30_000)}}`],
    ['names and spaces', 'a '.repeat(80_000)],
    ['a name, a type and no `=`', `a: ${'b'.repeat(160_000)}`],
    ['`=` and a run of spaces', `a = ${' '.repeat(160_000)}`],
    ['names with types, `=` and a run of spaces', `${'a: '.repeat(60)}= ${' '.repeat(160_000)}`],
  ])('reads a long line in linear time: %s', (_name, text) => {
    // The line is built in the table above, before the clock starts: only the search is timed. A quadratic
    // pattern takes seconds to tens of seconds here; a linear one, tens of ms locally and under 100 ms on a
    // loaded CI runner — 1 s keeps the two apart without failing on a slow machine
    const started = performance.now();

    keysReadIn(text);

    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('every variable the application reads is cleared before each test file, or named as kept', () => {
    const keys = keysReadByApplication();
    const missing = keys.filter((key) => !KEPT.has(key) && !CLEARED_ENV_KEYS.includes(key));

    expect(keys).toContain('ENABLE_TELEGRAM_POLLING');
    expect(missing).toEqual([]);
  });

  it('the secrets the log masks by value are cleared too', () => {
    const redact = fs.readFileSync(path.join(__dirname, '..', 'src/shared/infrastructure/logging/redact.ts'), 'utf8');
    const secretKeys = redact.match(/SECRET_ENV_KEYS\s*=\s*\[([^\]]*)\]/)?.[1].match(/[A-Z][A-Z0-9_]+/g) ?? [];

    expect(secretKeys.length).toBeGreaterThan(0);
    expect(secretKeys.filter((key) => !CLEARED_ENV_KEYS.includes(key))).toEqual([]);
  });

  it('a test file starts with NODE_ENV=test and none of the cleared variables set', () => {
    expect(process.env.NODE_ENV).toBe('test');
    expect(CLEARED_ENV_KEYS.filter((key) => process.env[key] !== undefined)).toEqual([]);
  });
});
