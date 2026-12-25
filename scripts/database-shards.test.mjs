// Source selection and synthetic CLI evidence only: never execute repository DB tests here.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { OwnedSequencer, ServiceSequencer } from '../packages/db/duration-sequencer.ts';
import ownedDurations from '../packages/db/owned-durations.json' with { type: 'json' };
import durations from '../packages/db/service-durations.json' with { type: 'json' };

const script = fileURLToPath(import.meta.url);
const repository = resolve(dirname(script), '..');
const database = join(repository, 'packages/db');
const require = createRequire(import.meta.url);
const vitestPackage = require.resolve('vitest/package.json');
const vitestRoot = dirname(vitestPackage);
const vitestCLI = join(vitestRoot, 'vitest.mjs');
const vitestAPI = import.meta.resolve('vitest');

// A new suite stays in core unless its owned coverage is independently reviewed.
const coreExclusions = [
  'test/admitted-capture-reader.test.ts',
  'test/agent-manifest-binding.test.ts',
  'test/agent-manifest-canonical.test.ts',
  'test/billing-cleanup.test.ts',
  'test/change-area-store.test.ts',
  'test/claim-isolation.test.ts',
  'test/database-boundary.test.ts',
  'test/disposable-postgres-diagnostics.test.ts',
  'test/disposable-postgres-observation.test.ts',
  'test/fixture-controller-stages.test.ts',
  'test/fixture-shutdown-protocol.test.ts',
  'test/fixture-supervisor-initialization.test.ts',
  'test/fixture-supervisor-lifecycle.test.ts',
  'test/fixture-supervisor-pool.test.ts',
  'test/fixture-watchdog-lifecycle.test.ts',
  'test/ingress-observer.test.ts',
  'test/inverse-cleanup-diagnostics.test.ts',
  'test/inverse-diagnostics.test.ts',
  'test/migrate-args.test.ts',
  'test/migration-fixture-cleanup.test.ts',
  'test/migration-fixture-errors.test.ts',
  'test/mock-agent-binding.test.ts',
  'test/mock-agent-catalog.test.ts',
  'test/model-pool-validation.test.ts',
  'test/normalized-findings.test.ts',
  'test/open-pr-head-recovery.test.ts',
  'test/payment-events.test.ts',
  'test/planner-command-candidate.test.ts',
  'test/processing-keys.test.ts',
  'test/register-specialists.test.ts',
  'test/replay-diagnostics.test.ts',
  'test/spend-caps.test.ts',
  'test/trial-entitlement-scenario.test.ts',
  'test/webhook-cleanup-diagnostics.test.ts',
  'test/workflow-handoff.test.ts',
];

