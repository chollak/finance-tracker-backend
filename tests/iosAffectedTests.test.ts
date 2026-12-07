import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * `ios/scripts/affected-tests.sh` (#690): the suites a branch touches, for the review's local run. Each test makes a
 * small git repository with an `ios/` of its own — a few app files and test files — commits it as `main`, changes
 * something on a branch and runs the real script against `main`.
 */

jest.setTimeout(20_000);

const SCRIPT = path.join(__dirname, '..', 'ios', 'scripts', 'affected-tests.sh');

let repo: string;

function git(...args: string[]): string {
  const result = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], {
    cwd: repo,
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: repo, GIT_CONFIG_NOSYSTEM: '1' },
  });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout;
}

function write(file: string, content: string): void {
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  fs.writeFileSync(path.join(repo, file), content);
}

function run(base?: string) {
  const result = spawnSync('bash', [path.join(repo, 'ios', 'scripts', 'affected-tests.sh'), ...(base ? [base] : [])], {
    cwd: repo,
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: repo, TMPDIR: os.tmpdir() },
  });
  return { code: result.status, lines: result.stdout.split('\n').filter(Boolean), stderr: result.stderr };
}

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'ios-affected-'));
  fs.mkdirSync(path.join(repo, 'ios', 'scripts'), { recursive: true });
  fs.copyFileSync(SCRIPT, path.join(repo, 'ios', 'scripts', 'affected-tests.sh'));
  write(
    'ios/Kapelka/Queue/CaptureQueue.swift',
    'import Foundation\n\n@MainActor\nfinal class CaptureQueue {\n    struct Inner {}\n}\n\nfunc formatMinor(_ value: Int) -> String { "" }\n',
  );
  write('ios/Kapelka/Home/MoneyBook.swift', 'struct MoneyBook {\n    var total = 0\n}\n');
  write('ios/Kapelka/Shared/String+Trim.swift', 'extension String {\n    var trimmed: String { self }\n}\n');
  write(
    'ios/KapelkaTests/CaptureQueueTests.swift',
    'import Testing\n@testable import Kapelka\n\n@Suite("Очередь")\nstruct CaptureQueueTests {\n    @Test func adds() { _ = CaptureQueue() }\n}\n\nfinal class FakeTransport {}\n',
  );
  write(
    'ios/KapelkaTests/MoneyBookTests.swift',
    'import Testing\n@testable import Kapelka\n\nstruct MoneyBookTests {\n    @Test("итог") func total() { _ = MoneyBook() }\n}\n',
  );
  write(
    'ios/KapelkaTests/FormatTests.swift',
    'import XCTest\n@testable import Kapelka\n\nfinal class FormatTests: XCTestCase {\n    func testMinor() { _ = formatMinor(1) }\n}\n',
  );
  write(
    'ios/KapelkaTests/SendTests.swift',
    'import Testing\n\n@MainActor\nstruct SendTests {\n    @Test func sends() { _ = FakeTransport() }\n}\n',
  );
  write('ios/README.md', '# Kapelka\n');
  write('ios/Kapelka.xcodeproj/project.pbxproj', '// project\n');
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-q', '-m', 'start');
  git('checkout', '-q', '-b', 'feature');
});

afterEach(() => {
  fs.rmSync(repo, { recursive: true, force: true });
});

describe('ios/scripts/affected-tests.sh', () => {
  it('picks the suites of a changed test file', () => {
    write('ios/KapelkaTests/MoneyBookTests.swift', 'import Testing\n\nstruct MoneyBookTests {\n    @Test func other() {}\n}\n');
    git('commit', '-qam', 'test');

    const { code, lines, stderr } = run('main');

    expect(code).toBe(0);
    expect(lines).toEqual(['-only-testing:KapelkaTests/MoneyBookTests']);
    expect(stderr).toContain('1 suites for 1 changed Swift files since main');
  });

  it('picks every suite whose file names a type or a top-level function of a changed app file', () => {
    write('ios/Kapelka/Queue/CaptureQueue.swift', 'final class CaptureQueue {}\n\nfunc formatMinor(_ value: Int) -> String { "x" }\n');
    git('commit', '-qam', 'queue');

    expect(run('main').lines).toEqual([
      '-only-testing:KapelkaTests/CaptureQueueTests',
      '-only-testing:KapelkaTests/FormatTests',
    ]);
  });

  it('follows a helper of the tests to the suites that use it, not to the helper itself', () => {
    write(
      'ios/KapelkaTests/CaptureQueueTests.swift',
      'import Testing\n\nstruct CaptureQueueTests {\n    @Test func adds() {}\n}\n\nfinal class FakeTransport { var slow = true }\n',
    );
    git('commit', '-qam', 'fake');

    expect(run('main').lines).toEqual([
      '-only-testing:KapelkaTests/CaptureQueueTests',
      '-only-testing:KapelkaTests/SendTests',
    ]);
  });

  it('counts changes not yet committed and new files', () => {
    write('ios/Kapelka/Home/MoneyBook.swift', 'struct MoneyBook {\n    var total = 1\n}\n');
    write('ios/KapelkaTests/NewTests.swift', 'import Testing\n\nstruct NewTests {\n    @Test func works() {}\n}\n');

    expect(run('main').lines).toEqual(['-only-testing:KapelkaTests/MoneyBookTests', '-only-testing:KapelkaTests/NewTests']);
  });

  it('does not follow an extension of a type the app does not declare', () => {
    write('ios/Kapelka/Shared/String+Trim.swift', 'extension String {\n    var trimmed: String { "" }\n}\n');
    git('commit', '-qam', 'string');

    const { lines, stderr } = run('main');

    expect(lines).toEqual([]);
    expect(stderr).toContain('no test names what changed — every test');
  });

  it('prints nothing, so every test runs, when the project or another non-Swift file changed', () => {
    write('ios/Kapelka.xcodeproj/project.pbxproj', '// project, changed\n');
    write('ios/Kapelka/Home/MoneyBook.swift', 'struct MoneyBook {\n    var total = 2\n}\n');
    git('commit', '-qam', 'project');

    const { code, lines, stderr } = run('main');

    expect(code).toBe(0);
    expect(lines).toEqual([]);
    expect(stderr).toContain('ios/Kapelka.xcodeproj/project.pbxproj is not a Swift file of Kapelka/ or KapelkaTests/');
  });

  it('prints nothing when a Swift file is gone', () => {
    git('rm', '-q', 'ios/Kapelka/Home/MoneyBook.swift');
    git('commit', '-qm', 'gone');

    const { lines, stderr } = run('main');

    expect(lines).toEqual([]);
    expect(stderr).toContain('ios/Kapelka/Home/MoneyBook.swift is gone');
  });

  it('prints nothing when only Markdown or nothing in ios/ changed', () => {
    expect(run('main').stderr).toContain('nothing in ios/ changed since main');

    write('ios/README.md', '# Kapelka, more\n');
    git('commit', '-qam', 'docs');
    const { lines, stderr } = run('main');
    expect(lines).toEqual([]);
    expect(stderr).toContain('only Markdown changed in ios/');
  });

  it('prints nothing when it cannot find the base', () => {
    const { code, lines, stderr } = run('origin/nowhere');

    expect(code).toBe(0);
    expect(lines).toEqual([]);
    expect(stderr).toContain('no common commit with origin/nowhere');
  });
});
