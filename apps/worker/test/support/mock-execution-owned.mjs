import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, URL } from 'node:url';
import process from 'node:process';
import { startReviewExecutionFixture } from '../../../../packages/db/test/support/review-execution-fixture.ts';
import { prepareReview } from '../../src/activities.ts';
import { createMockReviewExecutor, readMockWorkerConfiguration } from '../../src/mock-execution.ts';

// A real dedicated service role and real pipeline; no mocked SQL or gateway in this fixture.
const fixture = await startReviewExecutionFixture();
const clean = [
  { path: 'src/safe.ts', content: 'export const answer = 42;\n' },
  { path: 'src/safe.test.ts', content: 'export const covered = true;\n' },
];
const configure = (seed, timeoutMs = 10000) =>
  readMockWorkerConfiguration({
    CTR_REVIEW_EXECUTION_MODE: 'mock',
    CTR_MOCK_TENANT_DATABASE_URL: fixture.serviceConnectionString,
    CTR_MOCK_TENANT_ID: seed.tenantId,
    CTR_MOCK_DATABASE_SCHEMA: fixture.schema,
    CTR_MOCK_TIMEOUT_MS: String(timeoutMs),
  });
const prepared = (seed) =>
  prepareReview({
    tenantId: seed.tenantId,
    repository: seed.expectedRepository,
    pullRequestNumber: seed.expectedPullRequestNumber,
    headSha: seed.expectedHeadSha,
    persistedRunId: seed.runId,
  });
const execute = async (seed, timeoutMs) =>
  createMockReviewExecutor(configure(seed, timeoutMs), fixture.database).execute(
    await prepared(seed),
  );
const runState = async (seed) =>
  (
    await fixture.postgres.admin.query(
      `SELECT status,decision FROM ${fixture.table('review_runs')} WHERE id=$1`,
      [seed.runId],
    )
  ).rows[0];
const invokeCli = (seed) =>
  promisify(execFile)(
    process.execPath,
    [
      '--import',
      'tsx',
      fileURLToPath(new URL('../../src/execute-mock.ts', import.meta.url)),
      seed.runId,
      seed.expectedHeadSha,
      seed.expectedRepository,
      String(seed.expectedPullRequestNumber),
      '--mock',
    ],
    {
      env: {
        ...process.env,
        CTR_REVIEW_EXECUTION_MODE: 'mock',
        CTR_MOCK_TENANT_DATABASE_URL: fixture.serviceConnectionString,
        CTR_MOCK_TENANT_ID: seed.tenantId,
        CTR_MOCK_DATABASE_SCHEMA: fixture.schema,
      },
      timeout: 30000,
      maxBuffer: 64000,
    },
  );