// Reviewed independently of the service config so adding an exclusion requires a coverage change.
const serviceExclusions = [
  'test/admitted-capture-reader.pg.test.ts',
  'test/admitted-capture-reader.test.ts',
  'test/agent-manifest-binding.pg.test.ts',
  'test/agent-manifest-binding.test.ts',
  'test/agent-manifest-canonical.test.ts',
  'test/authorization-audit.test.ts',
  'test/base-config-binding.pg.test.ts',
  'test/billing-channel-authority.pg.test.ts',
  'test/billing-cleanup.test.ts',
  'test/billing-fixture-args.test.ts',
  'test/billing-fixture-guard.test.ts',
  'test/catalog-baseline.test.ts',
  'test/change-area-store.pg.test.ts',
  'test/change-area-store.test.ts',
  'test/change-audit.test.ts',
  'test/claim-isolation.test.ts',
  'test/commit-snapshot-store.test.ts',
  'test/credential-ownership.test.ts',
  'test/database-boundary.test.ts',
  'test/database-preflight.test.ts',
  'test/developer-review-grants.pg.test.ts',
  'test/disposable-postgres-diagnostics.test.ts',
  'test/disposable-postgres-observation.test.ts',
  'test/disposable-postgres.test.ts',
  'test/evaluation-configurations.pg.test.ts',
  'test/evaluation-store.test.ts',
  'test/evidence-artifacts.test.ts',
  'test/evidence-upload-admission.pg.test.ts',
  'test/file-analysis-store.pg.test.ts',
  'test/fixture-catalog-boundary.test.ts',
  'test/fixture-controller-stages.test.ts',
  'test/fixture-phases-postgres.test.ts',
  'test/fixture-phases.test.ts',
  'test/fixture-review-regressions.test.ts',
  'test/fixture-shutdown-protocol.test.ts',
  'test/fixture-slow-postmaster.test.ts',
  'test/fixture-supervisor-initialization.test.ts',
  'test/fixture-supervisor-lifecycle.test.ts',
  'test/fixture-supervisor-pool.test.ts',
  'test/fixture-watchdog-failure.test.ts',
  'test/fixture-watchdog-initialization.test.ts',
  'test/fixture-watchdog-lifecycle.test.ts',
  'test/fusion-group-attribution.pg.test.ts',
  'test/idempotency-audit.test.ts',
  'test/identity-migration-rollback.test.ts',
  'test/identity-session-store.test.ts',
  'test/ingress-observer.test.ts',
  'test/installation-lifecycle.test.ts',
  'test/inverse-cleanup-diagnostics.test.ts',
  'test/inverse-diagnostics.test.ts',
  'test/ledger-schema.pg.test.ts',
  'test/migrate-args.test.ts',
  'test/migration-fixture-cleanup.test.ts',
  'test/migration-fixture-errors.test.ts',
  'test/migration-fixture.test.ts',
  'test/mock-agent-binding.test.ts',
  'test/mock-agent-catalog.test.ts',
  'test/model-pool-store.test.ts',
  'test/model-pool-validation.test.ts',
  'test/model-registry.test.ts',
  'test/model-use-grants.pg.test.ts',
  'test/normalized-findings.pg.test.ts',
  'test/normalized-findings.test.ts',
  'test/open-pr-head-recovery.test.ts',
  'test/owned-fixture-pool.test.ts',
  'test/payment-event-retention.pg.test.ts',
  'test/payment-events.pg.test.ts',
  'test/payment-events.test.ts',
  'test/planner-answers.pg.test.ts',
  'test/planner-command-candidate.test.ts',
  'test/planner-interview.pg.test.ts',
  'test/planner-scope-drafts.test.ts',
  'test/planner-store.test.ts',
  'test/planning-manifest.pg.test.ts',
  'test/preset-version.acceptance.test.ts',
  'test/processing-keys.test.ts',
  'test/publication-constraints.pg.test.ts',
  'test/register-specialists.pg.test.ts',
  'test/register-specialists.test.ts',
  'test/replay-diagnostics.test.ts',
  'test/repository-inverses.test.ts',
  'test/review-execution-store.test.ts',
  'test/review-transport-store.test.ts',
  'test/review-config-store.pg.test.ts',
  'test/review-lineage-pr.pg.test.ts',
  'test/review-lineage.pg.test.ts',
  'test/routing-decision-store.pg.test.ts',
  'test/security-audit.test.ts',
  'test/shared-context-artifact-store.pg.test.ts',
  'test/shared-migration-cluster.test.ts',
  'test/snapshot-base-ref.test.ts',
  'test/snapshot-immutability.test.ts',
  'test/snapshot-migration-owner.test.ts',
  'test/spend-caps.pg.test.ts',
  'test/spend-caps.test.ts',
  'test/subscription-connector-store.pg.test.ts',
  'test/tenant-rls.test.ts',
  'test/tenant-table-matrix.pg.test.ts',
  'test/trial-entitlement-scenario.test.ts',
  'test/webhook-cleanup-diagnostics.test.ts',
  'test/webhook-inbox.test.ts',
  'test/workflow-handoff.integration.test.ts',
  'test/workflow-handoff.test.ts',
];

