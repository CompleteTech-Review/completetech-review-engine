import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  LOOPBACK_TEST_TITLE,
  TEST_FILE,
  WORKER_PACKAGE,
  buildFixtureEnv,
  buildVitestArgs,
  runMockCaptureProof,
  verifyReport,
} from './mock-capture-proof.mjs';

const SCRIPT_PATH = resolve(fileURLToPath(new URL('./mock-capture-proof.mjs', import.meta.url)));

function makePassingReport(overrides = {}) {
  return {
    success: true,
    numTotalTestSuites: 1,
    numPassedTestSuites: 1,
    numFailedTestSuites: 0,
    numPendingTestSuites: 0,
    numTotalTests: 2,
    numPassedTests: 2,
    numFailedTests: 0,
    numPendingTests: 0,
    numTodoTests: 0,
    testResults: [
      {
        name: `/workspace/apps/worker/${TEST_FILE}`,
        status: 'passed',
        assertionResults: [
          {
            title: 'records base Git attributes and a replayable score for an admitted capture',
            status: 'passed',
          },
          {
            title: LOOPBACK_TEST_TITLE,
            status: 'passed',
          },
        ],
      },
    ],
    ...overrides,
  };
}

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ctr-mock-proof-test-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('mock-capture-proof configuration', () => {
  it('selects the worker snapshot-admission integration with single worker JSON output', () => {
    const args = buildVitestArgs('/tmp/report.json');
    assert.deepEqual(args, [
      '--filter',
      WORKER_PACKAGE,
      'exec',
      'vitest',
      'run',
      TEST_FILE,
      '--maxWorkers=1',
      '--reporter=json',
      '--outputFile=/tmp/report.json',
    ]);
  });

  it('forces CTR_FIXTURE_TESTS=1 and omits ambient secret variables', () => {
    const env = buildFixtureEnv({
      PATH: '/usr/bin',
      HOME: '/tmp/home',
      CTR_FIXTURE_TESTS: '0',
      CTR_TEST_PG_BINDIR: '/usr/lib/postgresql/16/bin',
      GITHUB_TOKEN: 'ghp_must_not_leak',
      DATABASE_URL: 'postgres://unused',
    });
    assert.equal(env.CTR_FIXTURE_TESTS, '1');
    assert.equal(env.PATH, '/usr/bin');
    assert.equal(env.CTR_TEST_PG_BINDIR, '/usr/lib/postgresql/16/bin');
    assert.equal('GITHUB_TOKEN' in env, false);
    assert.equal('DATABASE_URL' in env, false);
  });
});

