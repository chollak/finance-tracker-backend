import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * #393: `loadEnvironment.ts` read `.env.local` / `.env` of the folder Jest runs in, so a value in a developer's file
 * (ENABLE_TELEGRAM_POLLING=false failed 22 bot tests) decided the result. `tests/setup/env.ts` now puts an empty
 * module in its place for every test file; `tests/loggerEnvironment.test.ts` takes the real one back to test it.
 */
describe('Jest does not read the env file (#393)', () => {
  const saved = { ...process.env };
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), '393-env-'));
    jest.spyOn(process, 'cwd').mockReturnValue(dir);
    delete process.env.MARKER_393;
    delete process.env.ENABLE_TELEGRAM_POLLING;
    delete process.env.LOG_LEVEL;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env = { ...saved };
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const loadAppConfigAndLogger = (): void => {
    jest.isolateModules(() => {
      require('../src/shared/infrastructure/logging/logger');
      require('../src/shared/infrastructure/config/appConfig');
    });
  };

  it.each(['.env.local', '.env'])('a value in %s does not reach process.env through AppConfig or the logger', (file) => {
    fs.writeFileSync(path.join(dir, file), 'MARKER_393=from-file\nENABLE_TELEGRAM_POLLING=false\nLOG_LEVEL=error\n');

    loadAppConfigAndLogger();

    expect(process.env.MARKER_393).toBeUndefined();
    expect(process.env.ENABLE_TELEGRAM_POLLING).toBeUndefined();
    expect(process.env.LOG_LEVEL).toBeUndefined();
  });

  // Every way of looking for or reading a file by name, sync or not: dotenv reads through `fs.readFileSync` too, so a
  // loader that drops `existsSync` or calls `dotenv.config` straight away is caught as well (#406)
  const FILE_CALLS = [
    'existsSync', 'statSync', 'lstatSync', 'accessSync', 'readFileSync', 'openSync', 'createReadStream',
    'exists', 'stat', 'lstat', 'access', 'readFile', 'open',
  ] as const;

  const envFilesTouched = (run: () => void): string[] => {
    const spies = [
      ...FILE_CALLS.map((name) => jest.spyOn(fs as unknown as Record<string, (...args: unknown[]) => unknown>, name)),
      ...(['access', 'stat', 'lstat', 'readFile', 'open'] as const).map((name) =>
        jest.spyOn(fs.promises as unknown as Record<string, (...args: unknown[]) => unknown>, name)),
    ];

    run();

    return spies
      .flatMap((spy) => spy.mock.calls.map(([file]) => path.basename(String(file))))
      .filter((name) => name === '.env' || name === '.env.local');
  };

  it('the file is neither looked for nor read, in any way', () => {
    fs.writeFileSync(path.join(dir, '.env.local'), 'MARKER_393=from-file\n');
    fs.writeFileSync(path.join(dir, '.env'), 'MARKER_393=from-file\n');

    expect(envFilesTouched(loadAppConfigAndLogger)).toEqual([]);
  });

  describe('the guard itself sees', () => {
    beforeEach(() => {
      fs.writeFileSync(path.join(dir, '.env.local'), 'MARKER_393=from-file\n');
    });

    it('the real loader', () => {
      const touched = envFilesTouched(() => {
        jest.isolateModules(() => {
          jest.requireActual('../src/shared/infrastructure/config/loadEnvironment');
        });
      });

      expect(touched).toContain('.env.local');
    });

    it('dotenv.config called without looking for the file first', () => {
      const touched = envFilesTouched(() => {
        jest.isolateModules(() => {
          require('dotenv').config({ path: path.join(dir, '.env.local') });
        });
      });

      expect(touched).toContain('.env.local');
    });

    it('the file read straight away', () => {
      expect(envFilesTouched(() => fs.readFileSync(path.join(dir, '.env.local'), 'utf8'))).toContain('.env.local');
    });
  });
});