// Allowlist avoids even copying inherited DB/PG credentials, integration flags,
// NODE_OPTIONS preloads or provider credentials into discovery and CLI children.
function cleanEnvironment(extra = {}) {
  const env = { CI: '1', NO_COLOR: '1' };
  for (const key of ['PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'TMP', 'TEMP', 'SystemRoot']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return { ...env, ...extra };
}

async function pinnedVitest() {
  assert.equal(JSON.parse(await readFile(vitestPackage, 'utf8')).version, '5.1.2');
  assert.equal(
    createRequire(join(database, 'package.json')).resolve('vitest/node'),
    require.resolve('vitest/node'),
    'discovery and @ctr/db must resolve the same pinned Vitest',
  );
  const api = await import('vitest/node');
  assert.equal(api.version, '5.1.2');
  return api;
}

function identity(spec) {
  return JSON.stringify([spec.project.name, spec.moduleId, spec.pool]);
}

function unique(values) {
  assert.equal(new Set(values).size, values.length, 'duplicate test specification or execution');
  return [...values].sort();
}

async function selections(Sequencer, root, specs) {
  const shards = [];
  for (const index of [1, 2]) {
    const sequencer = new Sequencer({ config: { root, shard: { index, count: 2 } } });
    shards.push(await sequencer.shard([...specs]));
  }
  const ids = shards.map((shard) => unique(shard.map(identity)));
  assert.ok(
    ids.every((shard) => shard.length > 0),
    'both shards must select tests',
  );
  assert.equal(ids[0].filter((id) => ids[1].includes(id)).length, 0, 'shards overlap');
  assert.deepEqual(unique(ids.flat()), unique(specs.map(identity)), 'incomplete shard union');
  return shards;
}

async function sourceFiles(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await sourceFiles(path)));
    else if (entry.isFile() && entry.name.endsWith('.test.ts')) files.push(path);
  }
  return files.sort();
}

