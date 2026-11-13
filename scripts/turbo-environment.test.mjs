import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));
const turbo = join(root, 'node_modules/turbo/bin/turbo');
const flags = {
  DB_TESTS_REQUIRED: '1',
  CTR_FIXTURE_TESTS: '1',
  CTR_TEST_PG_BINDIR: '/configured/postgresql/bin',
};

const evidenceFlags = {
  EVIDENCE_SERVICE_TESTS_REQUIRED: '1',
  EVIDENCE_LOCALSTACK_ENDPOINT: 'http://127.0.0.1:4566',
  CTR_TEST_PG_BINDIR: '/configured/postgresql/bin',
};
const apiFlags = {
  ...flags,
  CTR_INGRESS_INTEGRATION: '1',
  CTR_SQS_TEST_ENDPOINT: 'http://127.0.0.1:4566',
};

function runTurbo(cwd, extraEnv, args = [], packageName = '@ctr/db') {
  const env = { ...process.env };
  for (const name of ['DATABASE_URL', ...Object.keys(apiFlags), ...Object.keys(evidenceFlags)])
    delete env[name];
  return spawnSync(
    process.execPath,
    [
      turbo,
      'run',
      'test',
      `--filter=${packageName}`,
      '--only',
      '--env-mode=strict',
      '--concurrency=1',
      ...args,
    ],
    {
      cwd,
      env: { ...env, TURBO_TELEMETRY_DISABLED: '1', ...extraEnv },
      encoding: 'utf8',
      timeout: 60_000,
    },
  );
}

// Capture only bounded diagnostic text, never a subprocess environment dump.
function childDiagnostics(result) {
  const sensitiveValues = Object.entries(process.env)
    .filter(
      ([name, value]) =>
        /secret|token|password|credential|private|authorization|(?:^|_)key$|database_url/i.test(
          name,
        ) && value,
    )
    .map(([, value]) => value)
    .sort((left, right) => right.length - left.length);
  function excerpt(value) {
    // Normalize before matching: removing escapes later can reveal a previously hidden secret.
    let text = (value === undefined ? '' : String(value))
      .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
      .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
    for (const secret of sensitiveValues) text = text.split(secret).join('[redacted]');
    text = text
      .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, '[redacted-url]')
      .replace(
        /((?:secret|token|password|credential|authorization|private[_-]?key)\s*[=:]\s*)[^\s,;]+/gi,
        '$1[redacted]',
      );
    return text.length > 2000 ? `${text.slice(0, 2000)}\n[truncated]` : text;
  }
  return [
    `status=${excerpt(result.status)} signal=${excerpt(result.signal)}`,
    `error=${excerpt(result.error?.code)} ${excerpt(result.error?.message)}`,
    `stdout:\n${excerpt(result.stdout)}`,
    `stderr:\n${excerpt(result.stderr)}`,
  ].join('\n');
}

function childMessage(message, result) {
  return `${message}\n${childDiagnostics(result)}`;
}

test('child failure diagnostics retain causes while bounding and redacting output', () => {
  const previous = process.env.CTR_DIAGNOSTIC_SECRET;
  process.env.CTR_DIAGNOSTIC_SECRET = 'synthetic-private-value';
  try {
    const diagnostic = childDiagnostics({
      status: null,
      signal: 'SIGTERM',
      error: { code: 'ETIMEDOUT', message: 'child exceeded deadline' },
      stdout: 'synthetic-private-value https://user:password@example.test/private?token=x',
      stderr: `Cannot find package zod\npassword=another-value\n${'x'.repeat(5000)}`,
    });
    assert.match(diagnostic, /status=null signal=SIGTERM/);
    assert.match(diagnostic, /ETIMEDOUT child exceeded deadline/);
    assert.match(diagnostic, /Cannot find package zod/);
    assert.match(diagnostic, /\[truncated\]/);
    assert.doesNotMatch(diagnostic, /synthetic-private-value|another-value|example\.test/);
    assert.ok(diagnostic.length < 4500);
  } finally {
    if (previous === undefined) delete process.env.CTR_DIAGNOSTIC_SECRET;
    else process.env.CTR_DIAGNOSTIC_SECRET = previous;
  }
});

