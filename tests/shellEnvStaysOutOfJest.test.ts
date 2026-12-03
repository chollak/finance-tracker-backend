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

  const keysReadBySrc = (): string[] => {
    const keys = new Set<string>();
    for (const file of sourceFiles(path.join(__dirname, '..', 'src'))) {
      const text = fs.readFileSync(file, 'utf8');
      for (const match of text.matchAll(/process\.env(?:\.([A-Z][A-Z0-9_]*)|\[\s*['"]([A-Z][A-Z0-9_]*)['"]\s*\])/g)) {
        keys.add(match[1] ?? match[2]);
      }
    }
    return [...keys].sort();
  };

  it('every variable the application reads is cleared before each test file, or named as kept', () => {
    const keys = keysReadBySrc();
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
