import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  PINNED_ACTION_SHA,
  PINNED_EVALS_SHA,
  buildSanitizedChildEnv,
  parseCliArgs,
  parseValidateSummary,
  parseVitestSummary,
  runEvalsSmoke,
} from './evals-smoke.mjs';

const SCRIPT_PATH = resolve(fileURLToPath(new URL('./evals-smoke.mjs', import.meta.url)));

function createSyntheticEvalsRepo({
  validateScript,
  testScript = 'echo "Test Files  2 passed (2)" && echo "Tests  10 passed (10)"',
}) {
  const root = mkdtempSync(join(tmpdir(), 'ctr-evals-smoke-test-'));
  mkdirSync(join(root, 'harness', 'src'), { recursive: true });
  writeFileSync(
    join(root, 'harness', 'package.json'),
    JSON.stringify(
      {
        name: 'synthetic-evals-harness',
        private: true,
        type: 'module',
        scripts: {
          validate: 'node src/validate.mjs',
          test: testScript,
        },
      },
      null,
      2,
    ),
  );
  writeFileSync(join(root, 'harness', 'src', 'validate.mjs'), validateScript, 'utf8');

  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: root });
  execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-q', '-m', 'synthetic evals fixture'], { cwd: root });
  const headSha = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: root,
    encoding: 'utf8',
  }).trim();
  return { root, headSha };
}

describe('evals-smoke parsers and environment sanitization', () => {
  it('pins both companion repositories to immutable 40-char commit SHAs', () => {
    assert.match(PINNED_EVALS_SHA, /^[0-9a-f]{40}$/);
    assert.match(PINNED_ACTION_SHA, /^[0-9a-f]{40}$/);
  });

  it('parses aggregate validate summary and rejects malformed output', () => {
    assert.deepEqual(
      parseValidateSummary('OK case-1.json (case-1)\n\nSummary: 58 case(s), 58 valid, 0 invalid\n'),
      { totalCases: 58, validCases: 58, invalidCases: 0 },
    );
    assert.deepEqual(parseValidateSummary('Summary: 5 case(s), 4 valid, 1 invalid'), {
      totalCases: 5,
      validCases: 4,
      invalidCases: 1,
    });
    assert.equal(parseValidateSummary('no summary here'), null);
  });

  it('parses Vitest aggregate counts (including ANSI) and refuses partial/skipped runs', () => {
    const ansi =
      '\x1b[2m Test Files \x1b[22m \x1b[1m\x1b[32m9 passed\x1b[39m\x1b[22m\x1b[90m (9)\x1b[39m\n' +
      '\x1b[2m      Tests \x1b[22m \x1b[1m\x1b[32m148 passed\x1b[39m\x1b[22m\x1b[90m (148)\x1b[39m\n';
    assert.deepEqual(parseVitestSummary(ansi), {
      testFilesPassed: 9,
      testFilesTotal: 9,
      testsPassed: 148,
      testsTotal: 148,
    });
    assert.equal(
      parseVitestSummary(' Test Files  8 passed | 1 skipped (9)\n      Tests  140 passed (148)\n'),
      null,
    );
  });

  it('parses CLI arguments strictly and rejects unknown or malformed options', () => {
    const valid = parseCliArgs(['--evals-dir', '/tmp/evals', '--run-tests']);
    assert.equal(valid.ok, true);
    assert.equal(valid.options.evalsDir, '/tmp/evals');
    assert.equal(valid.options.runTests, true);
    assert.equal(valid.options.expectedSha, PINNED_EVALS_SHA);

    assert.equal(parseCliArgs([]).ok, false);
    assert.equal(parseCliArgs(['--evals-dir', '/tmp/evals', '--unknown']).ok, false);
    assert.equal(parseCliArgs(['--evals-dir', '/tmp/evals', '--expected-sha', 'main']).ok, false);
    assert.equal(parseCliArgs(['--evals-dir', '/tmp/a', '--evals-dir', '/tmp/b']).ok, false);
  });

  it('strips secret tokens from child process environment', () => {
    const env = buildSanitizedChildEnv({
      PATH: '/usr/bin',
      HOME: '/tmp/home',
      CROSS_REPO_TOKEN: 'ghp_secret_should_not_leak',
      GITHUB_TOKEN: 'ghs_secret_should_not_leak',
      STRIPE_WEBHOOK_SECRET: 'whsec_secret_should_not_leak',
    });
    assert.equal(env.PATH, '/usr/bin');
    assert.equal('CROSS_REPO_TOKEN' in env, false);
    assert.equal('GITHUB_TOKEN' in env, false);
    assert.equal('STRIPE_WEBHOOK_SECRET' in env, false);
  });
});

