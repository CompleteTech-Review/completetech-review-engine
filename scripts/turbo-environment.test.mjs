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

function runTurbo(cwd, extraEnv, args = []) {
  const env = { ...process.env };
  for (const name of ['DATABASE_URL', ...Object.keys(flags)]) delete env[name];
  return spawnSync(
    process.execPath,
    [
      turbo,
      'run',
      'test',
      '--filter=@ctr/db',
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

test('database test inputs reach strict Turbo children and change their cache keys', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ctr-turbo-env-'));
  try {
    const workspace = join(directory, 'workspace');
    const db = join(workspace, 'packages/db');
    mkdirSync(db, { recursive: true });
    const packageManager = JSON.parse(
      readFileSync(join(root, 'package.json'), 'utf8'),
    ).packageManager;
    writeFileSync(
      join(workspace, 'package.json'),
      JSON.stringify({ name: 'env-regression', private: true, packageManager }),
    );
    writeFileSync(join(workspace, 'pnpm-workspace.yaml'), "packages:\n  - 'packages/*'\n");
    copyFileSync(join(root, 'pnpm-lock.yaml'), join(workspace, 'pnpm-lock.yaml'));
    copyFileSync(join(root, 'turbo.json'), join(workspace, 'turbo.json'));
    writeFileSync(
      join(db, 'package.json'),
      JSON.stringify({ name: '@ctr/db', scripts: { test: 'node probe.mjs' } }),
    );
    const resultPath = join(directory, 'result.json');
    writeFileSync(
      join(db, 'probe.mjs'),
      `
      import { writeFileSync } from 'node:fs';
      const expected = ${JSON.stringify(flags)};
      writeFileSync(${JSON.stringify(resultPath)}, JSON.stringify({
        declaredInputsPresent: Object.entries(expected).every(([key, value]) => process.env[key] === value),
        undeclaredInputAbsent: process.env.CTR_UNDECLARED_SENTINEL === undefined,
      }));
    `,
    );

    const child = runTurbo(workspace, { ...flags, CTR_UNDECLARED_SENTINEL: 'must-be-filtered' }, [
      '--force',
    ]);
    assert.equal(child.status, 0, 'the actual Turbo child must complete');
    assert.deepEqual(JSON.parse(readFileSync(resultPath, 'utf8')), {
      declaredInputsPresent: true,
      undeclaredInputAbsent: true,
    });

    function taskHash(env) {
      const result = runTurbo(workspace, env, ['--dry=json']);
      assert.equal(result.status, 0, 'Turbo dry-run must complete');
      const task = JSON.parse(result.stdout).tasks.find((entry) => entry.taskId === '@ctr/db#test');
      assert.ok(task?.hash, 'the database test task must have a cache key');
      return task.hash;
    }
    const baseline = taskHash(flags);
    for (const name of Object.keys(flags)) {
      assert.notEqual(
        taskHash({ ...flags, [name]: `${flags[name]}-changed` }),
        baseline,
        `${name} must participate in the database test cache key`,
      );
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('required database tests invoked through Turbo fail instead of silently skipping', () => {
  const args = ['--force', '--', 'test/migrations.test.ts', '--maxWorkers=1'];
  const optional = runTurbo(root, {}, args);
  assert.equal(optional.status, 0, 'database tests stay optional without an enabling flag');
  assert.match(optional.stdout, /skipped/, 'the optional database suite must report its skips');

  const required = runTurbo(root, { DB_TESTS_REQUIRED: '1' }, args);
  assert.notEqual(required.status, null, 'the required run must finish, not time out');
  assert.notEqual(required.status, 0, 'missing DATABASE_URL must fail required database tests');
  assert.match(
    required.stdout + required.stderr,
    /DB_TESTS_REQUIRED is set but DATABASE_URL is missing/,
  );
});