describe('mock-capture-proof report verification', () => {
  it('accepts a passing report containing the loopback capture case', () => {
    const result = verifyReport(makePassingReport());
    assert.equal(result.ok, true);
    assert.deepEqual(result.summary, {
      suite: TEST_FILE,
      loopbackCase: LOOPBACK_TEST_TITLE,
      numTotalTests: 2,
      numPassedTests: 2,
    });
  });

  it('accepts a passing report with Windows path separators', () => {
    const report = makePassingReport();
    report.testResults[0].name = `C:\\repo\\apps\\worker\\${TEST_FILE.replaceAll('/', '\\')}`;
    assert.equal(verifyReport(report).ok, true);
  });

  it('rejects non-object and null reports', () => {
    assert.equal(verifyReport(null).ok, false);
    assert.equal(verifyReport([]).ok, false);
    assert.equal(verifyReport('passed').ok, false);
  });

  it('rejects reports where success is false', () => {
    const result = verifyReport(makePassingReport({ success: false }));
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'report_unsuccessful');
  });

  it('rejects skipped, pending, todo, or zero-test reports', () => {
    assert.equal(
      verifyReport(makePassingReport({ numPendingTests: 1, numTotalTests: 3 })).ok,
      false,
    );
    assert.equal(verifyReport(makePassingReport({ numTodoTests: 1, numTotalTests: 3 })).ok, false);
    assert.equal(
      verifyReport(makePassingReport({ numTotalTests: 0, numPassedTests: 0 })).ok,
      false,
    );
    assert.equal(verifyReport(makePassingReport({ numPendingTestSuites: 1 })).ok, false);
  });

  it('rejects failed counts and failed suite or assertion statuses', () => {
    assert.equal(verifyReport(makePassingReport({ numFailedTests: 1 })).ok, false);
    assert.equal(verifyReport(makePassingReport({ numFailedTestSuites: 1 })).ok, false);

    const failedSuite = makePassingReport();
    failedSuite.testResults[0].status = 'failed';
    assert.equal(verifyReport(failedSuite).ok, false);

    const skippedAssertion = makePassingReport();
    skippedAssertion.testResults[0].assertionResults[1].status = 'skipped';
    assert.equal(verifyReport(skippedAssertion).ok, false);

    const failedAssertion = makePassingReport();
    failedAssertion.testResults[0].assertionResults[0].status = 'failed';
    assert.equal(verifyReport(failedAssertion).ok, false);
  });

  it('rejects reports with an unexpected suite file or multiple suites', () => {
    const wrongSuite = makePassingReport();
    wrongSuite.testResults[0].name = '/workspace/apps/worker/test/other.test.ts';
    assert.equal(verifyReport(wrongSuite).ok, false);

    const extraSuite = makePassingReport();
    extraSuite.testResults.push({
      name: `/workspace/apps/worker/${TEST_FILE}`,
      status: 'passed',
      assertionResults: [],
    });
    assert.equal(verifyReport(extraSuite).ok, false);
  });

  it('rejects reports missing the loopback capture test case', () => {
    const missingLoopback = makePassingReport({
      numTotalTests: 1,
      numPassedTests: 1,
    });
    missingLoopback.testResults[0].assertionResults = [
      {
        title: 'records base Git attributes and a replayable score for an admitted capture',
        status: 'passed',
      },
    ];
    const result = verifyReport(missingLoopback);
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'loopback_case_missing');
  });
});

