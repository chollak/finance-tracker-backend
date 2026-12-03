import { CLEARED_ENV_KEYS } from './clearedEnvKeys';

/**
 * Runs before every test file.
 *
 * Jest does not read the env file (#393). `loadEnvironment.ts` loads `.env.local` / `.env` of the folder the process
 * runs in, and a value in a developer's file decided the result: ENABLE_TELEGRAM_POLLING=false there failed 22 bot
 * tests. An empty module stands in its place here, so the application's own code needs no word about tests; the test
 * of the loader takes the real one back with `jest.unmock` (`tests/loggerEnvironment.test.ts`). The guard:
 * `tests/envFileStaysOutOfJest.test.ts`.
 *
 * Nor does the shell or CI decide (#406): ENABLE_TELEGRAM_POLLING=false exported there failed the same 22 tests, and
 * NODE_ENV=production hundreds. So NODE_ENV is `test` and every other variable the application reads is removed —
 * a test that needs one sets it itself. TEST_LOGS stays: it only shows the log lines. The list is kept whole by
 * `tests/shellEnvStaysOutOfJest.test.ts`.
 */
jest.mock('../../src/shared/infrastructure/config/loadEnvironment', () => ({}));

process.env.NODE_ENV = 'test';
for (const key of CLEARED_ENV_KEYS) {
  delete process.env[key];
}
