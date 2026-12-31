import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));
const turbo = join(root, 'node_modules/turbo/bin/turbo');
const flags = {
  DB_TESTS_REQUIRED: '1',
  CTR_FIXTURE_TESTS: '1',
  CTR_TEST_PG_BINDIR: '/configured/postgresql/bin',
};

const dbFlags = { ...flags, CTR_REFERENCE_EXPERIMENTS: '1', CTR_DB_CORE_PARTITION: '1' };

const apiFlags = {
  ...flags,
  CTR_INGRESS_INTEGRATION: '1',
  CTR_REFERENCE_DIAGNOSTIC_FILE: '/private/reference',
  CTR_SQS_TEST_ENDPOINT: 'http://127.0.0.1:4566',
};

const queueFlags = {
  CTR_REFERENCE_EXPERIMENTS: '1',
  CTR_SQS_TEST_ENDPOINT: 'http://127.0.0.1:4566',
};

const plannerFlags = {
  CTR_PLANNER_DATABASE_TESTS: '1',
  CTR_TEST_PG_BINDIR: '/configured/postgresql/bin',
};

const workerFlags = {
  ...flags,
  CTR_QUEUE_ROLE_PG_TESTS: '1',
  CTR_QUEUE_JOIN_TESTS: '1',
  CTR_QUEUE_JOIN_SQS_ENDPOINT: 'http://127.0.0.1:4566',
  CTR_TEMPORAL_CLI: '/configured/temporal',
};