async function verifyPartition(
  { BaseSequencer, createVitest },
  configFile,
  source,
  exclusions,
  coreJob = false,
) {
  const excludedFiles = exclusions.map((file) => join(database, file));
  for (const file of excludedFiles) {
    assert.ok(source.includes(file), `exclusion has no corresponding source suite: ${file}`);
  }
  const ctx = await createVitest(
    'test',
    {
      root: database,
      config: join(database, configFile),
      watch: false,
    },
    { envFile: false, envDir: false },
  );
  try {
    const Sequencer = ctx.config.sequence.sequencer;
    assert.ok(!ctx.config.sequence.shuffle, 'shuffled selection needs review');
    assert.equal(ctx.projects.length, 1, 'unexpected test projects');
    const project = ctx.projects[0];
    assert.equal(project.name, '');
    assert.equal(project.config.root, database);
    assert.equal(project.config.pool, 'forks');
    assert.deepEqual(project.config.globalSetup, [
      join(database, 'test/support/database-preflight.ts'),
    ]);
    assert.deepEqual(project.config.include, ['test/**/*.test.ts']);
    assert.deepEqual(project.config.exclude, ['**/node_modules/**', '**/.git/**', ...exclusions]);
    assert.deepEqual(ctx.config.project, []);
    for (const key of [
      'shard',
      'changed',
      'related',
      'lastFailed',
      'testNamePattern',
      'filenamePattern',
    ]) {
      assert.equal(ctx.config[key], undefined, `unexpected narrowing: ${key}`);
    }
    // Globbing does not start, collect, import or run the real test files or globalSetup.
    const specs = await ctx.globTestSpecifications();
    assert.ok(specs.length > 0, 'empty source suite');
    unique(specs.map(identity));
    assert.deepEqual(
      unique(specs.map((spec) => spec.moduleId)),
      source.filter((file) => !excludedFiles.includes(file)),
      `${configFile} discovery omits or adds source test files`,
    );
    if (coreJob) {
      console.log(
        JSON.stringify({ config: 'core', files: specs.length, delegated: exclusions.length }),
      );
      return;
    }
    const shards = await selections(Sequencer, database, specs);
    if (configFile === 'vitest.config.ts') {
      // Exercise the resolved config, including a newly discovered, untimed suite.
      // Vite bundles config classes, so compare their selections with the reviewed class.
      const newPath = 'test/__new_untimed_shard_probe__.test.ts';
      assert.equal(ownedDurations[newPath], undefined);
      assert.ok(!source.includes(join(database, newPath)));
      const untimed = { project: { name: '' }, pool: 'forks', moduleId: join(database, newPath) };
      const withNew = [...specs, untimed];
      const actual = await selections(Sequencer, database, withNew);
      const expected = await selections(OwnedSequencer, database, [...withNew].reverse());
      assert.deepEqual(
        actual.map((group) => group.map(identity)),
        expected.map((group) => group.map(identity)),
      );
      const weights = Object.values(ownedDurations);
      assert.ok(weights.length > 0, 'owned timing table must not be empty');
      assert.ok(
        weights.every((value) => Number.isSafeInteger(value) && value > 0),
        'invalid owned timing',
      );
      const loads = actual.map((group) =>
        group.reduce((total, spec) => {
          const path = spec.moduleId.slice(database.length + 1).replaceAll('\\', '/');
          return total + (ownedDurations[path] ?? 2_000);
        }, 0),
      );
      assert.ok(
        Math.abs(loads[0] + 8_000 - loads[1]) <= 2_000,
        'owned shards must balance estimated work including verification phases',
      );
      for (const index of [1, 2, 3]) {
        const config = { root: database, shard: { index, count: 3 } };
        const selected = await new Sequencer({ config }).shard([...withNew]);
        const defaults = await new BaseSequencer({ config }).shard([...withNew]);
        assert.deepEqual(
          selected.map(identity),
          defaults.map(identity),
          'other shard counts use Vitest defaults',
        );
      }
    }
    if (configFile === 'vitest.service.config.ts') {
      // Vite bundles the config, so compare its partition with the reviewed class directly.
      const expected = await selections(ServiceSequencer, database, [...specs].reverse());
      assert.deepEqual(
        shards.map((group) => group.map(identity)),
        expected.map((group) => group.map(identity)),
      );
      const loads = shards.map((group) =>
        group.reduce((total, spec) => {
          const path = spec.moduleId.slice(database.length + 1).replaceAll('\\', '/');
          return total + (durations[path] ?? 23);
        }, 0),
      );
      assert.ok(
        Math.abs(loads[0] + 22_000 - loads[1]) < 2_000,
        'service shards must balance measured work including smoke checks',
      );
      const billingFiles = ['runtime', 'safety'].map((name) =>
        join(database, `test/billing-fixtures-${name}.test.ts`),
      );
      assert.deepEqual(
        shards.map((group) => group.filter((spec) => billingFiles.includes(spec.moduleId)).length),
        [1, 1],
        'schedule the largest billing fixture suites on separate service runners',
      );
    }
    const shardedModules = new Set(shards.flat().map((spec) => spec.moduleId));
    const owned = configFile === 'vitest.config.ts';
    for (const file of serviceExclusions) {
      assert.equal(
        shardedModules.has(join(database, file)),
        owned,
        `expected ${file} only in the full owned partition`,
      );
    }
    assert.equal(
      shardedModules.has(join(database, 'test/workflow-handoff.integration.test.ts')),
      owned,
      'workflow handoff requires the owned fixture flag',
    );
    for (const fixtureFile of [
      join(database, 'test/agent-manifest-registry.test.ts'),
      join(database, 'test/database-verification.test.ts'),
      join(database, 'test/agent-manifest-rotation.test.ts'),
      join(database, 'test/billing-fixtures-cli.test.ts'),
      join(database, 'test/billing-fixtures.test.ts'),
      join(database, 'test/billing-fixtures-runtime.test.ts'),
      join(database, 'test/billing-fixtures-safety.test.ts'),
      join(database, 'test/migrations.test.ts'),
      join(database, 'test/review-telemetry-dashboard.test.ts'),
    ]) {
      assert.ok(
        shardedModules.has(fixtureFile),
        `complementary shard union omits required shared suite: ${fixtureFile}`,
      );
    }
    console.log(
      JSON.stringify({
        config: configFile,
        evidence: 'source selection only',
        files: specs.length,
        shards: shards.map((shard) => shard.length),
        overlap: 0,
      }),
    );
  } finally {
    await ctx.close();
  }
}

