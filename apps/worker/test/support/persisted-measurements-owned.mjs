import process from 'node:process';
import assert from 'node:assert/strict';
import { observedManifest } from './observed-manifest.mjs';
import { startReviewExecutionFixture } from '../../../../packages/db/test/support/review-execution-fixture.ts';
import { createAgentManifestRegistry } from '../../../../packages/db/src/agent-manifest-registry.ts';
import { createMockAgentBinding } from '../../../../packages/db/src/mock-agent-binding.ts';
import { prepareReview } from '../../src/activities.ts';
import { createMockReviewExecutor, readMockWorkerConfiguration } from '../../src/mock-execution.ts';

const fixture = await startReviewExecutionFixture();
const files = [
  {
    path: 'src/measurement-canary.ts',
    content: 'export const run = (input: string) => eval(input);\n',
  },
];
const state = async (seed) =>
  (
    await fixture.postgres.admin.query(
      `SELECT status,decision FROM ${fixture.table('review_runs')} WHERE id=$1`,
      [seed.runId],
    )
  ).rows[0];
const counts = async (seed) =>
  (
    await fixture.postgres.admin.query(
      `SELECT
  (SELECT count(*)::int FROM ${fixture.table('findings')} WHERE review_run_id=$1) AS findings,
  (SELECT count(*)::int FROM ${fixture.table('finding_evidence')} e JOIN ${fixture.table('findings')} f ON f.id=e.finding_id WHERE f.review_run_id=$1) AS evidence,
  (SELECT count(*)::int FROM ${fixture.table('review_execution_evidence')} WHERE review_run_id=$1) AS receipts`,
      [seed.runId],
    )
  ).rows[0];
const prepared = (seed) =>
  prepareReview({
    tenantId: seed.tenantId,
    repository: seed.expectedRepository,
    pullRequestNumber: seed.expectedPullRequestNumber,
    headSha: seed.expectedHeadSha,
    persistedRunId: seed.runId,
  });
