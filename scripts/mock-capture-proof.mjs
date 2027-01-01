#!/usr/bin/env node

/**
 * On-demand runner for the owned worker snapshot-admission integration test.
 *
 * Selects `apps/worker/test/snapshot-admission.integration.test.ts` with a single
 * Vitest worker, forces `CTR_FIXTURE_TESTS=1`, omits ambient service secrets from
 * the child environment, and verifies the Vitest JSON report contains a passing
 * loopback capture case with no failures or skips.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const WORKER_PACKAGE = '@ctr/worker';
export const TEST_FILE = 'test/snapshot-admission.integration.test.ts';
export const LOOPBACK_TEST_TITLE =
  'acquires over loopback, commits checked tenant state and executes/replays real evidence';

const DEFAULT_TIMEOUT_MS = 300_000;
const ALLOWED_ENV_KEYS = [
  'PATH',
  'HOME',
  'TMPDIR',
  'TEMP',
  'TMP',
  'USER',
  'LOGNAME',
  'LANG',
  'LC_ALL',
  'CI',
  'NO_COLOR',
  'FORCE_COLOR',
  'NODE_COMPILE_CACHE',
  'PNPM_HOME',
  'NVM_DIR',
  'CTR_TEST_PG_BINDIR',
];

export function buildVitestArgs(reportPath) {
  return [
    '--filter',
    WORKER_PACKAGE,
    'exec',
    'vitest',
    'run',
    TEST_FILE,
    '--maxWorkers=1',
    '--reporter=json',
    `--outputFile=${reportPath}`,
  ];
}

export function buildFixtureEnv(sourceEnv = process.env) {
  const env = { CTR_FIXTURE_TESTS: '1' };
  for (const key of ALLOWED_ENV_KEYS) {
    const value = sourceEnv[key];
    if (typeof value === 'string' && value.length > 0) {
      env[key] = value;
    }
  }
  return env;
}

function isPositiveSafeInt(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isZeroOrUndefined(value) {
  return value === undefined || value === 0;
}

function isMatchingSuitePath(name) {
  if (typeof name !== 'string' || name.length === 0) {
    return false;
  }
  const normalized = name.replaceAll('\\', '/');
  return normalized === TEST_FILE || normalized.endsWith(`/${TEST_FILE}`);
}

export function verifyReport(report) {
  if (report === null || typeof report !== 'object' || Array.isArray(report)) {
    return { ok: false, reason: 'report_invalid_structure' };
  }
  if (report.success !== true) {
    return { ok: false, reason: 'report_unsuccessful' };
  }
  if (
    report.numFailedTestSuites !== 0 ||
    report.numFailedTests !== 0 ||
    report.numPendingTests !== 0 ||
    !isZeroOrUndefined(report.numPendingTestSuites) ||
    !isZeroOrUndefined(report.numTodoTests)
  ) {
    return { ok: false, reason: 'report_has_failures_or_skips' };
  }
  if (
    !isPositiveSafeInt(report.numTotalTests) ||
    !isPositiveSafeInt(report.numPassedTests) ||
    report.numPassedTests !== report.numTotalTests
  ) {
    return { ok: false, reason: 'report_count_mismatch' };
  }
  if (!Array.isArray(report.testResults) || report.testResults.length !== 1) {
    return { ok: false, reason: 'report_unexpected_suites' };
  }

  const suite = report.testResults[0];
  if (suite === null || typeof suite !== 'object' || Array.isArray(suite)) {
    return { ok: false, reason: 'report_invalid_suite' };
  }
  if (!isMatchingSuitePath(suite.name)) {
    return { ok: false, reason: 'report_unexpected_suite_path' };
  }
  if (suite.status !== 'passed') {
    return { ok: false, reason: 'suite_not_passed' };
  }
  if (!Array.isArray(suite.assertionResults) || suite.assertionResults.length === 0) {
    return { ok: false, reason: 'suite_missing_assertions' };
  }

  let foundLoopback = false;
  for (const assertion of suite.assertionResults) {
    if (assertion === null || typeof assertion !== 'object' || Array.isArray(assertion)) {
      return { ok: false, reason: 'report_invalid_assertion' };
    }
    if (assertion.status !== 'passed') {
      return { ok: false, reason: 'assertion_not_passed' };
    }
    if (assertion.title === LOOPBACK_TEST_TITLE) {
      foundLoopback = true;
    }
  }

  if (!foundLoopback) {
    return { ok: false, reason: 'loopback_case_missing' };
  }

  return {
    ok: true,
    summary: {
      suite: TEST_FILE,
      loopbackCase: LOOPBACK_TEST_TITLE,
      numTotalTests: report.numTotalTests,
      numPassedTests: report.numPassedTests,
    },
  };
}

function failure(reason, detail) {
  return {
    ok: false,
    exitCode: 1,
    summary: {
      status: 'failed',
      reason,
      ...(detail ? { detail } : {}),
      suite: TEST_FILE,
      loopbackCase: LOOPBACK_TEST_TITLE,
    },
  };
}

export function runMockCaptureProof({
  command = 'pnpm',
  args = buildVitestArgs,
  env = process.env,
  reportDir,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  spawn = spawnSync,
} = {}) {
  const dir = mkdtempSync(join(reportDir ?? tmpdir(), 'ctr-mock-capture-proof-'));
  const reportPath = join(dir, 'vitest-report.json');

  try {
    const childArgs = typeof args === 'function' ? args(reportPath) : args;
    const childEnv = buildFixtureEnv(env);
    const result = spawn(command, childArgs, {
      env: childEnv,
      encoding: 'utf8',
      shell: false,
      timeout: timeoutMs,
    });

    if (result.error) {
      return failure('child_process_error', result.error.message);
    }
    if (result.signal) {
      return failure('child_process_signal', result.signal);
    }
    if (result.status !== 0) {
      return failure('child_process_failed', `exit ${result.status}`);
    }
    if (!existsSync(reportPath)) {
      return failure('report_missing');
    }

    let report;
    try {
      report = JSON.parse(readFileSync(reportPath, 'utf8'));
    } catch {
      return failure('report_malformed_json');
    }

    const verification = verifyReport(report);
    if (!verification.ok) {
      return failure(verification.reason);
    }

    return {
      ok: true,
      exitCode: 0,
      summary: {
        status: 'passed',
        ...verification.summary,
      },
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function main() {
  if (process.argv.length > 2) {
    process.stdout.write(
      `${JSON.stringify({
        status: 'failed',
        reason: 'invalid_arguments',
        suite: TEST_FILE,
      })}\n`,
    );
    process.exit(2);
  }

  const result = runMockCaptureProof();
  process.stdout.write(`${JSON.stringify(result.summary, null, 2)}\n`);
  process.exit(result.exitCode);
}

const isDirectEntry =
  typeof process.argv[1] === 'string' &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  main();
}
