import { spawn, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * `ios/scripts/test.sh` (#323): the run a PR that changes `ios/` must pass before the merge. Each test runs the real
 * script, copied into a scratch `ios/`, with `xcrun` and `xcodebuild` replaced by stand-ins on PATH: what it asks
 * `xcodebuild` for and how it ends when the machine has no simulator to run on, and that two runs never share one
 * simulator (#563).
 *
 * Every test starts bash, the stand-ins and the script itself, several times when two runs meet, and the waiting ones
 * sleep on purpose: hence the suite's own timeout, not Jest's 5 s (#582). Two things keep them short. The script looks
 * at a busy simulator every KAPELKA_POLL_SECONDS rather than every 2 s. And the stand-ins on PATH are made once for
 * the whole file, each only handing over to the body the test wrote: macOS checks a new executable the first time it
 * runs, about 0.2 s each, and fresh stand-ins in every test paid that three times a run.
 */

jest.setTimeout(20_000);

const SCRIPT = path.join(__dirname, '..', 'ios', 'scripts', 'test.sh');
const PRO = '75096F81-2557-4BFD-98C4-C2F93CA06937';
const AIR = 'C48F27FF-A7AC-4156-825D-345448E839A2';
const SE = '5E3D0000-0000-4000-8000-0000000000A1';
const OLD_PRO = '0D1D0000-0000-4000-8000-0000000000B2';
const IPAD = '0A1B2C3D-0000-4000-8000-000000000001';
const SIMULATORS = [
  '== Devices ==',
  '-- iOS 27.1 --',
  `    iPhone 17 Pro (${PRO}) (Shutdown) `,
  `    iPhone Air (${AIR}) (Shutdown) `,
  `    iPad Pro 13-inch (M5) (${IPAD}) (Shutdown) `,
  '-- iOS 26.0 --',
  `    iPhone SE (3rd generation) (${SE}) (Booted) `,
  `    iPhone 17 Pro (${OLD_PRO}) (Shutdown) `,
  '-- watchOS 26.0 --',
  '    Apple Watch Series 11 (46mm) (0E0E0000-0000-4000-8000-0000000000C3) (Shutdown) ',
].join('\n');
/** What a green run prints: XCTest finds none of its own tests, Swift Testing runs them all */
const GREEN_OUTPUT = [
  "Test Suite 'All tests' passed at 2026-12-03 06:38:24.251.",
  '\t Executed 0 tests, with 0 failures (0 unexpected) in 0.000 (0.001) seconds',
  '✔ Test run with 848 tests in 91 suites passed after 14.629 seconds.',
  '** TEST SUCCEEDED **',
].join('\n');

const STAND_INS = ['xcrun', 'xcodebuild', 'pgrep'];
/** How often the script looks at a busy simulator again in these tests; 2 s on a real run */
const POLL_SECONDS = '0.1';

let bin: string;
let root: string;
let calls: string;

beforeAll(() => {
  // The stand-ins every test shares: each runs the body the current test wrote into its own root
  bin = fs.mkdtempSync(path.join(os.tmpdir(), 'ios-test-sh-bin-'));
  for (const name of STAND_INS) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/bash\nexec /bin/bash "$STAND_IN_DIR/${name}" "$@"\n`, { mode: 0o755 });
  }
});

afterAll(() => {
  fs.rmSync(bin, { recursive: true, force: true });
});

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ios-test-sh-'));
  calls = path.join(root, 'xcodebuild.args');
  fs.mkdirSync(path.join(root, 'ios', 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(root, 'ios', 'Kapelka.xcodeproj'));
  fs.mkdirSync(path.join(root, 'stand-ins'));
  fs.copyFileSync(SCRIPT, path.join(root, 'ios', 'scripts', 'test.sh'));
  fs.writeFileSync(path.join(root, 'ios', 'Kapelka.xcodeproj', 'project.pbxproj'), '// no team\n');
  standIn('xcodebuild', `printf '%s\\n' "$@" > "${calls}"\ncat "${path.join(root, 'xcodebuild.out')}"\nexit "\${XCODEBUILD_EXIT:-0}"`);
  xcodebuildPrints(GREEN_OUTPUT);
  simulators(SIMULATORS);
  // No xcodebuild of this machine counts: the fixtures' UDIDs are real ones, another sub-chat may be testing on them
  standIn('pgrep', 'exit 1');
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/** What the stand-in `name` on PATH does in this test */
function standIn(name: string, body: string): void {
  fs.writeFileSync(path.join(root, 'stand-ins', name), `${body}\n`);
}

/** What `xcrun simctl list devices available` prints */
function simulators(list: string): void {
  fs.writeFileSync(path.join(root, 'simulators.txt'), `${list}\n`);
  standIn('xcrun', `cat "${path.join(root, 'simulators.txt')}"`);
}

/** What the stand-in `xcodebuild` prints before it ends */
function xcodebuildPrints(output: string): void {
  fs.writeFileSync(path.join(root, 'xcodebuild.out'), `${output}\n`);
}

function environment(env: Record<string, string>): Record<string, string> {
  return {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: root,
    STAND_IN_DIR: path.join(root, 'stand-ins'),
    KAPELKA_LOCK_DIR: root,
    KAPELKA_POLL_SECONDS: POLL_SECONDS,
    ...env,
  };
}

function run(env: Record<string, string> = {}, args: string[] = []) {
  const result = spawnSync('bash', [path.join(root, 'ios', 'scripts', 'test.sh'), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: environment(env),
    timeout: 10_000,
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** The script started in the background, as a second sub-chat starts it while the first one's run goes on */
function start(env: Record<string, string> = {}): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn('bash', [path.join(root, 'ios', 'scripts', 'test.sh')], { cwd: root, env: environment(env) });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('close', (code) => resolve({ code, stderr }));
  });
}

/** A stand-in `xcodebuild` that takes a while and writes down when it began and ended, with the simulator */
function slowXcodebuild(log: string, seconds = 1): void {
  standIn(
    'xcodebuild',
    `udid="$(printf '%s\\n' "$@" | sed -n 's/^platform=iOS Simulator,id=//p')"\necho "start $udid" >> "${log}"\nsleep ${seconds}\necho "end $udid" >> "${log}"\ncat "${path.join(root, 'xcodebuild.out')}"`,
  );
}

/** Until the first run's stand-in xcodebuild has begun: only then does that run hold the simulator */
async function startOf(log: string): Promise<void> {
  for (let tries = 0; tries < 100 && !(fs.existsSync(log) && fs.readFileSync(log, 'utf8').includes('start')); tries++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function xcodebuildArgs(): string[] | null {
  return fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trimEnd().split('\n') : null;
}

function valueOf(flag: string): string | undefined {
  const args = xcodebuildArgs() ?? [];
  const at = args.indexOf(flag);
  return at === -1 ? undefined : args[at + 1];
}

describe('ios/scripts/test.sh', () => {
  it('runs the tests on the first available iPhone and never collects simulator diagnostics', () => {
    const { code } = run();

    expect(code).toBe(0);
    expect(xcodebuildArgs()?.[0]).toBe('test');
    expect(valueOf('-destination')).toBe(`platform=iOS Simulator,id=${PRO}`);
    expect(valueOf('-collect-test-diagnostics')).toBe('never');
  });

  it('passes its own arguments on to xcodebuild', () => {
    run({}, ['-only-testing:KapelkaTests/OutboxTests']);

    expect(xcodebuildArgs()).toContain('-only-testing:KapelkaTests/OutboxTests');
  });

  it('takes a simulator named in KAPELKA_SIMULATOR, by name or by UDID', () => {
    run({ KAPELKA_SIMULATOR: 'iPhone Air' });
    expect(valueOf('-destination')).toBe(`platform=iOS Simulator,id=${AIR}`);

    run({ KAPELKA_SIMULATOR: AIR });
    expect(valueOf('-destination')).toBe(`platform=iOS Simulator,id=${AIR}`);
  });

  it('takes a name with brackets and a UDID in any case', () => {
    run({ KAPELKA_SIMULATOR: 'iPhone SE (3rd generation)' });
    expect(valueOf('-destination')).toBe(`platform=iOS Simulator,id=${SE}`);

    run({ KAPELKA_SIMULATOR: AIR.toLowerCase() });
    expect(valueOf('-destination')).toBe(`platform=iOS Simulator,id=${AIR}`);
  });

  it('passes a lowercase UDID on as Xcode lists it, even when the name holds brackets', () => {
    simulators(`== Devices ==\n-- iOS 26.4 --\n    Review (533) iOS26 (${SE}) (Shutdown) \n    iPhone Air (${AIR}) (Shutdown) `);

    expect(run({ KAPELKA_SIMULATOR: SE.toLowerCase() }).code).toBe(0);
    expect(valueOf('-destination')).toBe(`platform=iOS Simulator,id=${SE}`);
  });

  it('turns a name into the UDID of the newest iOS: xcodebuild reads name= as the latest iOS only', () => {
    simulators(
      `== Devices ==\n-- iOS 26.0 --\n    iPhone 17 Pro (${OLD_PRO}) (Shutdown) \n-- iOS 26.10 --\n    iPhone 17 Pro (${PRO}) (Shutdown) \n-- iOS 26.4 --\n    iPhone 17 Pro (${AIR}) (Shutdown) `,
    );

    run({ KAPELKA_SIMULATOR: 'iPhone 17 Pro' });
    expect(valueOf('-destination')).toBe(`platform=iOS Simulator,id=${PRO}`);
  });

  it('takes any iOS simulator named, not only an iPhone', () => {
    expect(run({ KAPELKA_SIMULATOR: 'iPad Pro 13-inch (M5)' }).code).toBe(0);
    expect(valueOf('-destination')).toBe(`platform=iOS Simulator,id=${IPAD}`);
  });

  it('picks an iPhone with brackets in its name when it comes first', () => {
    simulators(
      `== Devices ==\n-- iOS 26.4 --\n    iPad (A16) (${IPAD}) (Shutdown) \n    iPhone 17 (528) (${SE}) (Shutdown) \n    iPhone Air (${AIR}) (Shutdown) `,
    );

    expect(run().code).toBe(0);
    expect(valueOf('-destination')).toBe(`platform=iOS Simulator,id=${SE}`);
  });

  it('shows what xcodebuild prints', () => {
    expect(run().stdout).toContain('Test run with 848 tests');
  });

  it('ends with code 2 when xcodebuild is green but ran no tests', () => {
    xcodebuildPrints(
      [
        "Test Suite 'Selected tests' passed at 2026-12-03 06:42:00.201.",
        '\t Executed 0 tests, with 0 failures (0 unexpected) in 0.000 (0.001) seconds',
        '** TEST SUCCEEDED **',
      ].join('\n'),
    );

    const { code, stderr } = run({}, ['-only-testing:KapelkaTests/NoSuchTests']);

    expect(code).toBe(2);
    expect(stderr).toContain('No test ran');
    expect(stderr).toContain('the tests did not run');
  });

  it('counts a single XCTest test as a run', () => {
    xcodebuildPrints('\t Executed 1 test, with 0 failures (0 unexpected) in 0.010 (0.011) seconds\n** TEST SUCCEEDED **');

    expect(run().code).toBe(0);
  });

  it('ends with the code of xcodebuild when the tests are red', () => {
    expect(run({ XCODEBUILD_EXIT: '65' }).code).toBe(65);
  });

  it('ends with code 2 and says what to install when there is no iPhone simulator', () => {
    simulators('== Devices ==\n-- iOS 27.1 --\n    iPad Pro 13-inch (M5) (0A1B2C3D-0000-4000-8000-000000000001) (Shutdown) ');

    const { code, stderr } = run();

    expect(code).toBe(2);
    expect(stderr).toContain('No iPhone simulator');
    expect(stderr).toContain('the tests did not run');
    expect(xcodebuildArgs()).toBeNull();
  });

  it('ends with code 2 and lists the simulators when the named one is not installed', () => {
    const { code, stderr } = run({ KAPELKA_SIMULATOR: 'iPhone 17' });

    expect(code).toBe(2);
    expect(stderr).toContain('No simulator "iPhone 17"');
    expect(stderr).toContain(`iPhone 17 Pro (iOS 27.1, ${PRO})`);
    expect(stderr).toContain(`iPhone 17 Pro (iOS 26.0, ${OLD_PRO})`);
    expect(stderr).toContain(`iPhone SE (3rd generation) (iOS 26.0, ${SE})`);
    expect(stderr).toContain('iPhone Air');
    expect(stderr).not.toContain('Apple Watch');
    expect(xcodebuildArgs()).toBeNull();
  });

  it('ends with code 2 when Xcode cannot list simulators at all', () => {
    standIn('xcrun', 'echo "xcrun: error: invalid active developer path" >&2\nexit 1');

    const { code, stderr } = run();

    expect(code).toBe(2);
    expect(stderr).toContain('invalid active developer path');
    expect(stderr).toContain('the tests did not run');
    expect(xcodebuildArgs()).toBeNull();
  });

  it('still refuses a project that holds a Team ID, with code 1', () => {
    fs.writeFileSync(
      path.join(root, 'ios', 'Kapelka.xcodeproj', 'project.pbxproj'),
      'DEVELOPMENT_TEAM = ABCDE12345;\n',
    );

    expect(run().code).toBe(1);
    expect(xcodebuildArgs()).toBeNull();
  });

  describe('one simulator, one run at a time (#563)', () => {
    // A second xcodebuild on the same simulator installs the app again and kills the first run's test host:
    // «Test crashed with signal kill» on whichever test was running then
    it('waits while another run of the script holds the same simulator', async () => {
      const log = path.join(root, 'runs.log');
      slowXcodebuild(log);

      const first = start();
      await startOf(log);
      const second = start();
      const [one, two] = await Promise.all([first, second]);

      expect(one.code).toBe(0);
      expect(two.code).toBe(0);
      expect(fs.readFileSync(log, 'utf8').trimEnd().split('\n')).toEqual([
        `start ${PRO}`,
        `end ${PRO}`,
        `start ${PRO}`,
        `end ${PRO}`,
      ]);
      expect(two.stderr).toContain(`Simulator ${PRO} is busy with another run of ios/scripts/test.sh: waiting`);
    });

    it('does not wait for a run on another simulator', async () => {
      const log = path.join(root, 'runs.log');
      slowXcodebuild(log);

      const [one, two] = await Promise.all([start(), start({ KAPELKA_SIMULATOR: AIR })]);

      expect(one.code).toBe(0);
      expect(two.code).toBe(0);
      expect(fs.readFileSync(log, 'utf8').trimEnd().split('\n').slice(0, 2).sort()).toEqual([
        `start ${PRO}`,
        `start ${AIR}`,
      ]);
      expect(two.stderr).not.toContain('busy');
    });

    it('waits for an xcodebuild started on the same simulator without the script', () => {
      // pgrep finds one the first time it is asked, none after
      const asked = path.join(root, 'pgrep.asked');
      standIn(
        'pgrep',
        `printf '%s\\n' "$*" >> "${asked}"\n[ "$(wc -l < "${asked}")" -gt 1 ] && exit 1\necho 4242\nexit 0`,
      );

      const { code, stderr } = run();

      expect(code).toBe(0);
      expect(stderr).toContain(`Simulator ${PRO} is busy with another xcodebuild (4242): waiting`);
      expect(fs.readFileSync(asked, 'utf8')).toContain(PRO);
      expect(xcodebuildArgs()?.[0]).toBe('test');
    });

    it('says once that it waits and gives up with code 2 when another run holds the simulator too long', async () => {
      const log = path.join(root, 'runs.log');
      // Long enough that the second run gives up before the first ends, even on a busy machine
      slowXcodebuild(log, 3);

      const first = start();
      await startOf(log);
      const second = await start({ KAPELKA_WAIT_SECONDS: '1' });
      const one = await first;

      expect(one.code).toBe(0);
      expect(second.code).toBe(2);
      expect(second.stderr.match(/is busy/g)).toHaveLength(1);
      expect(second.stderr).toContain('name another simulator in KAPELKA_SIMULATOR');
      expect(second.stderr).toContain('the tests did not run');
      expect(fs.readFileSync(log, 'utf8').trimEnd().split('\n')).toEqual([`start ${PRO}`, `end ${PRO}`]);
    });

    it('says once that it waits and gives up with code 2 when an xcodebuild without the script never ends', () => {
      standIn('pgrep', 'echo 4242\nexit 0');

      const { code, stderr } = run({ KAPELKA_WAIT_SECONDS: '1' });

      expect(code).toBe(2);
      expect(stderr.match(/is busy/g)).toHaveLength(1);
      expect(stderr).toContain('name another simulator in KAPELKA_SIMULATOR');
      expect(xcodebuildArgs()).toBeNull();
    });
  });
});