test('child diagnostics redact secrets and URLs after normalizing terminal output', () => {
  const previous = process.env.CTR_DIAGNOSTIC_SECRET;
  process.env.CTR_DIAGNOSTIC_SECRET = 'synthetic-secret-token';
  try {
    const diagnostic = childDiagnostics({
      status: 1,
      stdout: 'synthetic-\x1b[31msecret\x1b[0m-token',
      stderr: 'https\x1b[31m:\x1b[0m//user:pass@example.test/path',
    });
    assert.doesNotMatch(diagnostic, /synthetic-secret-token|user:pass|example\.test/);
    assert.match(diagnostic, /\[redacted\]/);
    assert.match(diagnostic, /\[redacted-url\]/);
  } finally {
    if (previous === undefined) delete process.env.CTR_DIAGNOSTIC_SECRET;
    else process.env.CTR_DIAGNOSTIC_SECRET = previous;
  }
});

for (const { label, packageName, relativeDirectory, inputs } of [
  { label: 'database', packageName: '@ctr/db', relativeDirectory: 'packages/db', inputs: flags },
  {
    label: 'API integration',
    packageName: '@ctr/api',
    relativeDirectory: 'apps/api',
    inputs: apiFlags,
  },
]) {
  test(`${label} test inputs reach strict Turbo children and change their cache keys`, () => {
    const directory = mkdtempSync(join(tmpdir(), 'ctr-turbo-env-'));
    try {
      const workspace = join(directory, 'workspace');
      const target = join(workspace, relativeDirectory);
      mkdirSync(target, { recursive: true });
      const packageManager = JSON.parse(
        readFileSync(join(root, 'package.json'), 'utf8'),
      ).packageManager;
      writeFileSync(
        join(workspace, 'package.json'),
        JSON.stringify({ name: 'env-regression', private: true, packageManager }),
      );
      writeFileSync(
        join(workspace, 'pnpm-workspace.yaml'),
        "packages:\n  - 'packages/*'\n  - 'apps/*'\n",
      );
      copyFileSync(join(root, 'pnpm-lock.yaml'), join(workspace, 'pnpm-lock.yaml'));
      copyFileSync(join(root, 'turbo.json'), join(workspace, 'turbo.json'));
      writeFileSync(
        join(target, 'package.json'),
        JSON.stringify({ name: packageName, scripts: { test: 'node probe.mjs' } }),
      );
      const resultPath = join(directory, 'result.json');
      writeFileSync(
        join(target, 'probe.mjs'),
        `
      import { writeFileSync } from 'node:fs';
      const expected = ${JSON.stringify(inputs)};
      writeFileSync(${JSON.stringify(resultPath)}, JSON.stringify({
        declaredInputsPresent: Object.entries(expected).every(([key, value]) => process.env[key] === value),
        undeclaredInputAbsent: process.env.CTR_UNDECLARED_SENTINEL === undefined,
      }));
    `,
      );

      const child = runTurbo(
        workspace,
        { ...inputs, CTR_UNDECLARED_SENTINEL: 'must-be-filtered' },
        ['--force'],
        packageName,
      );
      assert.equal(child.status, 0, childMessage('the actual Turbo child must complete', child));
      assert.deepEqual(JSON.parse(readFileSync(resultPath, 'utf8')), {
        declaredInputsPresent: true,
        undeclaredInputAbsent: true,
      });

      function taskHash(env) {
        const result = runTurbo(workspace, env, ['--dry=json'], packageName);
        assert.equal(result.status, 0, childMessage('Turbo dry-run must complete', result));
        const task = JSON.parse(result.stdout).tasks.find(
          (entry) => entry.taskId === `${packageName}#test`,
        );
        assert.ok(task?.hash, `the ${label} test task must have a cache key`);
        return task.hash;
      }
      const baseline = taskHash(inputs);
      for (const name of Object.keys(inputs)) {
        assert.notEqual(
          taskHash({ ...inputs, [name]: `${inputs[name]}-changed` }),
          baseline,
          `${name} must participate in the ${label} test cache key`,
        );
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
}

test('required database tests invoked through Turbo fail instead of silently skipping', () => {
  const args = ['--force', '--', 'test/migrations.test.ts', '--maxWorkers=1'];
  const optional = runTurbo(root, {}, args);
  assert.equal(
    optional.status,
    0,
    childMessage('database tests stay optional without an enabling flag', optional),
  );
  assert.ok(
    /skipped/.test(optional.stdout),
    childMessage('the optional database suite must report its skips', optional),
  );

  const required = runTurbo(root, { DB_TESTS_REQUIRED: '1' }, args);
  assert.notEqual(
    required.status,
    null,
    childMessage('the required run must finish, not time out', required),
  );
  assert.notEqual(
    required.status,
    0,
    childMessage('missing DATABASE_URL must fail required database tests', required),
  );
  assert.ok(
    /DB_TESTS_REQUIRED is set but DATABASE_URL is missing/.test(required.stdout + required.stderr),
    childMessage('required run must report the missing database URL guard', required),
  );
});

test('evidence service inputs reach strict Turbo children and change their cache keys', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ctr-evidence-env-'));
  try {
    const workspace = join(directory, 'workspace');
    const evidence = join(workspace, 'packages/evidence');
    mkdirSync(evidence, { recursive: true });
    const packageManager = JSON.parse(
      readFileSync(join(root, 'package.json'), 'utf8'),
    ).packageManager;
    writeFileSync(
      join(workspace, 'package.json'),
      JSON.stringify({ name: 'evidence-env-regression', private: true, packageManager }),
    );
    writeFileSync(join(workspace, 'pnpm-workspace.yaml'), "packages:\n  - 'packages/*'\n");
    copyFileSync(join(root, 'pnpm-lock.yaml'), join(workspace, 'pnpm-lock.yaml'));
    copyFileSync(join(root, 'turbo.json'), join(workspace, 'turbo.json'));
    writeFileSync(
      join(evidence, 'package.json'),
      JSON.stringify({ name: '@ctr/evidence', scripts: { test: 'node probe.mjs' } }),
    );
    const resultPath = join(directory, 'result.json');
    writeFileSync(
      join(evidence, 'probe.mjs'),
      `
      import { writeFileSync } from 'node:fs';
      const expected = ${JSON.stringify(evidenceFlags)};
      writeFileSync(${JSON.stringify(resultPath)}, JSON.stringify({
        declaredInputsPresent: Object.entries(expected).every(([key, value]) => process.env[key] === value),
        undeclaredInputAbsent: process.env.CTR_UNDECLARED_SENTINEL === undefined,
      }));
    `,
    );
    const child = runTurbo(
      workspace,
      { ...evidenceFlags, CTR_UNDECLARED_SENTINEL: 'must-be-filtered' },
      ['--force'],
      '@ctr/evidence',
    );
    assert.equal(child.status, 0, childMessage('actual evidence Turbo child must complete', child));
    assert.deepEqual(JSON.parse(readFileSync(resultPath, 'utf8')), {
      declaredInputsPresent: true,
      undeclaredInputAbsent: true,
    });
    const taskHash = (env) => {
      const result = runTurbo(workspace, env, ['--dry=json'], '@ctr/evidence');
      assert.equal(result.status, 0, childMessage('evidence Turbo dry-run must complete', result));
      const task = JSON.parse(result.stdout).tasks.find(
        (entry) => entry.taskId === '@ctr/evidence#test',
      );
      assert.ok(task?.hash, 'evidence test task needs a cache key');
      return task.hash;
    };
    const baseline = taskHash(evidenceFlags);
    for (const name of Object.keys(evidenceFlags))
      assert.notEqual(
        taskHash({ ...evidenceFlags, [name]: `${evidenceFlags[name]}-changed` }),
        baseline,
        `${name} must participate in the evidence test cache key`,
      );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('required evidence service tests fail instead of silently skipping when endpoint is missing', () => {
  const result = runTurbo(
    root,
    { EVIDENCE_SERVICE_TESTS_REQUIRED: '1' },
    ['--force', '--', 'test/service-roundtrip.test.ts', '--maxWorkers=1'],
    '@ctr/evidence',
  );
  assert.notEqual(result.status, null, childMessage('required evidence run must finish', result));
  assert.notEqual(result.status, 0, childMessage('missing evidence endpoint must fail', result));
  assert.match(
    result.stdout + result.stderr,
    /EVIDENCE_SERVICE_TESTS_REQUIRED is set but EVIDENCE_LOCALSTACK_ENDPOINT is missing/,
    childMessage('required evidence run must identify the missing endpoint', result),
  );
});
