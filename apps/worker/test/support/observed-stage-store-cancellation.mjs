import assert from 'node:assert/strict';
import { createHook } from 'node:async_hooks';
import process from 'node:process';
import { setImmediate } from 'node:timers';
import { observedManifest } from './observed-manifest.mjs';
import { startReviewExecutionFixture } from '../../../../packages/db/test/support/review-execution-fixture.ts';
import { createAgentManifestRegistry } from '../../../../packages/db/src/agent-manifest-registry.ts';
import { createMockAgentBinding } from '../../../../packages/db/src/mock-agent-binding.ts';
import { prepareReview } from '../../src/activities.ts';
import { createMockReviewExecutor, readMockWorkerConfiguration } from '../../src/mock-execution.ts';

const fixture = await startReviewExecutionFixture();
const files = [
  { path: 'src/unsafe.ts', content: 'export const run = (input: string) => eval(input);\n' },
];
const state = async (seed) =>
  (
    await fixture.postgres.admin.query(
      `SELECT status,decision FROM ${fixture.table('review_runs')} WHERE id=$1`,
      [seed.runId],
    )
  ).rows[0];
const rows = async (seed) =>
  (
    await fixture.postgres.admin.query(
      `SELECT
        (SELECT count(*)::int FROM ${fixture.table('review_execution_evidence')} WHERE review_run_id=$1) AS receipts,
        (SELECT count(*)::int FROM ${fixture.table('findings')} WHERE review_run_id=$1) AS findings,
        (SELECT count(*)::int FROM ${fixture.table('finding_evidence')} e JOIN ${fixture.table('findings')} f ON f.id=e.finding_id WHERE f.review_run_id=$1) AS observations`,
      [seed.runId],
    )
  ).rows[0];
try {
  for (const [name, privileges] of [
    ['review_run_agents', 'SELECT, INSERT, UPDATE'],
    ['findings', 'SELECT, INSERT'],
    ['finding_evidence', 'SELECT, INSERT'],
    ['finding_votes', 'SELECT'],
  ]) {
    await fixture.postgres.admin.query(
      `GRANT ${privileges} ON ${fixture.table(name)} TO mock_execution_service`,
    );
  }
  const registry = createAgentManifestRegistry(fixture.postgres.admin, {
    schema: fixture.schema,
    registrar: 'owned-test',
  });
  const registered = await registry.register(observedManifest);
  const binding = createMockAgentBinding(registry, {
    id: registered.id,
    checksum: registered.checksum,
  });
  const seed = await fixture.seed(files);
  const config = readMockWorkerConfiguration({
    CTR_REVIEW_EXECUTION_MODE: 'mock',
    CTR_MOCK_TENANT_DATABASE_URL: fixture.serviceConnectionString,
    CTR_MOCK_TENANT_ID: seed.tenantId,
    CTR_MOCK_DATABASE_SCHEMA: fixture.schema,
    CTR_MOCK_TIMEOUT_MS: '10000',
  });
  const executor = createMockReviewExecutor(config, fixture.database, undefined, binding);
  const prepared = await prepareReview({
    tenantId: seed.tenantId,
    repository: seed.expectedRepository,
    pullRequestNumber: seed.expectedPullRequestNumber,
    headSha: seed.expectedHeadSha,
    persistedRunId: seed.runId,
  });

  const controller = new globalThis.AbortController();
  let workerStarts = 0;
  let resolveSecondStage;
  const secondStageStarted = new Promise((resolve) => (resolveSecondStage = resolve));
  const hook = createHook({
    init(_asyncId, type) {
      if (type !== 'WORKER') return;
      workerStarts++;
      if (workerStarts === 2) {
        resolveSecondStage();
        // Let the newly created stage worker begin before cancellation reaches it.
        setImmediate(() => controller.abort(new Error('owned second-stage cancellation')));
      }
    },
  });
  hook.enable();
  let cancelled;
  try {
    cancelled = executor.execute(prepared, controller.signal);
    await secondStageStarted;
    await assert.rejects(cancelled);
  } finally {
    hook.disable();
  }
  assert.equal(workerStarts, 2, 'the first and second required stages both started');
  assert.deepEqual(await state(seed), { status: 'admitted', decision: null });
  assert.deepEqual(await rows(seed), { receipts: 0, findings: 0, observations: 0 });

  // A retry commits one coherent observed receipt; cancellation left no partial rows.
  const retried = await executor.execute(prepared);
  assert.equal(retried.status, 'completed');
  assert.equal(retried.replayed, false);
  assert.deepEqual(await rows(seed), { receipts: 1, findings: 2, observations: 2 });
  assert.equal((await executor.execute(prepared)).replayed, true);
  assert.deepEqual(await rows(seed), { receipts: 1, findings: 2, observations: 2 });

  const control = await fixture.seed(files);
  const controlPrepared = await prepareReview({
    tenantId: control.tenantId,
    repository: control.expectedRepository,
    pullRequestNumber: control.expectedPullRequestNumber,
    headSha: control.expectedHeadSha,
    persistedRunId: control.runId,
  });
  const controlConfig = readMockWorkerConfiguration({
    CTR_REVIEW_EXECUTION_MODE: 'mock',
    CTR_MOCK_TENANT_DATABASE_URL: fixture.serviceConnectionString,
    CTR_MOCK_TENANT_ID: control.tenantId,
    CTR_MOCK_DATABASE_SCHEMA: fixture.schema,
    CTR_MOCK_TIMEOUT_MS: '10000',
  });
  const uninterrupted = await createMockReviewExecutor(
    controlConfig,
    fixture.database,
    undefined,
    binding,
  ).execute(controlPrepared);
  assert.equal(uninterrupted.status, 'completed');
  assert.deepEqual(await rows(control), { receipts: 1, findings: 2, observations: 2 });
  process.stdout.write('owned observed stage cancellation integration passed\n');
} finally {
  await fixture.close();
}
