import process from 'node:process';
import { observedManifest } from './observed-manifest.mjs';
import assert from 'node:assert/strict';
import { startReviewExecutionFixture } from '../../../../packages/db/test/support/review-execution-fixture.ts';
import { createAgentManifestRegistry } from '../../../../packages/db/src/agent-manifest-registry.ts';
import { createMockAgentBinding } from '../../../../packages/db/src/mock-agent-binding.ts';
import { openReviewExecutionStore } from '../../../../packages/db/src/review-execution-store.ts';
import { MOCK_AGENT } from '../../../../packages/review/src/index.ts';
import { prepareReview } from '../../src/activities.ts';
import { executeObservedMockStage } from '../../src/mock-stage.ts';
import { createMockReviewExecutor, readMockWorkerConfiguration } from '../../src/mock-execution.ts';

const fixture = await startReviewExecutionFixture();
const files = [
  { path: 'src/unsafe.ts', content: 'export const run = (input: string) => eval(input);\n' },
];
const prepared = (seed) =>
  prepareReview({
    tenantId: seed.tenantId,
    repository: seed.expectedRepository,
    pullRequestNumber: seed.expectedPullRequestNumber,
    headSha: seed.expectedHeadSha,
    persistedRunId: seed.runId,
  });
const config = (seed, timeoutMs = 10000) =>
  readMockWorkerConfiguration({
    CTR_REVIEW_EXECUTION_MODE: 'mock',
    CTR_MOCK_TENANT_DATABASE_URL: fixture.serviceConnectionString,
    CTR_MOCK_TENANT_ID: seed.tenantId,
    CTR_MOCK_DATABASE_SCHEMA: fixture.schema,
    CTR_MOCK_TIMEOUT_MS: String(timeoutMs),
  });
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
  (SELECT count(*)::int FROM ${fixture.table('finding_votes')} WHERE review_run_id=$1) AS votes,
  (SELECT count(*)::int FROM ${fixture.table('review_execution_evidence')} WHERE review_run_id=$1) AS receipts`,
      [seed.runId],
    )
  ).rows[0];
try {
  // Only tenant-scoped runtime privileges; catalog stays behind the trusted registry.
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
  const catalogPrivilege = await fixture.postgres.admin.query(
    `SELECT has_table_privilege('mock_execution_service', $1, 'SELECT') AS can_read`,
    [fixture.table('agent_manifests')],
  );
  assert.equal(catalogPrivilege.rows[0].can_read, false);
  const registry = createAgentManifestRegistry(fixture.postgres.admin, {
    schema: fixture.schema,
    registrar: 'owned-test',
  });
  const registered = await registry.register(observedManifest);
  const binding = createMockAgentBinding(registry, {
    id: registered.id,
    checksum: registered.checksum,
  });
  const executor = (seed, observed = true, timeoutMs) =>
    createMockReviewExecutor(
      config(seed, timeoutMs),
      fixture.database,
      undefined,
      observed ? binding : undefined,
    );
  const run = async (seed, observed = true, timeoutMs) =>
    executor(seed, observed, timeoutMs).execute(await prepared(seed));

  const seed = await fixture.seed(files);
  const before = Date.now();
  const first = await run(seed);
  const after = Date.now();
  assert.equal(first.status, 'completed');
  assert.equal(first.replayed, false);
  assert.deepEqual(await state(seed), { status: 'completed', decision: 'blocking' });
  const receipt = (
    await fixture.postgres.admin.query(
      `SELECT configuration,outcome FROM ${fixture.table('review_execution_evidence')} WHERE review_run_id=$1`,
      [seed.runId],
    )
  ).rows[0];
  assert.equal(receipt.configuration.configurationVersion, 'mock-observed-v1');
  const observations = receipt.outcome.observations;
  assert.ok(observations.length >= 2);
  const rows = (
    await fixture.postgres.admin.query(
      `SELECT f.fingerprint, f.evidence_level, e.source, e.evidence_level AS evidence_level_actual,
    e.observed_at, e.summary FROM ${fixture.table('findings')} f JOIN ${fixture.table('finding_evidence')} e ON e.finding_id=f.id
    WHERE f.review_run_id=$1 ORDER BY f.fingerprint`,
      [seed.runId],
    )
  ).rows;
  assert.equal(rows.length, observations.length);
  assert.deepEqual(new Set(rows.map((r) => r.source)), new Set(['static_tool', 'model']));
  for (const item of observations) {
    const row = rows.find((r) => r.fingerprint === item.finding.fingerprint);
    assert.ok(row);
    assert.equal(row.source, item.evidence[0].record.source);
    assert.equal(row.evidence_level_actual, item.evidence[0].record.evidenceLevel);
    assert.equal(row.summary, item.evidence[0].record.summary);
    assert.equal(row.observed_at.toISOString(), item.evidence[0].observedAt);
    assert.ok(row.observed_at.getTime() >= before && row.observed_at.getTime() <= after);
  }
  const savedCounts = await counts(seed);
  assert.deepEqual(savedCounts, {
    findings: rows.length,
    evidence: rows.length,
    votes: 0,
    receipts: 1,
  });
  const replay = await run(seed);
  assert.equal(replay.replayed, true);
  assert.equal(replay.evidenceDigest, first.evidenceDigest);
  assert.deepEqual(await counts(seed), savedCounts);
  const other = await fixture.seed(files);
  const foreign = await fixture.database.transaction(other.tenantId, (tx) =>
    tx.query('SELECT id FROM findings WHERE review_run_id=$1', [seed.runId]),
  );
  assert.equal(foreign.rowCount, 0);
  await assert.rejects(executor(other).execute(await prepared(seed)));
  assert.deepEqual(await state(other), { status: 'admitted', decision: null });

  const concurrent = await fixture.seed(files);
  const concurrentResults = await Promise.all([run(concurrent), run(concurrent)]);
  assert.deepEqual(concurrentResults.map((result) => result.replayed).sort(), [false, true]);
  assert.equal(concurrentResults[0].evidenceDigest, concurrentResults[1].evidenceDigest);
  assert.deepEqual(await counts(concurrent), savedCounts);

  const clean = await fixture.seed([
    { path: 'src/safe.ts', content: 'export const answer = 42;\n' },
    { path: 'src/safe.test.ts', content: 'export const covered = true;\n' },
  ]);
  assert.equal((await run(clean)).status, 'completed');
  assert.equal((await run(clean)).replayed, true);
  assert.deepEqual(await counts(clean), { findings: 0, evidence: 0, votes: 0, receipts: 1 });
  const timed = await fixture.seed(files);
  assert.equal((await run(timed, true, 1)).status, 'timed_out');
  assert.equal((await run(timed, true, 1)).replayed, true);
  assert.deepEqual(await counts(timed), { findings: 0, evidence: 0, votes: 0, receipts: 1 });

  // Legacy receipts remain replayable only via their original version.
  const legacy = await fixture.seed(files);
  const old = await run(legacy, false);
  assert.equal(old.status, 'completed');
  assert.equal((await run(legacy, false)).replayed, true);
  assert.deepEqual(await counts(legacy), { findings: 0, evidence: 0, votes: 0, receipts: 1 });
  await assert.rejects(run(legacy));
  assert.deepEqual(await counts(legacy), { findings: 0, evidence: 0, votes: 0, receipts: 1 });

  // Reject a missing or altered provenance row on replay, never recreate it.
  await fixture.postgres.admin.query(
    `ALTER TABLE ${fixture.table('finding_evidence')} DISABLE TRIGGER USER`,
  );
  await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('finding_evidence')} SET summary='tampered' WHERE id=(SELECT e.id FROM ${fixture.table('finding_evidence')} e JOIN ${fixture.table('findings')} f ON f.id=e.finding_id WHERE f.review_run_id=$1 LIMIT 1)`,
    [seed.runId],
  );
  await fixture.postgres.admin.query(
    `ALTER TABLE ${fixture.table('finding_evidence')} ENABLE TRIGGER USER`,
  );
  await assert.rejects(run(seed));
  assert.deepEqual(await counts(seed), savedCounts);

  await fixture.postgres.admin.query(
    `ALTER TABLE ${fixture.table('finding_evidence')} DISABLE TRIGGER USER`,
  );
  await fixture.postgres.admin.query(
    `DELETE FROM ${fixture.table('finding_evidence')} WHERE id=(SELECT e.id FROM ${fixture.table('finding_evidence')} e JOIN ${fixture.table('findings')} f ON f.id=e.finding_id WHERE f.review_run_id=$1 LIMIT 1)`,
    [concurrent.runId],
  );
  await fixture.postgres.admin.query(
    `ALTER TABLE ${fixture.table('finding_evidence')} ENABLE TRIGGER USER`,
  );
  await assert.rejects(run(concurrent));
  assert.deepEqual(await counts(concurrent), {
    ...savedCounts,
    evidence: savedCounts.evidence - 1,
  });

  // A failure after finding inserts must roll back the run, evidence, receipt and agent transition.
  await fixture.postgres.admin.query(
    `CREATE FUNCTION "${fixture.schema}".reject_observation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'owned failure'; END $$`,
  );
  await fixture.postgres.admin.query(
    `CREATE TRIGGER reject_observation BEFORE INSERT ON ${fixture.table('finding_evidence')} FOR EACH ROW EXECUTE FUNCTION "${fixture.schema}".reject_observation()`,
  );
  const rejected = await fixture.seed(files);
  await assert.rejects(run(rejected));
  assert.deepEqual(await state(rejected), { status: 'admitted', decision: null });
  assert.deepEqual(await counts(rejected), { findings: 0, evidence: 0, votes: 0, receipts: 0 });
  const agent = (
    await fixture.postgres.admin.query(
      `SELECT status FROM ${fixture.table('review_run_agents')} WHERE review_run_id=$1`,
      [rejected.runId],
    )
  ).rows;
  assert.deepEqual(agent, [{ status: 'pending' }]);
  await fixture.postgres.admin.query(
    `DROP TRIGGER reject_observation ON ${fixture.table('finding_evidence')}`,
  );

  await fixture.postgres.admin.query(
    `CREATE TRIGGER reject_receipt BEFORE INSERT ON ${fixture.table('review_execution_evidence')} FOR EACH ROW EXECUTE FUNCTION "${fixture.schema}".reject_observation()`,
  );
  const rejectedReceipt = await fixture.seed(files);
  await assert.rejects(run(rejectedReceipt));
  assert.deepEqual(await state(rejectedReceipt), { status: 'admitted', decision: null });
  assert.deepEqual(await counts(rejectedReceipt), {
    findings: 0,
    evidence: 0,
    votes: 0,
    receipts: 0,
  });
  assert.deepEqual(
    (
      await fixture.postgres.admin.query(
        `SELECT status FROM ${fixture.table('review_run_agents')} WHERE review_run_id=$1`,
        [rejectedReceipt.runId],
      )
    ).rows,
    [{ status: 'pending' }],
  );
  await fixture.postgres.admin.query(
    `DROP TRIGGER reject_receipt ON ${fixture.table('review_execution_evidence')}`,
  );

  // Generate a real outcome for each tenant. Reject only the altered provenance,
  // then commit the unchanged outcome for that exact run as a positive control.
  const observed = {
    bind: (tx, input) => binding.bind(tx, { ...input, executedAgent: MOCK_AGENT }),
    verify: (tx, input) => binding.verify(tx, { ...input, executedAgent: MOCK_AGENT }),
  };
  const mutations = [
    { reason: 'invalid_outcome', name: 'ReviewExecutionStoreError', apply: () => [] },
    {
      reason: 'invalid_input',
      name: 'NormalizedFindingStoreError',
      apply: (items) => items.map((o, i) => (i ? o : { ...o, evidence: [] })),
    },
    {
      reason: 'invalid_input',
      name: 'NormalizedFindingStoreError',
      apply: (items) =>
        items.map((o, i) =>
          i
            ? o
            : {
                ...o,
                evidence: [
                  {
                    ...o.evidence[0],
                    record: {
                      ...o.evidence[0].record,
                      source: o.evidence[0].record.source === 'model' ? 'static_tool' : 'model',
                    },
                  },
                ],
              },
        ),
    },
    {
      reason: 'invalid_input',
      name: 'NormalizedFindingStoreError',
      apply: (items) =>
        items.map((o, i) =>
          i ? o : { ...o, evidence: [{ ...o.evidence[0], observedAt: undefined }] },
        ),
    },
  ];
  for (const mutation of mutations) {
    const seedForCase = await fixture.seed(files);
    const stage = await executeObservedMockStage(
      {
        tenantId: seedForCase.tenantId,
        repository: seedForCase.expectedRepository,
        pullRequestNumber: seedForCase.expectedPullRequestNumber,
        headSha: seedForCase.expectedHeadSha,
        files,
      },
      10000,
    );
    assert.equal(stage.executionStatus, 'completed');
    assert.ok(stage.evidence.observations.length >= 2);
    const outcome = {
      status: 'completed',
      decision: stage.decision,
      result: stage.evidence.result,
      publication: stage.evidence.publication,
      observations: stage.evidence.observations,
    };
    const request = {
      tenantId: seedForCase.tenantId,
      runId: seedForCase.runId,
      expectedHeadSha: seedForCase.expectedHeadSha,
      expectedRepository: seedForCase.expectedRepository,
      expectedPullRequestNumber: seedForCase.expectedPullRequestNumber,
      configuration: {
        mode: 'mock',
        model: 'ctr-mock/heuristic-v1',
        timeoutMs: 10000,
        configurationVersion: 'mock-observed-v1',
      },
    };
    let cause;
    const recordingDatabase = {
      transaction: (tenant, work, signal) =>
        fixture.database.transaction(
          tenant,
          async (tx) => {
            try {
              return await work(tx);
            } catch (error) {
              cause = error;
              throw error;
            }
          },
          signal,
        ),
    };
    const store = openReviewExecutionStore(recordingDatabase, observed);
    await assert.rejects(
      store.run(request, async () => ({
        ...outcome,
        observations: mutation.apply(outcome.observations),
      })),
    );
    assert.equal(cause?.name, mutation.name);
    assert.equal(cause?.reason, mutation.reason);
    assert.deepEqual(await state(seedForCase), { status: 'admitted', decision: null });
    assert.deepEqual(await counts(seedForCase), {
      findings: 0,
      evidence: 0,
      votes: 0,
      receipts: 0,
    });
    const accepted = await store.run(request, async () => outcome);
    assert.equal(accepted.outcome.status, 'completed');
    assert.equal(accepted.replayed, false);
    assert.deepEqual(await counts(seedForCase), {
      findings: outcome.observations.length,
      evidence: outcome.observations.length,
      votes: 0,
      receipts: 1,
    });
  }
  const wrongVersion = await fixture.seed(files);
  let invoked = false;
  await assert.rejects(
    openReviewExecutionStore(fixture.database).run(
      {
        tenantId: wrongVersion.tenantId,
        runId: wrongVersion.runId,
        expectedHeadSha: wrongVersion.expectedHeadSha,
        expectedRepository: wrongVersion.expectedRepository,
        expectedPullRequestNumber: wrongVersion.expectedPullRequestNumber,
        configuration: {
          mode: 'mock',
          model: 'ctr-mock/heuristic-v1',
          timeoutMs: 10000,
          configurationVersion: ['mock-v1'],
        },
      },
      async () => {
        invoked = true;
        throw new Error('unexpected operation');
      },
    ),
    { reason: 'invalid_input' },
  );
  assert.equal(invoked, false);
  assert.deepEqual(await state(wrongVersion), { status: 'admitted', decision: null });
  assert.deepEqual(await counts(wrongVersion), { findings: 0, evidence: 0, votes: 0, receipts: 0 });
  process.stdout.write('owned observed mock integration passed\n');
} finally {
  await fixture.close();
}