describe('evals-smoke fail-closed execution and no-corpus-leak contract', () => {
  it('passes on matching SHA with clean tree and never echoes raw corpus text', () => {
    const secretCorpusCanary = 'PRIVATE_CORPUS_CANARY_DO_NOT_ECHO_750';
    const { root, headSha } = createSyntheticEvalsRepo({
      validateScript: `
        console.log('OK   ${secretCorpusCanary}.json (${secretCorpusCanary})');
        console.log('\\nSummary: 3 case(s), 3 valid, 0 invalid');
      `,
      testScript: `node -e "console.log('${secretCorpusCanary}'); console.log(' Test Files  2 passed (2)'); console.log('      Tests  10 passed (10)');"`,
    });
    try {
      const cli = spawnSync(
        process.execPath,
        [SCRIPT_PATH, '--evals-dir', root, '--expected-sha', headSha, '--run-tests'],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            CROSS_REPO_TOKEN: 'ghp_must_not_reach_child',
          },
        },
      );
      assert.equal(cli.status, 0);
      assert.equal(cli.stderr, '');
      assert.equal(cli.stdout.includes(secretCorpusCanary), false);
      const summary = JSON.parse(cli.stdout);
      assert.equal(summary.status, 'passed');
      assert.equal(summary.verifiedSha, headSha);
      assert.deepEqual(summary.validate, {
        passed: true,
        totalCases: 3,
        validCases: 3,
        invalidCases: 0,
      });
      assert.deepEqual(summary.tests, {
        executed: true,
        passed: true,
        testFilesPassed: 2,
        testFilesTotal: 2,
        testsPassed: 10,
        testsTotal: 10,
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails closed on SHA mismatch without running validate', () => {
    const marker = 'RAN_UNEXPECTEDLY';
    const { root } = createSyntheticEvalsRepo({
      validateScript: `console.error('${marker}'); process.exit(0);`,
    });
    try {
      const wrongSha = '0'.repeat(40);
      const result = runEvalsSmoke({ evalsDir: root, expectedSha: wrongSha });
      assert.equal(result.exitCode, 1);
      assert.equal(result.summary.status, 'failed');
      assert.equal(result.summary.reason, 'sha_mismatch');
      assert.equal(result.summary.validate, null);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails closed on dirty working tree without running validate', () => {
    const { root, headSha } = createSyntheticEvalsRepo({
      validateScript: `console.log('Summary: 1 case(s), 1 valid, 0 invalid');`,
    });
    try {
      writeFileSync(join(root, 'harness', 'src', 'validate.mjs'), '// tampered\n', 'utf8');
      const result = runEvalsSmoke({ evalsDir: root, expectedSha: headSha });
      assert.equal(result.exitCode, 1);
      assert.equal(result.summary.status, 'failed');
      assert.equal(result.summary.reason, 'dirty_worktree');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails closed when validate reports invalid cases and hides raw corpus stderr', () => {
    const secretCanary = 'SENSITIVE_CASE_FAILURE_BODY_750';
    const { root, headSha } = createSyntheticEvalsRepo({
      validateScript: `
        console.error('FAIL ${secretCanary}');
        console.log('Summary: 2 case(s), 1 valid, 1 invalid');
        process.exit(1);
      `,
    });
    try {
      const cli = spawnSync(
        process.execPath,
        [SCRIPT_PATH, '--evals-dir', root, '--expected-sha', headSha],
        { encoding: 'utf8' },
      );
      assert.equal(cli.status, 1);
      assert.equal(cli.stdout.includes(secretCanary), false);
      assert.equal(cli.stderr.includes(secretCanary), false);
      const summary = JSON.parse(cli.stdout);
      assert.equal(summary.status, 'failed');
      assert.equal(summary.reason, 'validate_failed');
      assert.deepEqual(summary.validate, {
        passed: false,
        totalCases: 2,
        validCases: 1,
        invalidCases: 1,
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('never passes CROSS_REPO_TOKEN into the child harness process', () => {
    const { root, headSha } = createSyntheticEvalsRepo({
      validateScript: `
        if (process.env.CROSS_REPO_TOKEN || process.env.GITHUB_TOKEN) {
          process.exit(99);
        }
        console.log('Summary: 1 case(s), 1 valid, 0 invalid');
      `,
    });
    try {
      const cli = spawnSync(
        process.execPath,
        [SCRIPT_PATH, '--evals-dir', root, '--expected-sha', headSha],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            CROSS_REPO_TOKEN: 'ghp_secret_token_value',
            GITHUB_TOKEN: 'ghs_secret_token_value',
          },
        },
      );
      assert.equal(cli.status, 0);
      assert.equal(JSON.parse(cli.stdout).status, 'passed');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