const recording = (events, history) => ({
  beginExecution() {
    const begun = { type: 'begin' };
    events.push(begun);
    history.push(begun);
    let finished = false;
    return {
      finish(outcome) {
        assert.equal(finished, false);
        finished = true;
        const finishedEvent = { type: 'finish', outcome };
        events.push(finishedEvent);
        history.push(finishedEvent);
      },
    };
  },
});
const expectedEmpty = { findings: 0, evidence: 0, receipts: 0 };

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
    registrar: 'owned-measurement-test',
  });
  const registered = await registry.register(observedManifest);
  const binding = createMockAgentBinding(registry, {
    id: registered.id,
    checksum: registered.checksum,
  });
  const events = [];
  const history = [];
  const seed = await fixture.seed(files);
  const configuration = readMockWorkerConfiguration({
    CTR_REVIEW_EXECUTION_MODE: 'mock',
    CTR_MOCK_TENANT_DATABASE_URL: fixture.serviceConnectionString,
    CTR_MOCK_TENANT_ID: seed.tenantId,
    CTR_MOCK_DATABASE_SCHEMA: fixture.schema,
  });
  const executor = () =>
    createMockReviewExecutor(
      configuration,
      fixture.database,
      undefined,
      binding,
      undefined,
      recording(events, history),
    );
  const first = await executor().execute(await prepared(seed));
  assert.equal(first.status, 'completed');
  assert.equal(first.replayed, false);
  assert.deepEqual(events.splice(0), [{ type: 'begin' }, { type: 'finish', outcome: 'completed' }]);
  assert.deepEqual(await state(seed), { status: 'completed', decision: 'blocking' });
  const committed = await counts(seed);
  assert.ok(committed.findings > 0);
  assert.equal(committed.evidence, committed.findings);
  assert.equal(committed.receipts, 1);

  const replay = await executor().execute(await prepared(seed));
  assert.equal(replay.status, 'completed');
  assert.equal(replay.replayed, true);
  assert.deepEqual(events.splice(0), [{ type: 'begin' }, { type: 'finish', outcome: 'replayed' }]);
  assert.deepEqual(await counts(seed), committed);

  const rejected = await prepared(seed);
  await assert.rejects(executor().execute({ ...rejected, headSha: 'rejected-binding-canary' }));
  assert.deepEqual(events, []);

  await fixture.postgres.admin.query(
    `CREATE FUNCTION "${fixture.schema}".reject_measurement_evidence() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'owned measurement rollback'; END $$`,
  );
  await fixture.postgres.admin.query(
    `CREATE TRIGGER reject_measurement_evidence BEFORE INSERT ON ${fixture.table('finding_evidence')} FOR EACH ROW EXECUTE FUNCTION "${fixture.schema}".reject_measurement_evidence()`,
  );
  const rolledBack = await fixture.seed(files);
  const rollbackConfig = readMockWorkerConfiguration({
    CTR_REVIEW_EXECUTION_MODE: 'mock',
    CTR_MOCK_TENANT_DATABASE_URL: fixture.serviceConnectionString,
    CTR_MOCK_TENANT_ID: rolledBack.tenantId,
    CTR_MOCK_DATABASE_SCHEMA: fixture.schema,
  });
  const rollbackExecutor = () =>
    createMockReviewExecutor(
      rollbackConfig,
      fixture.database,
      undefined,
      binding,
      undefined,
      recording(events, history),
    );
  await assert.rejects(rollbackExecutor().execute(await prepared(rolledBack)));
  assert.deepEqual(events.splice(0), [{ type: 'begin' }, { type: 'finish', outcome: 'failed' }]);
  assert.deepEqual(await state(rolledBack), { status: 'admitted', decision: null });
  assert.deepEqual(await counts(rolledBack), expectedEmpty);
  await fixture.postgres.admin.query(
    `DROP TRIGGER reject_measurement_evidence ON ${fixture.table('finding_evidence')}`,
  );

  const beforeThrowing = await counts(seed);
  const beforeThrowingRun = await fixture.seed(files);
  const throwing = {
    beginExecution() {
      return {
        finish() {
          throw new Error('measurement finish canary');
        },
      };
    },
  };
  const throwingConfiguration = readMockWorkerConfiguration({
    CTR_REVIEW_EXECUTION_MODE: 'mock',
    CTR_MOCK_TENANT_DATABASE_URL: fixture.serviceConnectionString,
    CTR_MOCK_TENANT_ID: beforeThrowingRun.tenantId,
    CTR_MOCK_DATABASE_SCHEMA: fixture.schema,
  });
  const safeExecutor = createMockReviewExecutor(
    throwingConfiguration,
    fixture.database,
    undefined,
    binding,
    undefined,
    throwing,
  );
  const survivesThrow = await safeExecutor.execute(await prepared(beforeThrowingRun));
  assert.equal(survivesThrow.status, 'completed');
  assert.equal(survivesThrow.replayed, false);
  assert.deepEqual(await state(beforeThrowingRun), { status: 'completed', decision: 'blocking' });
  const afterThrowing = await counts(beforeThrowingRun);
  assert.ok(afterThrowing.findings > 0);
  assert.equal(afterThrowing.evidence, afterThrowing.findings);
  assert.equal(afterThrowing.receipts, 1);
  assert.deepEqual(await counts(seed), beforeThrowing);

  const serialized = JSON.stringify(history);
  for (const canary of [
    seed.tenantId,
    seed.expectedRepository,
    String(seed.expectedPullRequestNumber),
    seed.expectedHeadSha,
    seed.runId,
    'measurement-canary',
    'rejected-binding-canary',
  ]) {
    assert.equal(serialized.includes(canary), false, `measurement contains ${canary}`);
  }
  process.stdout.write('owned persisted measurement integration passed\n');
} finally {
  await fixture.close();
}