try {
  const seed = await fixture.seed(clean);
  const first = await execute(seed);
  assert.equal(first.status, 'completed');
  assert.equal(first.decision, 'non_blocking');
  assert.equal(first.replayed, false);
  assert.equal(first.persistedRunId, seed.runId);
  const rows = await fixture.postgres.admin.query(
    `SELECT input_document,configuration,outcome,evidence_digest FROM ${fixture.table('review_execution_evidence')} WHERE review_run_id=$1`,
    [seed.runId],
  );
  assert.equal(rows.rowCount, 1);
  assert.equal(rows.rows[0].evidence_digest, first.evidenceDigest);
  assert.equal(rows.rows[0].configuration.mode, 'mock');
  assert.equal(rows.rows[0].configuration.model, 'ctr-mock/heuristic-v1');
  assert.deepEqual(rows.rows[0].input_document.files, clean);
  assert.equal(rows.rows[0].outcome.result.execution.status, 'completed');
  assert.equal(rows.rows[0].outcome.result.findings.length, 0);
  assert.equal(rows.rows[0].outcome.publication.summary.checkConclusion, 'success');
  assert.equal(rows.rows[0].outcome.publication.dryRun, true);
  assert.deepEqual(rows.rows[0].outcome.publication.writes, []);
  assert.deepEqual(await runState(seed), { status: 'completed', decision: 'non_blocking' });
  const second = await execute(seed);
  assert.equal(second.replayed, true);
  assert.equal(second.evidenceDigest, first.evidenceDigest);

  const blockingSeed = await fixture.seed([
    { path: 'src/unsafe.ts', content: 'export const run = (input: string) => eval(input);\n' },
  ]);
  const blocking = await execute(blockingSeed);
  assert.equal(blocking.status, 'completed');
  assert.equal(blocking.decision, 'blocking');
  assert.deepEqual(await runState(blockingSeed), { status: 'completed', decision: 'blocking' });

  await assert.rejects(invokeCli(blockingSeed), (error) => {
    assert.equal(error.code, 1);
    const result = JSON.parse(error.stdout.trim());
    assert.equal(result.status, 'completed');
    assert.equal(result.decision, 'blocking');
    assert.equal(result.replayed, true);
    assert.equal(error.stderr, '');
    return true;
  });

  const timeoutSeed = await fixture.seed(clean);
  const timeout = await execute(timeoutSeed, 1);
  assert.equal(timeout.status, 'timed_out');
  assert.equal(timeout.decision, 'incomplete');
  assert.deepEqual(await runState(timeoutSeed), { status: 'failed', decision: 'incomplete' });
  const timeoutEvidence = (
    await fixture.postgres.admin.query(
      `SELECT outcome FROM ${fixture.table('review_execution_evidence')} WHERE review_run_id=$1`,
      [timeoutSeed.runId],
    )
  ).rows[0].outcome;
  assert.equal(timeoutEvidence.publication, null);
  assert.equal(timeoutEvidence.result, null);

  const staleSeed = await fixture.seed(clean);
  await assert.rejects(execute({ ...staleSeed, expectedHeadSha: 'b'.repeat(40) }));
  assert.deepEqual(await runState(staleSeed), { status: 'admitted', decision: null });
  const executor = createMockReviewExecutor(configure(seed), fixture.database);
  await assert.rejects(executor.execute(await prepared(blockingSeed)));

  // A real PostgreSQL trigger rejects receipt insertion after the pipeline completed.
  await fixture.postgres.admin.query(
    `CREATE FUNCTION "${fixture.schema}".reject_mock_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'owned failure'; END $$`,
  );
  await fixture.postgres.admin.query(
    `CREATE TRIGGER reject_mock_receipt BEFORE INSERT ON ${fixture.table('review_execution_evidence')} FOR EACH ROW EXECUTE FUNCTION "${fixture.schema}".reject_mock_receipt()`,
  );
  const rejectedSeed = await fixture.seed(clean);
  await assert.rejects(execute(rejectedSeed));
  assert.deepEqual(await runState(rejectedSeed), { status: 'admitted', decision: null });
  assert.equal(
    (
      await fixture.postgres.admin.query(
        `SELECT count(*)::int AS count FROM ${fixture.table('review_execution_evidence')} WHERE review_run_id=$1`,
        [rejectedSeed.runId],
      )
    ).rows[0].count,
    0,
  );
  await assert.rejects(invokeCli(rejectedSeed), (error) => {
    assert.equal(error.code, 1);
    assert.equal(error.stdout, '');
    assert.equal(error.stderr.includes('Persisted mock review did not complete'), true);
    assert.equal(error.stderr.includes(fixture.serviceConnectionString), false);
    assert.equal(error.stderr.includes('owned failure'), false);
    return true;
  });
  await fixture.postgres.admin.query(
    `DROP TRIGGER reject_mock_receipt ON ${fixture.table('review_execution_evidence')}`,
  );
  await fixture.postgres.admin.query(`DROP FUNCTION "${fixture.schema}".reject_mock_receipt()`);

  const cancelledSeed = await fixture.seed(clean);
  const controller = new globalThis.AbortController();
  controller.abort();
  await assert.rejects(
    createMockReviewExecutor(configure(cancelledSeed), fixture.database).execute(
      await prepared(cancelledSeed),
      controller.signal,
    ),
  );
  assert.deepEqual(await runState(cancelledSeed), { status: 'admitted', decision: null });

  // Actual supported operator entrypoint, replaying the same persisted receipt.
  const executed = await invokeCli(seed);
  const cliResult = JSON.parse(executed.stdout.trim());
  assert.equal(cliResult.status, 'completed');
  assert.equal(cliResult.evidenceDigest, first.evidenceDigest);
  assert.equal(cliResult.replayed, true);
  assert.equal(executed.stdout.includes(fixture.serviceConnectionString), false);
  assert.equal(executed.stderr, '');
  process.stdout.write('owned mock execution integration passed\n');
} finally {
  await fixture.close();
}