function runTurbo(cwd, extraEnv, args = [], packageName = '@ctr/db') {
  const env = { ...process.env };
  for (const name of [
    'DATABASE_URL',
    'TURBO_FORCE',
    'TURBO_CACHE',
    'TURBO_CACHE_DIR',
    'TURBO_REMOTE_ONLY',
    'TURBO_TOKEN',
    'TURBO_TEAM',
    ...Object.keys(dbFlags),
    ...Object.keys(apiFlags),
    ...Object.keys(queueFlags),
    ...Object.keys(workerFlags),
    ...Object.keys(plannerFlags),
  ])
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

test('build cache exclusions stay outside compiler inputs and preserve shared fixtures', () => {
  const { tasks } = JSON.parse(readFileSync(join(root, 'turbo.json'), 'utf8'));
  const manifests = globSync(['apps/*/package.json', 'packages/*/package.json'], { cwd: root });
  assert.ok(manifests.length > 0);
  for (const manifest of manifests) {
    const { name, scripts } = JSON.parse(readFileSync(join(root, manifest), 'utf8'));
    const build = tasks[`${name}#build`] ?? tasks.build;
    assert.deepEqual(build.dependsOn, tasks.build.dependsOn, name);
    assert.deepEqual(build.outputs, tasks.build.outputs, name);
    if (scripts.build !== 'tsc -p tsconfig.build.json') {
      assert.deepEqual(build.inputs, ['$TURBO_DEFAULT$'], name);
      continue;
    }

    // Other workspaces import helpers under test/support through the build dependency.
    const cases = name === '@ctr/core' ? ['!test/**'] : ['!test/*.test.ts', '!test/*.test.mjs'];
    assert.deepEqual(build.inputs, ['$TURBO_DEFAULT$', ...cases, '!vitest.config.ts'], name);
    const compiler = JSON.parse(
      readFileSync(join(root, dirname(manifest), 'tsconfig.build.json'), 'utf8'),
    );
    assert.ok(compiler.exclude.includes('test'), name);
    assert.ok(compiler.exclude.includes('vitest.config.ts'), name);
  }
});

test('web test cache tracks the database billing fixture', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ctr-web-fixture-'));
  try {
    const web = JSON.parse(readFileSync(join(root, 'apps/web/package.json'), 'utf8'));
    const db = JSON.parse(readFileSync(join(root, 'packages/db/package.json'), 'utf8'));
    assert.equal(web.devDependencies['@ctr/db'], 'workspace:*');
    assert.equal(db.exports['./billing-fixtures'].default, './dist/fixtures/billing-scenarios.js');
    const packageManager = JSON.parse(
      readFileSync(join(root, 'package.json'), 'utf8'),
    ).packageManager;
    writeFileSync(
      join(directory, 'package.json'),
      JSON.stringify({ private: true, packageManager }),
    );
    writeFileSync(
      join(directory, 'pnpm-workspace.yaml'),
      "packages:\n  - 'apps/*'\n  - 'packages/*'\n",
    );
    copyFileSync(join(root, 'pnpm-lock.yaml'), join(directory, 'pnpm-lock.yaml'));
    copyFileSync(join(root, 'turbo.json'), join(directory, 'turbo.json'));
    mkdirSync(join(directory, 'apps/web'), { recursive: true });
    mkdirSync(join(directory, 'packages/db/src/fixtures'), { recursive: true });
    writeFileSync(
      join(directory, 'apps/web/package.json'),
      JSON.stringify({
        name: web.name,
        devDependencies: { '@ctr/db': web.devDependencies['@ctr/db'] },
        scripts: { test: 'echo test' },
      }),
    );
    writeFileSync(
      join(directory, 'packages/db/package.json'),
      JSON.stringify({ name: db.name, scripts: { build: 'echo build' } }),
    );
    const fixture = join(directory, 'packages/db/src/fixtures/billing-scenarios.ts');
    writeFileSync(fixture, 'export const start = 1;\n');
    const gitInit = spawnSync('git', ['init', '--quiet'], { cwd: directory, encoding: 'utf8' });
    assert.equal(gitInit.status, 0, childMessage('git init', gitInit));
    const gitAdd = spawnSync('git', ['add', '.'], { cwd: directory, encoding: 'utf8' });
    assert.equal(gitAdd.status, 0, childMessage('git add', gitAdd));
    function hash() {
      const result = spawnSync(
        process.execPath,
        [turbo, 'run', 'test', '--filter=@ctr/web', '--dry=json', '--concurrency=1'],
        {
          cwd: directory,
          encoding: 'utf8',
          env: { ...process.env, TURBO_TELEMETRY_DISABLED: '1' },
        },
      );
      assert.equal(result.status, 0, childMessage('Turbo dry-run', result));
      const task = JSON.parse(result.stdout).tasks.find((item) => item.taskId === '@ctr/web#test');
      assert.ok(task?.hash);
      return task.hash;
    }
    const before = hash();
    writeFileSync(fixture, 'export const start = 2;\n');
    assert.notEqual(hash(), before);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('web test cache tracks the review and billing preview docs', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ctr-web-design-docs-'));
  try {
    const docs = [
      'docs/design/review-outcomes-fixture.md',
      'docs/design/review-agent-stages.md',
      'docs/architecture/preview-billing.md',
    ];
    const { packageManager } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    writeFileSync(
      join(directory, 'package.json'),
      JSON.stringify({ private: true, packageManager }),
    );
    writeFileSync(join(directory, 'pnpm-workspace.yaml'), "packages:\n  - 'apps/*'\n");
    for (const file of ['pnpm-lock.yaml', 'turbo.json', ...docs]) {
      mkdirSync(dirname(join(directory, file)), { recursive: true });
      copyFileSync(join(root, file), join(directory, file));
    }
    mkdirSync(join(directory, 'apps/web'), { recursive: true });
    writeFileSync(
      join(directory, 'apps/web/package.json'),
      JSON.stringify({ name: '@ctr/web', scripts: { test: 'echo test' } }),
    );
    const gitInit = spawnSync('git', ['init', '--quiet'], { cwd: directory, encoding: 'utf8' });
    assert.equal(gitInit.status, 0, childMessage('git init', gitInit));
    const gitAdd = spawnSync('git', ['add', '.'], { cwd: directory, encoding: 'utf8' });
    assert.equal(gitAdd.status, 0, childMessage('git add', gitAdd));
    function hash() {
      const result = runTurbo(directory, {}, ['--dry=json'], '@ctr/web');
      assert.equal(result.status, 0, childMessage('Turbo dry-run', result));
      const task = JSON.parse(result.stdout).tasks.find((item) => item.taskId === '@ctr/web#test');
      assert.ok(task?.hash);
      return task.hash;
    }
    const baseline = hash();
    for (const doc of docs) {
      writeFileSync(join(directory, doc), 'changed\n');
      assert.notEqual(hash(), baseline, `${doc} must change the web test cache key`);
      copyFileSync(join(root, doc), join(directory, doc));
      assert.equal(hash(), baseline);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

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
  { label: 'database', packageName: '@ctr/db', relativeDirectory: 'packages/db', inputs: dbFlags },
  {
    label: 'queue',
    packageName: '@ctr/queue',
    relativeDirectory: 'packages/queue',
    inputs: queueFlags,
  },
  {
    label: 'API integration',
    packageName: '@ctr/api',
    relativeDirectory: 'apps/api',
    inputs: apiFlags,
  },
  {
    label: 'planner service',
    packageName: '@ctr/planner',
    relativeDirectory: 'packages/planner',
    inputs: plannerFlags,
  },
  {
    label: 'worker queue integration',
    packageName: '@ctr/worker',
    relativeDirectory: 'apps/worker',
    inputs: workerFlags,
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

      if (packageName === '@ctr/planner') {
        const configurationPath = join(workspace, 'turbo.json');
        const original = readFileSync(configurationPath, 'utf8');
        const omitted = JSON.parse(original);
        delete omitted.tasks['@ctr/planner#test'];
        writeFileSync(configurationPath, JSON.stringify(omitted));
        const negative = runTurbo(workspace, inputs, ['--force'], packageName);
        assert.equal(
          negative.status,
          0,
          childMessage('negative-control child must complete', negative),
        );
        assert.equal(JSON.parse(readFileSync(resultPath, 'utf8')).declaredInputsPresent, false);
        writeFileSync(configurationPath, original);
      }

      function taskHash(env) {
        const result = runTurbo(workspace, env, ['--dry=json'], packageName);
        assert.equal(result.status, 0, childMessage('Turbo dry-run must complete', result));
        const task = JSON.parse(result.stdout).tasks.find(
          (entry) => entry.taskId === `${packageName}#test`,
        );
        assert.ok(task?.hash, `the ${label} test task must have a cache key`);
        return task.hash;
      }
      if (packageName === '@ctr/worker') {
        const example = 'docs/examples/workflow-deep-v1.json';
        const path = join(workspace, example);
        mkdirSync(dirname(path), { recursive: true });
        copyFileSync(join(root, example), path);
        const before = taskHash(inputs);
        const workflow = JSON.parse(readFileSync(path, 'utf8'));
        workflow.nodes.find((node) => node.id === 'verifier').config.manifestVersion = '2.0.0';
        writeFileSync(path, JSON.stringify(workflow));
        assert.notEqual(
          taskHash(inputs),
          before,
          'Deep workflow edits must invalidate worker tests',
        );
      }
      const baseline = taskHash(inputs);
      assert.notEqual(taskHash({}), baseline, `${label} unset inputs must change the cache key`);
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

test('planner guide changes invalidate the warm test cache', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'ctr-turbo-planner-guide-'));
  try {
    const target = join(workspace, 'packages/planner');
    const guide = 'docs/operations/planner-form-setup.md';
    mkdirSync(target, { recursive: true });
    mkdirSync(dirname(join(workspace, guide)), { recursive: true });
    const { packageManager } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    writeFileSync(
      join(workspace, 'package.json'),
      JSON.stringify({ private: true, packageManager }),
    );
    writeFileSync(join(workspace, 'pnpm-workspace.yaml'), "packages:\n  - 'packages/*'\n");
    writeFileSync(join(workspace, '.gitignore'), '.turbo/\n');
    for (const file of ['pnpm-lock.yaml', 'turbo.json', guide]) {
      copyFileSync(join(root, file), join(workspace, file));
    }
    writeFileSync(
      join(target, 'package.json'),
      JSON.stringify({ name: '@ctr/planner', scripts: { test: 'node --version' } }),
    );
    for (const args of [
      ['init', '--quiet'],
      ['add', '.'],
    ]) {
      const result = spawnSync('git', args, { cwd: workspace, encoding: 'utf8' });
      assert.equal(result.status, 0, childMessage('fixture Git setup must succeed', result));
    }
    function expectCache(expected) {
      const result = runTurbo(workspace, {}, ['--cache=local:rw'], '@ctr/planner');
      assert.equal(result.status, 0, childMessage('planner test must complete', result));
      assert.match(result.stdout, expected, childMessage('planner cache status', result));
    }
    expectCache(/cache miss/);
    expectCache(/cache hit/);
    writeFileSync(join(workspace, guide), 'changed acceptance evidence\n');
    expectCache(/cache miss/);
    expectCache(/cache hit/);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('evaluation fixture changes invalidate the warm test cache', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ctr-turbo-evaluation-'));
  try {
    const workspace = join(directory, 'workspace');
    const target = join(workspace, 'packages/evaluation');
    const fixtures = join(workspace, 'fixtures/evaluation/markdown-v1');
    mkdirSync(target, { recursive: true });
    mkdirSync(join(fixtures, 'cases'), { recursive: true });
    const packageManager = JSON.parse(
      readFileSync(join(root, 'package.json'), 'utf8'),
    ).packageManager;
    writeFileSync(
      join(workspace, 'package.json'),
      JSON.stringify({ name: 'fixture-regression', private: true, packageManager }),
    );
    writeFileSync(join(workspace, 'pnpm-workspace.yaml'), "packages:\n  - 'packages/*'\n");
    writeFileSync(join(workspace, '.gitignore'), '.turbo/\n');
    copyFileSync(join(root, 'pnpm-lock.yaml'), join(workspace, 'pnpm-lock.yaml'));
    copyFileSync(join(root, 'turbo.json'), join(workspace, 'turbo.json'));
    writeFileSync(
      join(target, 'package.json'),
      JSON.stringify({ name: '@ctr/evaluation', scripts: { test: 'node probe.mjs' } }),
    );
    writeFileSync(
      join(target, 'probe.mjs'),
      `import { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(join(directory, 'runs.log'))}, 'run\\n');\n`,
    );
    for (const file of ['base.ts', 'head.ts', 'manifest.json', 'change.diff', 'cases/case.json']) {
      writeFileSync(join(fixtures, file), 'original');
    }
    for (const args of [
      ['init', '--quiet'],
      ['add', '.'],
    ]) {
      const result = spawnSync('git', args, { cwd: workspace, encoding: 'utf8' });
      assert.equal(result.status, 0, childMessage('fixture git setup must succeed', result));
    }
    const config = JSON.parse(readFileSync(join(workspace, 'turbo.json'), 'utf8'));
    assert.deepEqual(config.tasks['@ctr/evaluation#test']?.dependsOn, ['^build']);
    function run(expected) {
      const result = runTurbo(workspace, {}, [], '@ctr/evaluation');
      assert.equal(result.status, 0, childMessage('evaluation test must complete', result));
      assert.match(result.stdout, expected, childMessage('evaluation cache status', result));
    }
    run(/cache miss/);
    run(/cache hit/);
    for (const file of ['base.ts', 'head.ts', 'manifest.json', 'change.diff', 'cases/case.json']) {
      writeFileSync(join(fixtures, file), 'changed');
      run(/cache miss/);
      run(/cache hit/);
    }
    writeFileSync(
      join(target, 'probe.mjs'),
      readFileSync(join(target, 'probe.mjs'), 'utf8') + '// changed\n',
    );
    run(/cache miss/);
    assert.equal(readFileSync(join(directory, 'runs.log'), 'utf8'), 'run\n'.repeat(7));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('web scorer fixture changes invalidate the web test cache', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ctr-turbo-web-fixture-'));
  try {
    const workspace = join(directory, 'workspace');
    const target = join(workspace, 'packages/web');
    const fixture = join(
      workspace,
      'fixtures/evaluation/quality-series-scorer-roundtrip-v1/fixture.json',
    );
    mkdirSync(target, { recursive: true });
    mkdirSync(dirname(fixture), { recursive: true });
    const packageManager = JSON.parse(
      readFileSync(join(root, 'package.json'), 'utf8'),
    ).packageManager;
    writeFileSync(
      join(workspace, 'package.json'),
      JSON.stringify({ name: 'web-fixture-regression', private: true, packageManager }),
    );
    writeFileSync(join(workspace, 'pnpm-workspace.yaml'), "packages:\n  - 'packages/*'\n");
    copyFileSync(join(root, 'pnpm-lock.yaml'), join(workspace, 'pnpm-lock.yaml'));
    copyFileSync(join(root, 'turbo.json'), join(workspace, 'turbo.json'));
    writeFileSync(
      join(target, 'package.json'),
      JSON.stringify({ name: '@ctr/web', scripts: { test: 'node -e ""' } }),
    );
    writeFileSync(fixture, 'original');
    const init = spawnSync('git', ['init', '--quiet'], { cwd: workspace, encoding: 'utf8' });
    assert.equal(init.status, 0, childMessage('fixture Git setup must succeed', init));
    const add = spawnSync('git', ['add', '.'], { cwd: workspace, encoding: 'utf8' });
    assert.equal(add.status, 0, childMessage('fixture files must be tracked', add));
    function taskHash() {
      const result = runTurbo(workspace, {}, ['--dry=json'], '@ctr/web');
      assert.equal(result.status, 0, childMessage('Turbo dry-run must complete', result));
      const task = JSON.parse(result.stdout).tasks.find(
        (entry) => entry.taskId === '@ctr/web#test',
      );
      assert.ok(task?.hash);
      return task.hash;
    }
    const baseline = taskHash();
    writeFileSync(fixture, 'changed');
    assert.notEqual(taskHash(), baseline, 'the scorer fixture must change the web test cache key');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('external review inputs each change the review test cache key', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ctr-turbo-review-inputs-'));
  try {
    const workspace = join(directory, 'workspace');
    const target = join(workspace, 'packages/review');
    mkdirSync(target, { recursive: true });
    const packageManager = JSON.parse(
      readFileSync(join(root, 'package.json'), 'utf8'),
    ).packageManager;
    writeFileSync(
      join(workspace, 'package.json'),
      JSON.stringify({ name: 'review-inputs', private: true, packageManager }),
    );
    writeFileSync(join(workspace, 'pnpm-workspace.yaml'), "packages:\n  - 'packages/*'\n");
    copyFileSync(join(root, 'pnpm-lock.yaml'), join(workspace, 'pnpm-lock.yaml'));
    copyFileSync(join(root, 'turbo.json'), join(workspace, 'turbo.json'));
    writeFileSync(
      join(target, 'package.json'),
      JSON.stringify({ name: '@ctr/review', scripts: { test: 'node -e ""' } }),
    );
    const paths = [
      'fixtures/evidence/supply-artifact-correlation.json',
      'docs/examples/workflow-adversarial-v1.json',
      'fixtures/evaluation/scale-architect-baseline-v1/corpus.json',
      'fixtures/evaluation/shipready-overlapping-rules-v1/corpus.json',
      'fixtures/evaluation/supply-shield-baseline-v1/corpus.json',
      'fixtures/evaluation/trustkeeper-snapshot-corpus-v1/corpus.json',
      'docs/architecture/offline-finding-arbitration.md',
      'docs/evaluation/journey-wise-offline.md',
      'docs/examples/workflow-architecture-roadmap-v1.json',
      'docs/examples/workflow-balanced-v1.json',
      'docs/examples/workflow-incremental-v1.json',
      'schemas/specialists/agent-journey-wise.v1.json',
    ];
    for (const path of paths) {
      mkdirSync(dirname(join(workspace, path)), { recursive: true });
      copyFileSync(join(root, path), join(workspace, path));
    }
    const init = spawnSync('git', ['init', '--quiet'], { cwd: workspace, encoding: 'utf8' });
    assert.equal(init.status, 0, childMessage('fixture git initialization must succeed', init));
    const add = spawnSync('git', ['add', '.'], { cwd: workspace, encoding: 'utf8' });
    assert.equal(add.status, 0, childMessage('fixture files must be tracked', add));
    function taskHash() {
      const result = runTurbo(workspace, {}, ['--dry=json'], '@ctr/review');
      assert.equal(result.status, 0, childMessage('Turbo dry-run must complete', result));
      const task = JSON.parse(result.stdout).tasks.find(
        (entry) => entry.taskId === '@ctr/review#test',
      );
      assert.ok(task?.hash);
      return task.hash;
    }
    const baseline = taskHash();
    for (const path of paths) {
      writeFileSync(join(workspace, path), 'changed');
      assert.notEqual(taskHash(), baseline, `${path} must change the review test cache key`);
      copyFileSync(join(root, path), join(workspace, path));
      assert.equal(taskHash(), baseline);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a task configuration change misses its warm cache and preserves unrelated tasks', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ctr-turbo-config-'));
  try {
    const workspace = join(directory, 'workspace');
    mkdirSync(workspace);
    const packageManager = JSON.parse(
      readFileSync(join(root, 'package.json'), 'utf8'),
    ).packageManager;
    writeFileSync(
      join(workspace, 'package.json'),
      JSON.stringify({ name: 'config-regression', private: true, packageManager }),
    );
    writeFileSync(join(workspace, 'pnpm-workspace.yaml'), "packages:\n  - 'packages/*'\n");
    writeFileSync(join(workspace, '.gitignore'), '.turbo/\n');
    copyFileSync(join(root, 'pnpm-lock.yaml'), join(workspace, 'pnpm-lock.yaml'));
    copyFileSync(join(root, 'turbo.json'), join(workspace, 'turbo.json'));
    writeFileSync(join(workspace, 'new-input.txt'), 'task input');
    for (const name of ['db', 'queue']) {
      const target = join(workspace, 'packages', name);
      mkdirSync(target, { recursive: true });
      writeFileSync(
        join(target, 'package.json'),
        JSON.stringify({ name: `@ctr/${name}`, scripts: { test: 'node probe.mjs' } }),
      );
      writeFileSync(
        join(target, 'probe.mjs'),
        `import { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(join(directory, `${name}.log`))}, 'run\\n');\n`,
      );
    }
    const gitInit = spawnSync('git', ['init', '--quiet'], { cwd: workspace, encoding: 'utf8' });
    assert.equal(
      gitInit.status,
      0,
      childMessage('fixture git initialization must succeed', gitInit),
    );
    const gitAdd = spawnSync('git', ['add', '.'], { cwd: workspace, encoding: 'utf8' });
    assert.equal(gitAdd.status, 0, childMessage('fixture files must be tracked', gitAdd));

    function run(name, expected) {
      const result = runTurbo(workspace, {}, [], `@ctr/${name}`);
      assert.equal(result.status, 0, childMessage(`${name} task must complete`, result));
      assert.match(result.stdout, expected, childMessage(`${name} cache status`, result));
    }
    run('db', /cache miss/);
    run('queue', /cache miss/);
    run('db', /cache hit/);
    run('queue', /cache hit/);

    const configurationPath = join(workspace, 'turbo.json');
    const config = JSON.parse(readFileSync(configurationPath, 'utf8'));
    config.tasks['@ctr/db#test'].inputs.push('$TURBO_ROOT$/new-input.txt');
    writeFileSync(configurationPath, JSON.stringify(config));
    run('db', /cache miss/);
    run('queue', /cache hit/);
    assert.equal(readFileSync(join(directory, 'db.log'), 'utf8'), 'run\nrun\n');
    assert.equal(readFileSync(join(directory, 'queue.log'), 'utf8'), 'run\n');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('review test cache invalidates when external review inputs change', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ctr-turbo-review-cache-'));
  try {
    const workspace = join(directory, 'workspace');
    const target = join(workspace, 'packages/review');
    const inputs = [
      'docs/architecture/additive-router.md',
      'docs/architecture/idempotency-keys.md',
      'docs/architecture/offline-finding-arbitration.md',
      'docs/evaluation/journey-wise-offline.md',
      'docs/examples/workflow-adversarial-v1.json',
      'docs/examples/workflow-architecture-roadmap-v1.json',
      'docs/examples/workflow-balanced-v1.json',
      'docs/examples/workflow-incremental-v1.json',
      'schemas/specialists/agent-journey-wise.v1.json',
    ];
    const example = 'example result\n';
    mkdirSync(target, { recursive: true });
    const packageManager = JSON.parse(
      readFileSync(join(root, 'package.json'), 'utf8'),
    ).packageManager;
    writeFileSync(
      join(workspace, 'package.json'),
      JSON.stringify({ name: 'review-cache-regression', private: true, packageManager }),
    );
    writeFileSync(join(workspace, 'pnpm-workspace.yaml'), "packages:\n  - 'packages/*'\n");
    writeFileSync(join(workspace, '.gitignore'), '.turbo/\n');
    copyFileSync(join(root, 'pnpm-lock.yaml'), join(workspace, 'pnpm-lock.yaml'));
    copyFileSync(join(root, 'turbo.json'), join(workspace, 'turbo.json'));
    writeFileSync(
      join(target, 'package.json'),
      JSON.stringify({ name: '@ctr/review', scripts: { test: 'node probe.mjs' } }),
    );
    writeFileSync(
      join(target, 'probe.mjs'),
      `import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
for (const input of ${JSON.stringify(inputs)}) {
  assert.equal(readFileSync('../../' + input, 'utf8'), ${JSON.stringify(example)}, input);
}
`,
    );
    for (const input of inputs) {
      const path = join(workspace, input);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, example);
    }
    const init = spawnSync('git', ['init', '--quiet'], { cwd: workspace, encoding: 'utf8' });
    assert.equal(init.status, 0, childMessage('fixture git initialization must succeed', init));
    const add = spawnSync('git', ['add', '.'], { cwd: workspace, encoding: 'utf8' });
    assert.equal(add.status, 0, childMessage('fixture files must be tracked', add));
    const args = ['--cache=local:rw'];
    const first = runTurbo(workspace, {}, args, '@ctr/review');
    assert.equal(first.status, 0, childMessage('first review test must pass', first));
    const warm = runTurbo(workspace, {}, args, '@ctr/review');
    assert.equal(warm.status, 0, childMessage('unchanged review test must pass', warm));
    assert.match(
      warm.stdout,
      /cache hit/,
      childMessage('unchanged review test must use cache', warm),
    );
    for (const input of inputs) {
      const path = join(workspace, input);
      writeFileSync(path, 'edited example result\n');
      const changed = runTurbo(workspace, {}, args, '@ctr/review');
      assert.match(changed.stdout, /cache miss/, childMessage(`${input} must miss cache`, changed));
      assert.equal(changed.status, 1, childMessage(`edited ${input} must fail`, changed));
      assert.ok(
        changed.stdout.includes(`AssertionError [ERR_ASSERTION]: ${input}`),
        childMessage(`probe must read ${input}`, changed),
      );
      writeFileSync(path, example);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('editing the Balanced workflow example invalidates the cached review test result', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'ctr-turbo-review-balanced-workflow-'));
  try {
    const target = join(workspace, 'packages/review');
    const example = 'docs/examples/workflow-balanced-v1.json';
    mkdirSync(target, { recursive: true });
    mkdirSync(dirname(join(workspace, example)), { recursive: true });
    const { packageManager } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    writeFileSync(
      join(workspace, 'package.json'),
      JSON.stringify({
        name: 'review-balanced-workflow-cache-regression',
        private: true,
        packageManager,
      }),
    );
    writeFileSync(join(workspace, 'pnpm-workspace.yaml'), "packages:\n  - 'packages/*'\n");
    writeFileSync(join(workspace, '.gitignore'), '.turbo/\n');
    for (const file of ['pnpm-lock.yaml', 'turbo.json', example]) {
      copyFileSync(join(root, file), join(workspace, file));
    }
    writeFileSync(
      join(target, 'package.json'),
      JSON.stringify({ name: '@ctr/review', scripts: { test: 'node probe.mjs' } }),
    );
    writeFileSync(
      join(target, 'probe.mjs'),
      `import { readFileSync } from 'node:fs';
const document = JSON.parse(readFileSync(new URL('../../${example}', import.meta.url), 'utf8'));
const verify = document.nodes.find((node) => node.id === 'verify');
if (!verify || verify.config?.context !== 'continued') {
  process.exit(1);
}
`,
    );
    for (const args of [
      ['init', '--quiet'],
      ['add', '.'],
    ]) {
      const result = spawnSync('git', args, { cwd: workspace, encoding: 'utf8' });
      assert.equal(result.status, 0, childMessage('fixture Git setup must succeed', result));
    }

    function expectCacheStatus(expected, context, status = 0) {
      const result = runTurbo(workspace, {}, ['--cache=local:rw'], '@ctr/review');
      assert.equal(result.status, status, childMessage(context, result));
      assert.match(result.stdout, expected, childMessage(context, result));
    }
    expectCacheStatus(/cache miss/, 'the initial review test cache is empty');
    expectCacheStatus(/cache hit/, 'the review test cache is warm before editing');

    const examplePath = join(workspace, example);
    const original = readFileSync(examplePath, 'utf8');
    const brokenContext = JSON.parse(original);
    brokenContext.nodes.find((node) => node.id === 'verify').config.context = 'fresh';
    writeFileSync(examplePath, JSON.stringify(brokenContext, null, 2));
    expectCacheStatus(/cache miss/, `invalid verify context in ${example} must rerun and fail`, 1);

    writeFileSync(examplePath, '{invalid json');
    expectCacheStatus(/cache miss/, `invalid JSON in ${example} must rerun and fail`, 1);

    writeFileSync(examplePath, original);
    expectCacheStatus(/cache hit/, `restored ${example} should reuse the passing cache`);

    writeFileSync(examplePath, original + '\n');
    expectCacheStatus(/cache miss/, `editing ${example} invalidates the review test cache`);
    expectCacheStatus(/cache hit/, `the review test cache is warm after editing ${example}`);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('core tests track both the ArchGuard rubric and RaceWatch manifest', () => {
  const { tasks } = JSON.parse(readFileSync(join(root, 'turbo.json'), 'utf8'));
  const { inputs } = tasks['@ctr/core#test'];
  for (const document of ['archguard-review-rubric.md', 'racewatch-manifest-example.md']) {
    assert.ok(inputs.includes(`$TURBO_ROOT$/docs/architecture/${document}`), document);
  }
});

test('editing specialist manifest and external core documentation invalidates the cached core test result', async (t) => {
  const workspace = mkdtempSync(join(tmpdir(), 'ctr-turbo-manifest-docs-'));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const target = join(workspace, 'packages/core');
  const requiredGuides = [
    'docs/architecture/agent-manifest-conformance.md',
    'docs/architecture/pipeline-guard-ci-evidence.md',
    'docs/architecture/specialist-eligibility.md',
    'docs/architecture/specialist-inventory.md',
    'docs/operations/register-specialists.md',
    'schemas/specialists/agent-race-watch.v1.json',
  ];
  const checkedDocuments = [
    {
      path: 'docs/architecture/archguard-review-rubric.md',
      expected: '"dependency-violation"',
      broken: '"BROKEN"',
    },
    ...[
      'docs/architecture/frontendforge-manifest-example.md',
      'docs/architecture/journeywise-manifest-example.md',
      'docs/architecture/localeguard-manifest-example.md',
      'docs/architecture/perflens-manifest-example.md',
      'docs/architecture/pipelineguard-manifest-example.md',
      'docs/architecture/racewatch-manifest-example.md',
      'docs/architecture/resilienceguard-manifest-example.md',
      'docs/architecture/signalwatch-manifest-example.md',
    ].map((path) => ({
      path,
      expected: '"schemaVersion": 1',
      broken: '"schemaVersion": 2',
    })),
  ];
  const documents = [
    ...requiredGuides,
    'docs/examples/cleancode-manifest-v1.json',
    'docs/architecture/accessfirst-manifest-example.md',
    'docs/architecture/datasteward-manifest-example.md',
    'docs/architecture/docsmith-manifest-example.md',
    'docs/architecture/trustkeeper-manifest-example.md',
    ...checkedDocuments.map(({ path }) => path),
  ];
  mkdirSync(target, { recursive: true });
  const { packageManager } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  writeFileSync(
    join(workspace, 'package.json'),
    JSON.stringify({ name: 'core-examples-cache-regression', private: true, packageManager }),
  );
  writeFileSync(join(workspace, 'pnpm-workspace.yaml'), "packages:\n  - 'packages/*'\n");
  writeFileSync(join(workspace, '.gitignore'), '.turbo/\n');
  for (const file of ['pnpm-lock.yaml', 'turbo.json', ...documents]) {
    const path = join(workspace, file);
    mkdirSync(dirname(path), { recursive: true });
    copyFileSync(join(root, file), path);
  }
  writeFileSync(
    join(target, 'package.json'),
    JSON.stringify({ name: '@ctr/core', scripts: { test: 'node probe.mjs' } }),
  );
  writeFileSync(
    join(target, 'probe.mjs'),
    `import { readFileSync } from 'node:fs';
for (const path of ${JSON.stringify(requiredGuides)}) {
  readFileSync(new URL('../../' + path, import.meta.url));
}
for (const { path, expected } of ${JSON.stringify(checkedDocuments)}) {
  const document = readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
  if (!document.includes(expected)) process.exit(1);
}
`,
  );
  for (const args of [
    ['init', '--quiet'],
    ['add', '.'],
  ]) {
    const result = spawnSync('git', args, { cwd: workspace, encoding: 'utf8' });
    assert.equal(result.status, 0, childMessage('fixture Git setup must succeed', result));
  }

  function expectCacheStatus(expected, step, status = 0) {
    const result = runTurbo(workspace, {}, ['--cache=local:rw'], '@ctr/core');
    assert.equal(result.status, status, childMessage(step, result));
    assert.match(result.stdout, expected, childMessage(step, result));
  }

  expectCacheStatus(/cache miss/, 'initial core test run');
  expectCacheStatus(/cache hit/, 'unchanged documentation');

  for (const file of [...requiredGuides, ...checkedDocuments.map(({ path }) => path)]) {
    await t.test(`missing ${file}`, (step) => {
      const path = join(workspace, file);
      step.after(() => copyFileSync(join(root, file), path));
      unlinkSync(path);
      expectCacheStatus(/cache miss/, `removing ${file} must rerun and fail`, 1);
      copyFileSync(join(root, file), path);
      expectCacheStatus(/cache hit/, `restoring ${file} reuses the passing result`);
    });
  }

  for (const document of documents) {
    await t.test(document, (step) => {
      const path = join(workspace, document);
      const original = readFileSync(path, 'utf8');
      step.after(() => writeFileSync(path, original));
      writeFileSync(path, `${original}\n`);
      expectCacheStatus(/cache miss/, `editing ${document} must invalidate the cached result`);
      expectCacheStatus(/cache hit/, `leaving ${document} unchanged must reuse the cached result`);
    });
  }

  expectCacheStatus(/cache hit/, 'restored documents are cached');
  for (const { path: relativePath, expected, broken } of checkedDocuments) {
    await t.test(`invalid ${relativePath}`, (step) => {
      const path = join(workspace, relativePath);
      const document = readFileSync(path, 'utf8');
      step.after(() => writeFileSync(path, document));
      writeFileSync(path, document.replaceAll(expected, broken));
      expectCacheStatus(/cache miss/, `invalid ${relativePath} must rerun and fail`, 1);
      writeFileSync(path, document);
      expectCacheStatus(/cache hit/, `restored ${relativePath}`);
    });
  }
});

for (const exampleName of ['fast', 'custom']) {
  test(`editing the ${exampleName} workflow example invalidates the cached core test result`, () => {
    const workspace = mkdtempSync(join(tmpdir(), 'ctr-turbo-core-fast-workflow-'));
    try {
      const target = join(workspace, 'packages/core');
      const example = `docs/examples/workflow-${exampleName}-v1.json`;
      mkdirSync(target, { recursive: true });
      mkdirSync(dirname(join(workspace, example)), { recursive: true });
      const { packageManager } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
      writeFileSync(
        join(workspace, 'package.json'),
        JSON.stringify({
          name: 'core-fast-workflow-cache-regression',
          private: true,
          packageManager,
        }),
      );
      writeFileSync(join(workspace, 'pnpm-workspace.yaml'), "packages:\n  - 'packages/*'\n");
      writeFileSync(join(workspace, '.gitignore'), '.turbo/\n');
      for (const file of ['pnpm-lock.yaml', 'turbo.json', example]) {
        copyFileSync(join(root, file), join(workspace, file));
      }
      writeFileSync(
        join(target, 'package.json'),
        JSON.stringify({ name: '@ctr/core', scripts: { test: 'node probe.mjs' } }),
      );
      writeFileSync(
        join(target, 'probe.mjs'),
        `import { readFileSync } from 'node:fs';
const document = JSON.parse(readFileSync(new URL('../../${example}', import.meta.url), 'utf8'));
const specialist = document.nodes.find((node) => node.type === 'specialist_agent');
if (${JSON.stringify(exampleName)} === 'fast' && (!specialist || !Number.isInteger(specialist.config.timeoutMs) || specialist.config.timeoutMs < 1)) {
  process.exit(1);
}
`,
      );
      for (const args of [
        ['init', '--quiet'],
        ['add', '.'],
      ]) {
        const result = spawnSync('git', args, { cwd: workspace, encoding: 'utf8' });
        assert.equal(result.status, 0, childMessage('fixture Git setup must succeed', result));
      }

      function expectCacheStatus(expected, context, status = 0) {
        const result = runTurbo(workspace, {}, ['--cache=local:rw'], '@ctr/core');
        assert.equal(result.status, status, childMessage(context, result));
        assert.match(result.stdout, expected, childMessage(context, result));
      }
      expectCacheStatus(/cache miss/, 'the initial core test cache is empty');
      expectCacheStatus(/cache hit/, 'the core test cache is warm before editing');

      const examplePath = join(workspace, example);
      const original = readFileSync(examplePath, 'utf8');
      const broken =
        exampleName === 'fast'
          ? original.replace('"timeoutMs": 30000', '"timeoutMs": 0')
          : '{ invalid JSON';
      assert.notEqual(broken, original);
      writeFileSync(examplePath, broken);
      expectCacheStatus(/cache miss/, `invalid ${example} must rerun and fail`, 1);

      writeFileSync(examplePath, original);
      expectCacheStatus(/cache hit/, `restored ${example} should reuse the passing cache`);

      writeFileSync(examplePath, original + '\n');
      expectCacheStatus(/cache miss/, `editing ${example} invalidates the core test cache`);
      expectCacheStatus(/cache hit/, `the core test cache is warm after editing ${example}`);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });
}

test('editing the comprehensive workflow example invalidates the cached core test result', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'ctr-turbo-core-comprehensive-workflow-'));
  try {
    const target = join(workspace, 'packages/core');
    const example = 'docs/examples/workflow-comprehensive-v1.json';
    mkdirSync(target, { recursive: true });
    mkdirSync(dirname(join(workspace, example)), { recursive: true });
    const { packageManager } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    writeFileSync(
      join(workspace, 'package.json'),
      JSON.stringify({
        name: 'core-comprehensive-workflow-cache-regression',
        private: true,
        packageManager,
      }),
    );
    writeFileSync(join(workspace, 'pnpm-workspace.yaml'), "packages:\n  - 'packages/*'\n");
    writeFileSync(join(workspace, '.gitignore'), '.turbo/\n');
    for (const file of ['pnpm-lock.yaml', 'turbo.json', example]) {
      copyFileSync(join(root, file), join(workspace, file));
    }
    writeFileSync(
      join(target, 'package.json'),
      JSON.stringify({ name: '@ctr/core', scripts: { test: 'node probe.mjs' } }),
    );
    writeFileSync(
      join(target, 'probe.mjs'),
      `import { readFileSync } from 'node:fs';
JSON.parse(readFileSync(new URL('../../${example}', import.meta.url), 'utf8'));
`,
    );
    for (const args of [
      ['init', '--quiet'],
      ['add', '.'],
    ]) {
      const result = spawnSync('git', args, { cwd: workspace, encoding: 'utf8' });
      assert.equal(result.status, 0, childMessage('fixture Git setup must succeed', result));
    }
    function expectCacheStatus(expected, context, status = 0) {
      const result = runTurbo(workspace, {}, ['--cache=local:rw'], '@ctr/core');
      assert.equal(result.status, status, childMessage(context, result));
      assert.match(result.stdout, expected, childMessage(context, result));
    }
    expectCacheStatus(/cache miss/, 'the initial core test cache is empty');
    expectCacheStatus(/cache hit/, 'the core test cache is warm before editing');
    const examplePath = join(workspace, example);
    const original = readFileSync(examplePath, 'utf8');
    writeFileSync(examplePath, '{invalid json');
    expectCacheStatus(/cache miss/, 'invalid comprehensive example must rerun and fail', 1);
    writeFileSync(examplePath, original);
    expectCacheStatus(/cache hit/, 'restored comprehensive example reuses the passing cache');
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('model registry guidance and fixture edits invalidate the warm test cache', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'ctr-turbo-registry-guidance-'));
  try {
    const target = join(workspace, 'packages/model-registry');
    const guide = 'docs/architecture/model-probe-receipts.md';
    const fixtures = [
      ['docs/examples/workflow-independent-dual-v1.json', 'verifier'],
      ['docs/examples/workflow-triple-consensus-v1.json', 'third'],
    ];
    mkdirSync(target, { recursive: true });
    const { packageManager } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    writeFileSync(
      join(workspace, 'package.json'),
      JSON.stringify({ name: 'cache-regression', private: true, packageManager }),
    );
    writeFileSync(join(workspace, 'pnpm-workspace.yaml'), "packages:\n  - 'packages/*'\n");
    writeFileSync(join(workspace, '.gitignore'), '.turbo/\n');
    for (const file of ['pnpm-lock.yaml', 'turbo.json', guide, ...fixtures.map(([path]) => path)]) {
      mkdirSync(dirname(join(workspace, file)), { recursive: true });
      copyFileSync(join(root, file), join(workspace, file));
    }
    writeFileSync(
      join(target, 'package.json'),
      JSON.stringify({ name: '@ctr/model-registry', scripts: { test: 'node --version' } }),
    );
    writeFileSync(join(target, 'example.txt'), 'original');
    for (const args of [
      ['init', '--quiet'],
      ['add', '.'],
    ]) {
      const result = spawnSync('git', args, { cwd: workspace, encoding: 'utf8' });
      assert.equal(result.status, 0, childMessage('fixture Git setup must succeed', result));
    }
    function run(expected) {
      const result = runTurbo(workspace, {}, ['--cache=local:rw'], '@ctr/model-registry');
      assert.equal(result.status, 0, childMessage('registry test task must complete', result));
      assert.match(result.stdout, expected, childMessage('registry test cache status', result));
    }
    run(/cache miss/);
    run(/cache hit/);
    writeFileSync(
      join(workspace, guide),
      readFileSync(join(workspace, guide), 'utf8') + '\nEdited guidance.\n',
    );
    run(/cache miss/);
    run(/cache hit/);
    for (const [fixture, tier] of fixtures) {
      const path = join(workspace, fixture);
      const graph = JSON.parse(readFileSync(path, 'utf8'));
      graph.nodes.find((node) => node.id === tier).dependsOn = ['deep'];
      writeFileSync(path, JSON.stringify(graph));
      run(/cache miss/);
      run(/cache hit/);
    }
    writeFileSync(join(target, 'example.txt'), 'changed');
    run(/cache miss/);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('both GitHub App documents and package files invalidate the warm test cache', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'ctr-turbo-github-app-'));
  try {
    const packageDirectory = 'packages/github-app';
    const documents = [
      'docs/architecture/feedback-signals.md',
      'docs/marketplace/planner-permissions-draft.md',
    ];
    mkdirSync(join(workspace, packageDirectory), { recursive: true });
    const { tasks } = JSON.parse(readFileSync(join(root, 'turbo.json'), 'utf8'));
    assert.deepEqual(tasks['@ctr/github-app#test'].dependsOn, ['^build']);
    const { packageManager } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    writeFileSync(
      join(workspace, 'package.json'),
      JSON.stringify({ name: 'github-app-cache-regression', private: true, packageManager }),
    );
    writeFileSync(join(workspace, 'pnpm-workspace.yaml'), "packages:\n  - 'packages/*'\n");
    writeFileSync(join(workspace, '.gitignore'), '.turbo/\n');
    for (const file of ['pnpm-lock.yaml', 'turbo.json', ...documents]) {
      mkdirSync(dirname(join(workspace, file)), { recursive: true });
      copyFileSync(join(root, file), join(workspace, file));
    }
    writeFileSync(
      join(workspace, packageDirectory, 'package.json'),
      JSON.stringify({ name: '@ctr/github-app', scripts: { test: 'node --version' } }),
    );
    writeFileSync(join(workspace, packageDirectory, 'source.txt'), 'original\n');
    for (const args of [
      ['init', '--quiet'],
      ['add', '.'],
    ]) {
      const result = spawnSync('git', args, { cwd: workspace, encoding: 'utf8' });
      assert.equal(result.status, 0, childMessage('fixture Git setup must succeed', result));
    }
    function expectCacheStatus(expected, message) {
      const result = runTurbo(workspace, {}, ['--cache=local:rw'], '@ctr/github-app');
      assert.equal(result.status, 0, childMessage('GitHub App test task must complete', result));
      assert.match(result.stdout, expected, childMessage(message, result));
    }
    expectCacheStatus(/cache miss/, 'the initial GitHub App test run has an empty cache');
    for (const input of [
      ...documents,
      `${packageDirectory}/source.txt`,
      `${packageDirectory}/package.json`,
    ]) {
      expectCacheStatus(/cache hit/, `the cache is warm before editing ${input}`);
      const file = join(workspace, input);
      writeFileSync(file, readFileSync(file, 'utf8') + '\n');
      expectCacheStatus(/cache miss/, `editing ${input} invalidates the cache`);
    }
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('API test recreates an external diagnostic artifact on identical Turbo runs', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ctr-turbo-artifact-'));
  try {
    const workspace = join(directory, 'workspace');
    const target = join(workspace, 'apps/api');
    mkdirSync(target, { recursive: true });
    const packageManager = JSON.parse(
      readFileSync(join(root, 'package.json'), 'utf8'),
    ).packageManager;
    writeFileSync(
      join(workspace, 'package.json'),
      JSON.stringify({ name: 'artifact-regression', private: true, packageManager }),
    );
    writeFileSync(join(workspace, 'pnpm-workspace.yaml'), "packages:\n  - 'apps/*'\n");
    writeFileSync(join(workspace, '.gitignore'), '.turbo/\n');
    const gitInit = spawnSync('git', ['init', '--quiet'], { cwd: workspace, encoding: 'utf8' });
    assert.equal(
      gitInit.status,
      0,
      childMessage('fixture git initialization must succeed', gitInit),
    );
    copyFileSync(join(root, 'pnpm-lock.yaml'), join(workspace, 'pnpm-lock.yaml'));
    copyFileSync(join(root, 'turbo.json'), join(workspace, 'turbo.json'));
    writeFileSync(
      join(target, 'package.json'),
      JSON.stringify({ name: '@ctr/api', scripts: { test: 'node probe.mjs' } }),
    );
    writeFileSync(
      join(target, 'probe.mjs'),
      `
      import { writeFileSync } from 'node:fs';
      writeFileSync(process.env.CTR_REFERENCE_DIAGNOSTIC_FILE + '.direct.json', 'fresh checkpoint');
    `,
    );
    const prefix = join(directory, 'reference');
    const artifact = `${prefix}.direct.json`;
    const inputs = { CTR_REFERENCE_DIAGNOSTIC_FILE: prefix };
    const first = runTurbo(workspace, inputs, [], '@ctr/api');
    assert.equal(first.status, 0, childMessage('first API test must execute', first));
    assert.equal(readFileSync(artifact, 'utf8'), 'fresh checkpoint');
    unlinkSync(artifact);
    const second = runTurbo(workspace, inputs, [], '@ctr/api');
    assert.equal(second.status, 0, childMessage('second API test must execute', second));
    assert.ok(
      existsSync(artifact),
      childMessage('second API test must recreate the artifact', second),
    );
    assert.equal(readFileSync(artifact, 'utf8'), 'fresh checkpoint');
    assert.match(second.stdout, /cache bypass, force executing/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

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

test('evidence test cache tracks baseline corpus edits and deletions', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'ctr-turbo-evidence-corpus-'));
  try {
    const target = join(workspace, 'packages/evidence');
    const fixture = 'fixtures/evaluation/locale-guard-baseline-v1/checkout-corrected.json';
    const resilience = 'fixtures/evaluation/resilience-guard-baseline-v1/corpus.json';
    const apiShield = 'fixtures/evaluation/api-shield-baseline-v1/corpus.json';
    const specTrace = 'fixtures/evaluation/spec-trace-baseline-v1/feature-links-dropped.json';
    const accessFirst = 'fixtures/evaluation/access-first-baseline-v1/corpus.json';
    const pipeline = 'fixtures/evaluation/pipeline-guard-baseline-v1/docker-seeded.json';
    const testPilot = 'fixtures/evaluation/test-pilot-baseline-v1/corpus.json';
    const dbtExposure = 'fixtures/evaluation/dbt-exposure-label-corpus-v1/corpus.json';
    const licenseObservation = 'fixtures/evaluation/license-observation-corpus-v1/corpus.json';
    const invariantShard = 'fixtures/evaluation/invariant-shard-corpus-v1/corpus.json';
    const repeatedQueryLimit = 'fixtures/evaluation/repeated-query-limit-corpus-v1/corpus.json';
    const fixtures = [
      fixture,
      resilience,
      apiShield,
      specTrace,
      accessFirst,
      pipeline,
      testPilot,
      dbtExposure,
      licenseObservation,
      invariantShard,
      repeatedQueryLimit,
    ];
    for (const file of fixtures) {
      mkdirSync(dirname(join(workspace, file)), { recursive: true });
    }
    mkdirSync(target, { recursive: true });
    const { packageManager } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    writeFileSync(
      join(workspace, 'package.json'),
      JSON.stringify({ private: true, packageManager }),
    );
    writeFileSync(join(workspace, 'pnpm-workspace.yaml'), "packages:\n  - 'packages/*'\n");
    writeFileSync(join(workspace, '.gitignore'), '.turbo/\n');
    for (const file of ['pnpm-lock.yaml', 'turbo.json', ...fixtures]) {
      copyFileSync(join(root, file), join(workspace, file));
    }
    writeFileSync(
      join(target, 'package.json'),
      JSON.stringify({ name: '@ctr/evidence', scripts: { test: 'node probe.mjs' } }),
    );
    writeFileSync(
      join(target, 'probe.mjs'),
      `import { readFileSync } from 'node:fs';\nfor (const fixture of ${JSON.stringify(fixtures)}) {\n  JSON.parse(readFileSync(new URL('../../' + fixture, import.meta.url), 'utf8'));\n}\n`,
    );
    for (const args of [
      ['init', '--quiet'],
      ['add', '.'],
    ]) {
      const result = spawnSync('git', args, { cwd: workspace, encoding: 'utf8' });
      assert.equal(result.status, 0, childMessage('fixture Git setup must succeed', result));
    }
    function run(expected, status = 0) {
      const result = runTurbo(workspace, {}, ['--cache=local:rw'], '@ctr/evidence');
      assert.equal(result.status, status, childMessage('evidence test task', result));
      assert.match(result.stdout, expected, childMessage('evidence test cache status', result));
    }
    const path = join(workspace, fixture);
    const original = readFileSync(path, 'utf8');
    run(/cache miss/);
    run(/cache hit/);
    unlinkSync(path);
    run(/cache miss/, 1);
    writeFileSync(path, original);
    run(/cache hit/);
    writeFileSync(path, original + '\n');
    run(/cache miss/);
    run(/cache hit/);

    const resiliencePath = join(workspace, resilience);
    const resilienceCorpus = JSON.parse(readFileSync(resiliencePath, 'utf8'));
    const resilienceLabel = resilienceCorpus.cases.find((item) => item.id === 'new-terminal')
      .expected[0];
    resilienceLabel.sources[0].line++;
    writeFileSync(resiliencePath, JSON.stringify(resilienceCorpus));
    run(/cache miss/);
    run(/cache hit/);
    unlinkSync(resiliencePath);
    run(/cache miss/, 1);
    copyFileSync(join(root, resilience), resiliencePath);
    run(/cache hit/);

    const apiShieldPath = join(workspace, apiShield);
    const apiShieldCorpus = JSON.parse(readFileSync(apiShieldPath, 'utf8'));
    const apiShieldLabel = apiShieldCorpus.cases.find(
      (item) => item.id === 'seeded-removed-post-retains-get',
    ).expected[0];
    apiShieldLabel.method = 'get';
    writeFileSync(apiShieldPath, JSON.stringify(apiShieldCorpus));
    run(/cache miss/);
    run(/cache hit/);
    unlinkSync(apiShieldPath);
    run(/cache miss/, 1);
    copyFileSync(join(root, apiShield), apiShieldPath);

    const accessFirstPath = join(workspace, accessFirst);
    const accessFirstCorpus = JSON.parse(readFileSync(accessFirstPath, 'utf8'));
    const accessFirstLabel = accessFirstCorpus.cases.find((item) => item.id === 'seeded-aria-name')
      .expected[0];
    accessFirstLabel.location.line++;
    writeFileSync(accessFirstPath, JSON.stringify(accessFirstCorpus));
    run(/cache miss/);
    run(/cache hit/);
    unlinkSync(accessFirstPath);
    run(/cache miss/, 1);
    copyFileSync(join(root, accessFirst), accessFirstPath);
    run(/cache hit/);

    const pipelinePath = join(workspace, pipeline);
    const pipelineCorpus = readFileSync(pipelinePath, 'utf8');
    writeFileSync(pipelinePath, pipelineCorpus + '\n');
    run(/cache miss/);
    run(/cache hit/);
    unlinkSync(pipelinePath);
    run(/cache miss/, 1);
    copyFileSync(join(root, pipeline), pipelinePath);
    run(/cache hit/);

    const testPilotPath = join(workspace, testPilot);
    const testPilotCorpus = JSON.parse(readFileSync(testPilotPath, 'utf8'));
    testPilotCorpus.cases[0].expected.memberships[0].line++;
    writeFileSync(testPilotPath, JSON.stringify(testPilotCorpus));
    run(/cache miss/);
    run(/cache hit/);
    unlinkSync(testPilotPath);
    run(/cache miss/, 1);
    copyFileSync(join(root, testPilot), testPilotPath);

    const repeatedQueryLimitPath = join(workspace, repeatedQueryLimit);
    const repeatedQueryLimitCorpus = JSON.parse(readFileSync(repeatedQueryLimitPath, 'utf8'));
    repeatedQueryLimitCorpus.cases[0].expected[0].line++;
    writeFileSync(repeatedQueryLimitPath, JSON.stringify(repeatedQueryLimitCorpus));
    run(/cache miss/);
    run(/cache hit/);
    unlinkSync(repeatedQueryLimitPath);
    run(/cache miss/, 1);
    copyFileSync(join(root, repeatedQueryLimit), repeatedQueryLimitPath);
    run(/cache hit/);

    const licenseObservationPath = join(workspace, licenseObservation);
    const licenseObservationCorpus = JSON.parse(readFileSync(licenseObservationPath, 'utf8'));
    licenseObservationCorpus.cases[0].expected[0].packageVersion += '.cache-test';
    writeFileSync(licenseObservationPath, JSON.stringify(licenseObservationCorpus));
    run(/cache miss/);
    run(/cache hit/);
    unlinkSync(licenseObservationPath);
    run(/cache miss/, 1);
    copyFileSync(join(root, licenseObservation), licenseObservationPath);

    const invariantShardPath = join(workspace, invariantShard);
    const invariantShardCorpus = JSON.parse(readFileSync(invariantShardPath, 'utf8'));
    invariantShardCorpus.invariants[0].cases[0].expectedPromotion = false;
    writeFileSync(invariantShardPath, JSON.stringify(invariantShardCorpus));
    run(/cache miss/);
    run(/cache hit/);
    unlinkSync(invariantShardPath);
    run(/cache miss/, 1);
    copyFileSync(join(root, invariantShard), invariantShardPath);
    run(/cache hit/);

    const specTracePath = join(workspace, specTrace);
    const specTraceOriginal = readFileSync(specTracePath, 'utf8');
    run(/cache hit/);
    writeFileSync(specTracePath, specTraceOriginal + '\n');
    run(/cache miss/);
    run(/cache hit/);
    unlinkSync(specTracePath);
    run(/cache miss/, 1);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('planner test cache tracks the scoping corpus edit and deletion', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'ctr-turbo-planner-corpus-'));
  try {
    const target = join(workspace, 'packages/planner');
    const corpus = 'fixtures/evaluation/scoping-v1/corpus.json';
    mkdirSync(target, { recursive: true });
    mkdirSync(dirname(join(workspace, corpus)), { recursive: true });
    const { packageManager } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    writeFileSync(
      join(workspace, 'package.json'),
      JSON.stringify({ private: true, packageManager }),
    );
    writeFileSync(join(workspace, 'pnpm-workspace.yaml'), "packages:\n  - 'packages/*'\n");
    writeFileSync(join(workspace, '.gitignore'), '.turbo/\n');
    for (const file of ['pnpm-lock.yaml', 'turbo.json', corpus]) {
      copyFileSync(join(root, file), join(workspace, file));
    }
    writeFileSync(
      join(target, 'package.json'),
      JSON.stringify({ name: '@ctr/planner', scripts: { test: 'node probe.mjs' } }),
    );
    writeFileSync(
      join(target, 'probe.mjs'),
      `import { readFileSync } from 'node:fs';\nJSON.parse(readFileSync(new URL('../../${corpus}', import.meta.url), 'utf8'));\n`,
    );
    for (const args of [
      ['init', '--quiet'],
      ['add', '.'],
    ]) {
      const result = spawnSync('git', args, { cwd: workspace, encoding: 'utf8' });
      assert.equal(result.status, 0, childMessage('fixture Git setup must succeed', result));
    }
    function run(expected, status = 0) {
      const result = runTurbo(workspace, {}, ['--cache=local:rw'], '@ctr/planner');
      assert.equal(result.status, status, childMessage('planner test task', result));
      assert.match(result.stdout, expected, childMessage('planner test cache status', result));
    }
    const path = join(workspace, corpus);
    const original = readFileSync(path, 'utf8');
    run(/cache miss/);
    run(/cache hit/);
    writeFileSync(path, original + '\n');
    run(/cache miss/);
    run(/cache hit/);
    unlinkSync(path);
    run(/cache miss/, 1);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});
