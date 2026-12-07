#!/usr/bin/env node

/**
 * Offline/CI smoke consumer for `CompleteTech-Review/completetech-review-evals` (#750, #273).
 *
 * Security and privacy invariants:
 * - Verifies the checked-out evals repository matches an immutable 40-char commit SHA
 *   and has a clean working tree before executing anything.
 * - Never copies corpus cases, snapshots or diffs into this repository and never prints
 *   raw corpus content, case names or validator stdout/stderr (per `docs/LICENSE-POLICY.md`).
 * - Passes a minimal sanitized environment to subprocesses so tokens (e.g. `CROSS_REPO_TOKEN`,
 *   `GITHUB_TOKEN`) cannot leak into child processes.
 * - Emits only a bounded, aggregate JSON summary to stdout.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PINNED_EVALS_REPO = 'CompleteTech-Review/completetech-review-evals';
export const PINNED_EVALS_SHA = 'a2f5e55d70964093d6cf8aca17f2fc3464da25fb';
export const PINNED_ACTION_REPO = 'CompleteTech-Review/completetech-review-action';
export const PINNED_ACTION_SHA = '022450e355b1c3f33ba0f56c5d283c0cc0f5b7a6';

const HEX_SHA_40 = /^[0-9a-f]{40}$/;
const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 300_000;
const MAX_SUBPROCESS_BUFFER = 8 * 1024 * 1024;
const ANSI_ESCAPE = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;]*[a-zA-Z]`, 'g');

export function stripAnsi(text) {
  return String(text ?? '').replace(ANSI_ESCAPE, '');
}

/**
 * Parse the aggregate summary line emitted by `harness/src/validate.mjs`:
 *   Summary: <N> case(s), <valid> valid, <invalid> invalid
 */
export function parseValidateSummary(stdout) {
  const clean = stripAnsi(stdout);
  const lines = clean.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const match = /^\s*Summary:\s+(\d+)\s+case\(s\),\s+(\d+)\s+valid,\s+(\d+)\s+invalid\s*$/.exec(
      lines[i] ?? '',
    );
    if (match) {
      const totalCases = Number.parseInt(match[1], 10);
      const validCases = Number.parseInt(match[2], 10);
      const invalidCases = Number.parseInt(match[3], 10);
      if (
        Number.isSafeInteger(totalCases) &&
        Number.isSafeInteger(validCases) &&
        Number.isSafeInteger(invalidCases)
      ) {
        return { totalCases, validCases, invalidCases };
      }
    }
  }
  return null;
}

/**
 * Parse Vitest aggregate counts from `npm test` output.
 * Refuses any failed or skipped test files/cases so partial runs cannot pass silently.
 */
export function parseVitestSummary(stdout) {
  const clean = stripAnsi(stdout);
  let testFilesPassed = null;
  let testFilesTotal = null;
  let testsPassed = null;
  let testsTotal = null;

  for (const line of clean.split(/\r?\n/)) {
    const filesMatch = /^\s*Test Files\s+(\d+)\s+passed\s+\((\d+)\)\s*$/.exec(line);
    if (filesMatch) {
      testFilesPassed = Number.parseInt(filesMatch[1], 10);
      testFilesTotal = Number.parseInt(filesMatch[2], 10);
      continue;
    }
    const testsMatch = /^\s*Tests\s+(\d+)\s+passed\s+\((\d+)\)\s*$/.exec(line);
    if (testsMatch) {
      testsPassed = Number.parseInt(testsMatch[1], 10);
      testsTotal = Number.parseInt(testsMatch[2], 10);
    }
  }

  if (
    testFilesPassed === null ||
    testFilesTotal === null ||
    testsPassed === null ||
    testsTotal === null
  ) {
    return null;
  }

  return { testFilesPassed, testFilesTotal, testsPassed, testsTotal };
}

/**
 * Construct a minimal child environment that omits repository tokens and credentials.
 */
export function buildSanitizedChildEnv(sourceEnv = process.env) {
  const allowedKeys = [
    'PATH',
    'HOME',
    'TMPDIR',
    'TEMP',
    'TMP',
    'LANG',
    'LC_ALL',
    'NODE_ENV',
    'CI',
    'NO_COLOR',
    'FORCE_COLOR',
  ];
  const env = { NO_COLOR: '1' };
  for (const key of allowedKeys) {
    const value = sourceEnv[key];
    if (typeof value === 'string' && value.length > 0) {
      env[key] = value;
    }
  }
  return env;
}

/**
 * Strictly parse CLI arguments. Fails closed on unknown or duplicate flags.
 */