async function discover() {
  assert.ok(
    Object.keys(process.env).every(
      (key) => !/^(?:DATABASE|DB_|PG|CTR_.*(?:TEST|INTEGRATION))/.test(key),
    ),
    'discovery must run in its isolated environment',
  );
  const vitest = await pinnedVitest();
  const source = await sourceFiles(join(database, 'test'));
  await verifyPartition(vitest, 'vitest.config.ts', source, []);
  await verifyPartition(vitest, 'vitest.service.config.ts', source, serviceExclusions);
  for (const file of unique(coreExclusions)) {
    assert.ok(
      serviceExclusions.includes(file),
      `${file} must be covered by the required owned partition`,
    );
  }
  // This process is the isolated discovery child. Prove both the core selection
  // and that a leaked flag cannot narrow the required PostgreSQL jobs.
  process.env.CTR_DB_CORE_PARTITION = '1';
  await verifyPartition(vitest, 'vitest.config.ts', source, coreExclusions, true);
  process.env.DB_TESTS_REQUIRED = '1';
  await verifyPartition(vitest, 'vitest.config.ts', source, []);
  await verifyPartition(vitest, 'vitest.service.config.ts', source, serviceExclusions);
}

function child(args, options = {}) {
  const result = spawnSync(process.execPath, args, {
    cwd: repository,
    env: cleanEnvironment(),
    encoding: 'utf8',
    timeout: 60_000,
    maxBuffer: 2 * 1024 * 1024,
    ...options,
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null, result.stderr);
  return result;
}

if (process.argv.includes('--discover')) {
  await discover();
} else {
  test('standalone audit retains the exact package script chain', async () => {
    const rootPackage = JSON.parse(await readFile(join(repository, 'package.json'), 'utf8'));
    const dbPackage = JSON.parse(await readFile(join(database, 'package.json'), 'utf8'));
    assert.equal(
      rootPackage.scripts['idempotency:audit'],
      'pnpm --filter @ctr/db audit:idempotency',
    );
    assert.equal(
      dbPackage.scripts['audit:idempotency'],
      'vitest run test/idempotency-audit.test.ts',
    );
  });

  test('owned and service configs each discover their complete complementary partitions', () => {
    const result = child([script, '--discover']);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    console.log(result.stdout.trim());
  });

  test('pinned Vitest CLI dispatches each owned file once and retains failures', () =>
    verifyDispatch(false));
  test('pinned Vitest CLI dispatches each service file once and retains failures', () =>
    verifyDispatch(true));

  async function verifyDispatch(service) {
    await pinnedVitest();
    const Sequencer = service ? ServiceSequencer : OwnedSequencer;
    const className = service ? 'ServiceSequencer' : 'OwnedSequencer';
    const sequencerPath = join(database, 'duration-sequencer.ts');
    const imports = `import { ${className} } from ${JSON.stringify(sequencerPath)};`;
    const sequence = `sequence: { sequencer: ${className} },`;
    const temporary = await mkdtemp(join(tmpdir(), 'ctr-db-shards-'));
    try {
      const files = [
        'planner-store.test.ts',
        'beta.test.mjs',
        'with whitespace.test.mjs',
        'nested/gamma.test.mjs',
        'nested/also spaced.test.mjs',
      ];
      await mkdir(join(temporary, 'test/nested'), { recursive: true });
      await writeFile(join(temporary, 'package.json'), '{"type":"module","private":true}\n');
      const config = join(temporary, 'vitest.config.mjs');
      await writeFile(
        config,
        `${imports}
        export default { envDir: false, test: {
        ${sequence}
        environment: 'node', include: ['test/**/*.test.{mjs,ts}'], globalSetup: []
      } };\n`,
      );
      for (const [id, file] of files.entries()) {
        await writeFile(
          join(temporary, 'test', file),
          `
          import { test, expect } from ${JSON.stringify(vitestAPI)};
          import { appendFileSync } from 'node:fs';
          test('synthetic assertion ${id}', () => {
            expect(${id} + 1).toBe(${id + 1});
            appendFileSync(process.env.CTR_SHARD_MARKERS, ${JSON.stringify(`${id}\n`)});
          });\n`,
        );
      }
      const specs = files.map((file) => ({
        project: { name: '' },
        pool: 'forks',
        moduleId: join(temporary, 'test', file),
      }));
      if (!service) {
        assert.ok(
          Object.hasOwn(ownedDurations, 'test/planner-store.test.ts'),
          'synthetic dispatch needs a measured file',
        );
        assert.equal(
          ownedDurations['test/beta.test.mjs'],
          undefined,
          'synthetic dispatch needs an untimed file',
        );
      }
      const selected = await selections(Sequencer, temporary, specs);
      const executions = [];
      for (const index of [1, 2]) {
        const markers = join(temporary, `shard-${index}.log`);
        const result = child(
          [
            vitestCLI,
            'run',
            '--root',
            temporary,
            '--config',
            config,
            '--maxWorkers=2',
            `--shard=${index}/2`,
          ],
          {
            cwd: temporary,
            env: cleanEnvironment({ CTR_SHARD_MARKERS: markers }),
          },
        );
        assert.equal(result.status, 0, result.stdout + result.stderr);
        const actual = unique((await readFile(markers, 'utf8')).trim().split('\n'));
        const expected = selected[index - 1].map((spec) => String(specs.indexOf(spec))).sort();
        assert.deepEqual(actual, expected, `actual CLI dispatch differs for shard ${index}/2`);
        executions.push(actual);
      }
      assert.equal(executions[0].filter((id) => executions[1].includes(id)).length, 0);
      assert.deepEqual(
        unique(executions.flat()),
        files.map((_, id) => String(id)),
      );
      const failure = join(temporary, 'failure.test.mjs');
      const failingSource = `import { test, expect } from ${JSON.stringify(vitestAPI)};
        test('retains a synthetic failing assertion', () => expect(1).toBe(2));\n`;
      await writeFile(failure, failingSource);
      await writeFile(join(temporary, 'failure-peer.test.mjs'), failingSource);
      const failureConfig = join(temporary, 'failure.config.mjs');
      await writeFile(
        failureConfig,
        `${imports}
        export default { envDir: false, test: {
        ${sequence}
        include: ['failure*.test.mjs'], environment: 'node', globalSetup: []
      } };\n`,
      );
      const failed = child(
        [
          vitestCLI,
          'run',
          '--root',
          temporary,
          '--config',
          failureConfig,
          '--maxWorkers=2',
          '--shard=1/2',
        ],
        { cwd: temporary },
      );
      assert.notEqual(failed.status, 0, 'failing assertion must propagate a nonzero exit');
      assert.match(failed.stdout + failed.stderr, /retains a synthetic failing assertion/);
      assert.match(failed.stdout + failed.stderr, /expected 1 to be 2/);
      console.log(
        'Synthetic CLI: five files executed once across 1/2 and 2/2; assertion failure retained.',
      );
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  }
}
