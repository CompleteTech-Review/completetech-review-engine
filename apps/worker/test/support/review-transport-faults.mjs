import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { decodeRetryState } from '@temporalio/common';
import { openTenantDatabase } from '@ctr/db';
import { prepareReview } from '../../src/activities.ts';
import { createMockReviewExecutor, readMockWorkerConfiguration } from '../../src/mock-execution.ts';
import { queuedWorkflowInput } from '../../src/temporal-handoff.ts';

// Use the real Temporal service, admitted snapshots and scoped execution login.
// Only the two test executions intentionally left without pollers use a short deadline.
export async function qualifyTransportFaults({
  fixture,
  tenantId,
  topology,
  client,
  connection,
  temporal,
  environment,
  signal,
  startWorker,
  convertToDraft,
}) {
  const rpc = (call) =>
    connection.withDeadline(Date.now() + 10000, () => connection.withAbortSignal(signal, call));
  async function start(timeoutMs = 120000, loseConfirmation = false) {
    const binding = await fixture.seedBinding({ tenantId });
    const { referenceId, store, admission } = await fixture.seed({ binding });
    const ready = await store.resolve(referenceId, signal);
    assert.equal(ready.kind, 'ready');
    const prepared = await store.prepare(ready.delivery, admission, topology, signal);
    const run = await store.markAttempted(prepared, signal);
    const handle = await rpc(() =>
      client.workflow.start('queuedReviewWorkflowV1', {
        workflowId: run.workflowId,
        taskQueue: run.orchestratorQueue,
        args: [queuedWorkflowInput(run)],
        memo: { ctr_contract_version: 'queued-mock-v1', ctr_input_sha256: run.inputDigest },
        workflowIdReusePolicy: 'REJECT_DUPLICATE',
        workflowIdConflictPolicy: 'FAIL',
        workflowExecutionTimeout: timeoutMs,
      }),
    );
    const proof = await temporal.ensureStarted(run, signal);
    assert.equal(proof.temporalRunId, handle.firstExecutionRunId);
    const pinned = loseConfirmation
      ? { ...run, state: 'started', temporalRunId: proof.temporalRunId }
      : await store.confirmStarted(run, proof.temporalRunId, signal);
    return { pinned, handle, binding, store };
  }
  const read = async ({ pinned }) =>
    (
      await fixture.postgres.admin.query(
        `SELECT r.status,r.decision,t.temporal_run_id,t.transport_status,e.evidence_digest,
              e.review_run_id IS NOT NULL AS has_receipt
       FROM ${fixture.table('review_runs')} r
       LEFT JOIN ${fixture.table('review_transport_outcomes')} t ON t.tenant_id=r.tenant_id AND t.review_run_id=r.id
       LEFT JOIN ${fixture.table('review_execution_evidence')} e ON e.tenant_id=r.tenant_id AND e.review_run_id=r.id
       WHERE r.tenant_id=$1 AND r.id=$2`,
        [tenantId, pinned.runId],
      )
    ).rows[0];

  const cancelled = await start(120000, true);
  assert.equal(
    (await cancelled.store.find(cancelled.pinned.referenceId, signal)).state,
    'starting',
  );
  // The cancellation must come from the consumer, with the original
  // workflow ID, pinned Temporal run ID and verified first history event.
  await convertToDraft(cancelled.binding);
  assert.deepEqual(
    await cancelled.store.find(cancelled.pinned.referenceId, signal),
    cancelled.pinned,
  );
  const replay = () =>
    cancelled.store.confirmStarted(cancelled.pinned, cancelled.pinned.temporalRunId, signal);
  assert.equal((await replay()).draftCancellation, 'pending');
  const failed = await start();
  // Revoke authority after admission so all activity retries fail before a receipt.
  const revoked = await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('installations')} SET suspended_at=now() WHERE id=$1`,
    [failed.binding.installationId],
  );
  assert.equal(revoked.rowCount, 1);
  const timeout = await start(5000);
  const committed = await start(20_000);
  // Commit with the real executor, discard the response and let the service
  // time out without a worker returning a workflow result.
  const config = readMockWorkerConfiguration(environment);
  const database = openTenantDatabase({
    connectionString: config.connectionString,
    schema: config.schema,
  });
  try {
    const { runId, repository, pullNumber, headSha } = committed.pinned;
    const input = await prepareReview({
      tenantId,
      repository,
      pullRequestNumber: pullNumber,
      headSha,
      persistedRunId: runId,
    });
    await createMockReviewExecutor(config, database).execute(input);
  } finally {
    await database.close();
  }
  const canonical = await read(committed);
  assert.equal(canonical.status, 'completed');
  assert.ok(canonical.evidence_digest);
  assert.equal(canonical.has_receipt, true);
  assert.ok(canonical.decision);
  assert.equal((await rpc(() => committed.handle.describe())).status.name, 'RUNNING');
  assert.equal(canonical.transport_status, null);

  const until = Date.now() + 45_000;
  for (const item of [timeout, committed]) {
    while ((await rpc(() => item.handle.describe())).status.name !== 'TIMED_OUT') {
      assert.ok(Date.now() < until, 'Expected a real execution timeout before restarting');
      await delay(150, undefined, { signal });
    }
  }
  for (const item of [timeout, cancelled, failed]) {
    const pending = await read(item);
    assert.equal(pending.decision, null);
    assert.equal(pending.evidence_digest, null);
    assert.equal(pending.has_receipt, false);
    assert.equal(pending.transport_status, null);
  }
  await startWorker();

  const deadline = Date.now() + 45000;
  for (const [item, expected] of [
    [timeout, 'timed_out'],
    [committed, 'timed_out'],
    [cancelled, 'cancelled'],
    [failed, 'failed'],
  ]) {
    let result = await read(item);
    while (!result.transport_status && Date.now() < deadline) {
      await delay(250, undefined, { signal });
      result = await read(item);
    }
    assert.equal((await rpc(() => item.handle.describe())).status.name, expected.toUpperCase());
    if (item === failed) {
      const history = await rpc(() => item.handle.fetchHistory());
      const final = history.events.find(
        (e) => e.activityTaskFailedEventAttributes,
      )?.activityTaskFailedEventAttributes;
      assert.equal(decodeRetryState(final?.retryState), 'MAXIMUM_ATTEMPTS_REACHED');
    }
    assert.deepEqual(result, {
      ...(item === committed
        ? canonical
        : {
            status: expected === 'cancelled' ? 'cancelled' : 'failed',
            decision: 'incomplete',
            evidence_digest: null,
            has_receipt: false,
          }),
      temporal_run_id: item.pinned.temporalRunId,
      transport_status: expected,
    });
    assert.equal(await temporal.terminalStatus(item.pinned, signal), expected);
  }
  assert.equal((await replay()).draftCancellation, 'terminal');
}