export function parseCliArgs(argv) {
  let evalsDir = null;
  let runTests = false;
  let expectedSha = PINNED_EVALS_SHA;
  let expectedShaSet = false;
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  let timeoutSet = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--run-tests') {
      if (runTests) {
        return { ok: false, reason: 'duplicate_flag' };
      }
      runTests = true;
      continue;
    }
    if (arg === '--evals-dir' || arg.startsWith('--evals-dir=')) {
      if (evalsDir !== null) {
        return { ok: false, reason: 'duplicate_flag' };
      }
      const value = arg === '--evals-dir' ? argv[++i] : arg.slice('--evals-dir='.length);
      if (typeof value !== 'string' || value.trim().length === 0) {
        return { ok: false, reason: 'missing_evals_dir' };
      }
      evalsDir = value;
      continue;
    }
    if (arg === '--expected-sha' || arg.startsWith('--expected-sha=')) {
      if (expectedShaSet) {
        return { ok: false, reason: 'duplicate_flag' };
      }
      const value = arg === '--expected-sha' ? argv[++i] : arg.slice('--expected-sha='.length);
      if (typeof value !== 'string' || !HEX_SHA_40.test(value)) {
        return { ok: false, reason: 'invalid_expected_sha' };
      }
      expectedSha = value;
      expectedShaSet = true;
      continue;
    }
    if (arg === '--timeout-ms' || arg.startsWith('--timeout-ms=')) {
      if (timeoutSet) {
        return { ok: false, reason: 'duplicate_flag' };
      }
      const value = arg === '--timeout-ms' ? argv[++i] : arg.slice('--timeout-ms='.length);
      if (typeof value !== 'string' || !/^\d+$/.test(value)) {
        return { ok: false, reason: 'invalid_timeout' };
      }
      const parsed = Number.parseInt(value, 10);
      if (!Number.isSafeInteger(parsed) || parsed < 1000 || parsed > MAX_TIMEOUT_MS) {
        return { ok: false, reason: 'invalid_timeout' };
      }
      timeoutMs = parsed;
      timeoutSet = true;
      continue;
    }
    return { ok: false, reason: 'unknown_argument' };
  }

  if (evalsDir === null) {
    return { ok: false, reason: 'missing_evals_dir' };
  }

  return {
    ok: true,
    options: { evalsDir, runTests, expectedSha, timeoutMs },
  };
}

function isContainedWithin(rootRealPath, candidatePath) {
  if (!existsSync(candidatePath)) {
    return false;
  }
  const candidateRealPath = realpathSync(candidatePath);
  return (
    candidateRealPath === rootRealPath || candidateRealPath.startsWith(`${rootRealPath}${sep}`)
  );
}

function runCommand(command, args, options) {
  return spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env,
    encoding: 'utf8',
    shell: false,
    timeout: options.timeoutMs,
    maxBuffer: MAX_SUBPROCESS_BUFFER,
  });
}

function failureResult({ reason, expectedSha, verifiedSha = null, validate = null, tests = null }) {
  return {
    exitCode: reason === 'invalid_arguments' ? 2 : 1,
    summary: {
      status: 'failed',
      reason,
      repository: PINNED_EVALS_REPO,
      pinnedSha: expectedSha,
      verifiedSha,
      validate,
      tests,
    },
  };
}

/**
 * Verify a local checkout of `completetech-review-evals` against `expectedSha`,
 * run `npm run validate`, and optionally run `npm test`.
 */