describe('mock-capture-proof runner execution (offline stub)', () => {
  it('passes when the stub child exits 0, sees CTR_FIXTURE_TESTS=1, and writes a valid report', () => {
    withTempDir((dir) => {
      const stubPath = join(dir, 'stub-vitest.mjs');
      const reportJson = JSON.stringify(makePassingReport());
      writeFileSync(
        stubPath,
        `import { writeFileSync } from 'node:fs';
if (process.env.CTR_FIXTURE_TESTS !== '1') {
  console.error('CTR_FIXTURE_TESTS not forced');
  process.exit(10);
}
const outArg = process.argv.find((a) => a.startsWith('--outputFile='));
if (!outArg) process.exit(11);
writeFileSync(outArg.slice('--outputFile='.length), ${JSON.stringify(reportJson)}, 'utf8');
`,
        'utf8',
      );

      const result = runMockCaptureProof({
        command: process.execPath,
        args: (reportPath) => [stubPath, `--outputFile=${reportPath}`],
        env: { PATH: process.env.PATH, CTR_FIXTURE_TESTS: '0' },
        reportDir: dir,
      });

      assert.equal(result.ok, true);
      assert.equal(result.exitCode, 0);
      assert.equal(result.summary.status, 'passed');
      assert.equal(result.summary.loopbackCase, LOOPBACK_TEST_TITLE);
    });
  });

  it('rejects a failing child process even if it writes a passing report', () => {
    withTempDir((dir) => {
      const stubPath = join(dir, 'stub-fail.mjs');
      const reportJson = JSON.stringify(makePassingReport());
      writeFileSync(
        stubPath,
        `import { writeFileSync } from 'node:fs';
const outArg = process.argv.find((a) => a.startsWith('--outputFile='));
writeFileSync(outArg.slice('--outputFile='.length), ${JSON.stringify(reportJson)}, 'utf8');
process.exit(1);
`,
        'utf8',
      );

      const result = runMockCaptureProof({
        command: process.execPath,
        args: (reportPath) => [stubPath, `--outputFile=${reportPath}`],
        reportDir: dir,
      });

      assert.equal(result.ok, false);
      assert.equal(result.exitCode, 1);
      assert.equal(result.summary.reason, 'child_process_failed');
    });
  });

  it('rejects spawn errors and signal terminations', () => {
    const errorResult = runMockCaptureProof({
      spawn: () => ({ status: null, signal: null, error: new Error('ENOENT') }),
    });
    assert.equal(errorResult.ok, false);
    assert.equal(errorResult.summary.reason, 'child_process_error');

    const signalResult = runMockCaptureProof({
      spawn: () => ({ status: null, signal: 'SIGTERM', error: undefined }),
    });
    assert.equal(signalResult.ok, false);
    assert.equal(signalResult.summary.reason, 'child_process_signal');
  });

  it('rejects absent or malformed JSON reports', () => {
    withTempDir((dir) => {
      const missingStub = join(dir, 'stub-missing.mjs');
      writeFileSync(missingStub, '// writes nothing\n', 'utf8');

      const missing = runMockCaptureProof({
        command: process.execPath,
        args: (reportPath) => [missingStub, `--outputFile=${reportPath}`],
        reportDir: dir,
      });
      assert.equal(missing.ok, false);
      assert.equal(missing.summary.reason, 'report_missing');

      const badJsonStub = join(dir, 'stub-bad-json.mjs');
      writeFileSync(
        badJsonStub,
        `import { writeFileSync } from 'node:fs';
const outArg = process.argv.find((a) => a.startsWith('--outputFile='));
writeFileSync(outArg.slice('--outputFile='.length), '{not-valid-json', 'utf8');
`,
        'utf8',
      );

      const malformed = runMockCaptureProof({
        command: process.execPath,
        args: (reportPath) => [badJsonStub, `--outputFile=${reportPath}`],
        reportDir: dir,
      });
      assert.equal(malformed.ok, false);
      assert.equal(malformed.summary.reason, 'report_malformed_json');
    });
  });

  it('runs end-to-end via CLI with a fake pnpm on PATH and rejects unknown flags', () => {
    withTempDir((dir) => {
      const fakeBin = join(dir, 'bin');
      const fakePnpm = join(fakeBin, 'pnpm');
      const reportJson = JSON.stringify(makePassingReport());
      // Create bin directory via a quick Node call inside the temp dir.
      spawnSync(process.execPath, [
        '-e',
        `require('node:fs').mkdirSync(${JSON.stringify(fakeBin)}, { recursive: true })`,
      ]);
      writeFileSync(
        fakePnpm,
        `#!${process.execPath}
import { writeFileSync } from 'node:fs';
if (process.env.CTR_FIXTURE_TESTS !== '1') process.exit(20);
const outArg = process.argv.find((a) => a.startsWith('--outputFile='));
if (!outArg) process.exit(21);
writeFileSync(outArg.slice('--outputFile='.length), ${JSON.stringify(reportJson)}, 'utf8');
`,
        'utf8',
      );
      chmodSync(fakePnpm, 0o755);

      const cliOk = spawnSync(process.execPath, [SCRIPT_PATH], {
        encoding: 'utf8',
        env: {
          PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
          CTR_FIXTURE_TESTS: '0',
          GITHUB_TOKEN: 'ghp_should_not_leak',
        },
      });
      assert.equal(cliOk.status, 0);
      assert.equal(cliOk.stderr, '');
      const summary = JSON.parse(cliOk.stdout);
      assert.equal(summary.status, 'passed');
      assert.equal(summary.suite, TEST_FILE);
      assert.equal(summary.loopbackCase, LOOPBACK_TEST_TITLE);

      const cliBadArg = spawnSync(process.execPath, [SCRIPT_PATH, '--unknown'], {
        encoding: 'utf8',
      });
      assert.equal(cliBadArg.status, 2);
      assert.equal(JSON.parse(cliBadArg.stdout).reason, 'invalid_arguments');
    });
  });
});