export function runEvalsSmoke({
  evalsDir,
  runTests = false,
  expectedSha = PINNED_EVALS_SHA,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  env = buildSanitizedChildEnv(),
}) {
  if (typeof expectedSha !== 'string' || !HEX_SHA_40.test(expectedSha)) {
    return failureResult({ reason: 'invalid_arguments', expectedSha: PINNED_EVALS_SHA });
  }
  if (typeof evalsDir !== 'string' || evalsDir.trim().length === 0) {
    return failureResult({ reason: 'invalid_evals_dir', expectedSha });
  }

  const resolvedDir = resolve(evalsDir);
  if (!existsSync(resolvedDir)) {
    return failureResult({ reason: 'invalid_evals_dir', expectedSha });
  }
  let dirRealPath;
  try {
    if (!statSync(resolvedDir).isDirectory()) {
      return failureResult({ reason: 'invalid_evals_dir', expectedSha });
    }
    dirRealPath = realpathSync(resolvedDir);
  } catch {
    return failureResult({ reason: 'invalid_evals_dir', expectedSha });
  }

  const harnessDir = resolve(dirRealPath, 'harness');
  const harnessPkg = resolve(harnessDir, 'package.json');
  const validateScript = resolve(harnessDir, 'src', 'validate.mjs');
  if (
    !isContainedWithin(dirRealPath, harnessDir) ||
    !isContainedWithin(dirRealPath, harnessPkg) ||
    !isContainedWithin(dirRealPath, validateScript)
  ) {
    return failureResult({ reason: 'invalid_harness_layout', expectedSha });
  }

  // 1. Verify pinned Git commit SHA fail-closed.
  const headCheck = runCommand('git', ['-C', dirRealPath, 'rev-parse', '--verify', 'HEAD'], {
    cwd: dirRealPath,
    env,
    timeoutMs,
  });
  if (headCheck.error || headCheck.status !== 0) {
    return failureResult({ reason: 'git_head_unavailable', expectedSha });
  }
  const verifiedSha = String(headCheck.stdout ?? '').trim();
  if (!HEX_SHA_40.test(verifiedSha) || verifiedSha !== expectedSha) {
    return failureResult({
      reason: 'sha_mismatch',
      expectedSha,
      verifiedSha: HEX_SHA_40.test(verifiedSha) ? verifiedSha : null,
    });
  }

  // 2. Verify clean working tree (ignoring gitignored dependencies such as node_modules).
  const statusCheck = runCommand(
    'git',
    ['-C', dirRealPath, 'status', '--porcelain', '--untracked-files=normal'],
    { cwd: dirRealPath, env, timeoutMs },
  );
  if (statusCheck.error || statusCheck.status !== 0) {
    return failureResult({ reason: 'git_status_unavailable', expectedSha, verifiedSha });
  }
  if (String(statusCheck.stdout ?? '').trim().length > 0) {
    return failureResult({ reason: 'dirty_worktree', expectedSha, verifiedSha });
  }

  // 3. Execute `npm run validate` inside `harness/` without echoing raw corpus lines.
  const validateRun = runCommand('npm', ['run', 'validate'], {
    cwd: harnessDir,
    env,
    timeoutMs,
  });
  const parsedValidate = parseValidateSummary(validateRun.stdout ?? '');
  if (
    validateRun.error ||
    validateRun.status !== 0 ||
    parsedValidate === null ||
    parsedValidate.totalCases <= 0 ||
    parsedValidate.invalidCases !== 0 ||
    parsedValidate.validCases !== parsedValidate.totalCases
  ) {
    return failureResult({
      reason: 'validate_failed',
      expectedSha,
      verifiedSha,
      validate: {
        passed: false,
        totalCases: parsedValidate?.totalCases ?? null,
        validCases: parsedValidate?.validCases ?? null,
        invalidCases: parsedValidate?.invalidCases ?? null,
      },
    });
  }

  const validateSummary = {
    passed: true,
    totalCases: parsedValidate.totalCases,
    validCases: parsedValidate.validCases,
    invalidCases: parsedValidate.invalidCases,
  };

  if (!runTests) {
    return {
      exitCode: 0,
      summary: {
        status: 'passed',
        repository: PINNED_EVALS_REPO,
        pinnedSha: expectedSha,
        verifiedSha,
        validate: validateSummary,
        tests: { executed: false },
      },
    };
  }

  // 4. Optionally execute `npm test` inside `harness/` without echoing raw test output.
  const testRun = runCommand('npm', ['test'], {
    cwd: harnessDir,
    env,
    timeoutMs,
  });
  const parsedTests = parseVitestSummary(testRun.stdout ?? '');
  if (
    testRun.error ||
    testRun.status !== 0 ||
    parsedTests === null ||
    parsedTests.testFilesTotal <= 0 ||
    parsedTests.testFilesPassed !== parsedTests.testFilesTotal ||
    parsedTests.testsTotal <= 0 ||
    parsedTests.testsPassed !== parsedTests.testsTotal
  ) {
    return failureResult({
      reason: 'tests_failed',
      expectedSha,
      verifiedSha,
      validate: validateSummary,
      tests: {
        executed: true,
        passed: false,
        testFilesPassed: parsedTests?.testFilesPassed ?? null,
        testFilesTotal: parsedTests?.testFilesTotal ?? null,
        testsPassed: parsedTests?.testsPassed ?? null,
        testsTotal: parsedTests?.testsTotal ?? null,
      },
    });
  }

  return {
    exitCode: 0,
    summary: {
      status: 'passed',
      repository: PINNED_EVALS_REPO,
      pinnedSha: expectedSha,
      verifiedSha,
      validate: validateSummary,
      tests: {
        executed: true,
        passed: true,
        testFilesPassed: parsedTests.testFilesPassed,
        testFilesTotal: parsedTests.testFilesTotal,
        testsPassed: parsedTests.testsPassed,
        testsTotal: parsedTests.testsTotal,
      },
    },
  };
}

function main() {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (!parsed.ok) {
    process.stdout.write(
      `${JSON.stringify({
        status: 'failed',
        reason: 'invalid_arguments',
        detail: parsed.reason,
        repository: PINNED_EVALS_REPO,
        pinnedSha: PINNED_EVALS_SHA,
      })}\n`,
    );
    process.exit(2);
  }

  const result = runEvalsSmoke(parsed.options);
  process.stdout.write(`${JSON.stringify(result.summary, null, 2)}\n`);
  process.exit(result.exitCode);
}

const isDirectEntry =
  typeof process.argv[1] === 'string' &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  main();
}
