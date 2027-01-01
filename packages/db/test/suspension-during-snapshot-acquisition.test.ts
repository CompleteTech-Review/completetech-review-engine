import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { openCommitSnapshotStore } from '../src/commit-snapshot-store.js';
import { openReviewExecutionStore } from '../src/review-execution-store.js';
import { startInstallationLifecycleFixture } from './support/installation-lifecycle-fixture.js';

const enabled =
  process.env['DB_TESTS_REQUIRED'] === '1' || process.env['CTR_FIXTURE_TESTS'] === '1';
const head = 'a'.repeat(40);

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function captureFor(pullNumber: number, title: string) {
  const capture = {
    schemaVersion: 1 as const,
    app: 'review' as const,
    installationId: 101,
    repositoryId: 301,
    owner: 'installation-org',
    repo: 'example',
    pullNumber,
    headSha: head,
    baseSha: 'b'.repeat(40),
    mergeBaseSha: 'c'.repeat(40),
    files: [],
    diff: '',
  };
  return {
    snapshot: {
      ...capture,
      contentHash: createHash('sha256').update(JSON.stringify(capture)).digest('hex'),
    },
    pullRequest: {
      title,
      authorLogin: 'fixture-author',
      baseRef: 'main',
      headRef: `topic-${pullNumber}`,
      state: 'open' as const,
    },
  };
}

async function waitForLifecycleLockWait(
  fixture: Awaited<ReturnType<typeof startInstallationLifecycleFixture>>,
  timeoutMs = 1_500,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const waiting = await fixture.admin.query<{ count: number }>(
      `SELECT count(*)::int AS count
       FROM pg_catalog.pg_stat_activity
       WHERE usename = $1
         AND wait_event_type = 'Lock'
         AND query LIKE '%installation_lifecycle_apply%'`,
      [fixture.role],
    );
    if (waiting.rows[0]!.count > 0) {
      return true;
    }
    await delay(10);
  }
  return false;
}

describe.skipIf(!enabled)('suspension during snapshot acquisition', () => {
  let cleanup: (() => Promise<void>) | undefined;

  afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
  });

  it('waits for an active capture to release, then blocks execution, fresh admission, and replays suspension idempotently', async () => {
    const fixture = await startInstallationLifecycleFixture();
    const control = fixture.store();
    const admission = openCommitSnapshotStore(fixture.tenantDatabase);
    const execution = openReviewExecutionStore(fixture.tenantDatabase);
    const entered = deferred();
    const release = deferred();
    const pending: Promise<unknown>[] = [];
    cleanup = async () => {
      release.resolve();
      await Promise.allSettled(pending);
      await fixture.close();
    };

    const initial = await control.read();
    expect(
      await control.apply({
        deliveryId: randomUUID(),
        expectedRevision: initial.revision,
        expectedBinding: initial,
        observation: fixture.observation(),
      }),
    ).toMatchObject({ status: 'applied', state: 'active' });

    const repository = await fixture.admin.query<{ id: string }>(
      `SELECT id FROM "${fixture.schema}".repositories WHERE tenant_id=$1 AND github_repo_id=301`,
      [fixture.tenantId],
    );
    const repositoryId = repository.rows[0]!.id;
    const active = await control.read();

    const admissionPromise = admission.admit(
      {
        tenantId: fixture.tenantId,
        repositoryId,
        app: 'review',
        pullNumber: 7,
        expectedHeadSha: head,
      },
      async () => {
        entered.resolve();
        await release.promise;
        return captureFor(7, 'Suspension during capture release');
      },
    );
    pending.push(admissionPromise);

    await entered.promise;

    const suspensionDeliveryId = randomUUID();
    const suspension = fixture.observation({
      state: 'suspended',
      suspendedAt: '2026-11-13T12:00:00.000Z',
      repositories: [],
    });
    const suspensionPromise = control.apply({
      deliveryId: suspensionDeliveryId,
      expectedRevision: active.revision,
      expectedBinding: active,
      observation: suspension,
    });
    pending.push(suspensionPromise);

    expect(await waitForLifecycleLockWait(fixture)).toBe(true);

    release.resolve();
    const admitted = await admissionPromise;
    expect(admitted.replayed).toBe(false);
    expect(admitted.headSha).toBe(head);

    const expectedSuspendedRevision = String(Number(active.revision) + 1);
    const suspended = await suspensionPromise;
    expect(suspended).toEqual({
      status: 'applied',
      revision: expectedSuspendedRevision,
      state: 'suspended',
    });

    const account = await fixture.admin.query<{ id: string }>(
      `INSERT INTO "${fixture.schema}".usage_ledger_accounts(tenant_id,review_unit_balance,safety_reserve_units)
       VALUES($1,10,0) RETURNING id`,
      [fixture.tenantId],
    );
    await fixture.admin.query(
      `INSERT INTO "${fixture.schema}".usage_reservations(id,tenant_id,account_id,review_run_id,idempotency_key,requested_units,requested_cost_micros)
       VALUES($1,$2,$3,$4,$5,1,0)`,
      [
        randomUUID(),
        fixture.tenantId,
        account.rows[0]!.id,
        admitted.runId,
        `during-capture:${admitted.runId}`,
      ],
    );

    let executionCallbackRan = false;
    await expect(
      execution.run(
        {
          tenantId: fixture.tenantId,
          runId: admitted.runId,
          expectedHeadSha: head,
          expectedRepository: 'installation-org/example',
          expectedPullRequestNumber: 7,
          configuration: {
            mode: 'mock',
            model: 'ctr-mock/heuristic-v1',
            configurationVersion: 'mock-v1',
            timeoutMs: 1000,
          },
        },
        async () => {
          executionCallbackRan = true;
          throw new Error('execution callback must stay blocked after suspension');
        },
      ),
    ).rejects.toMatchObject({ name: 'TenantDatabaseError', reason: 'unavailable' });
    expect(executionCallbackRan).toBe(false);

    const evidence = await fixture.admin.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM "${fixture.schema}".review_execution_evidence WHERE review_run_id=$1`,
      [admitted.runId],
    );
    expect(evidence.rows[0]!.count).toBe(0);

    let freshCaptureRan = false;
    await expect(
      admission.admit(
        {
          tenantId: fixture.tenantId,
          repositoryId,
          app: 'review',
          pullNumber: 8,
          expectedHeadSha: head,
        },
        async () => {
          freshCaptureRan = true;
          return captureFor(8, 'Fresh admission after suspension');
        },
      ),
    ).rejects.toMatchObject({ name: 'SnapshotAdmissionError', reason: 'missing_binding' });
    expect(freshCaptureRan).toBe(false);

    const receiptsBeforeReplay = await fixture.admin.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM "${fixture.schema}".installation_lifecycle_receipts`,
    );
    const replay = await control.apply({
      deliveryId: suspensionDeliveryId,
      expectedRevision: active.revision,
      expectedBinding: active,
      observation: suspension,
    });
    expect(replay).toEqual({
      status: 'replayed',
      revision: expectedSuspendedRevision,
      state: 'suspended',
    });
    expect(await control.read()).toMatchObject({
      revision: expectedSuspendedRevision,
      state: 'suspended',
    });
    const receiptsAfterReplay = await fixture.admin.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM "${fixture.schema}".installation_lifecycle_receipts`,
    );
    expect(receiptsAfterReplay.rows[0]!.count).toBe(receiptsBeforeReplay.rows[0]!.count);
  }, 60_000);

  it('leaves no snapshot or run when a waiting suspension sees a cancelled capture, blocks fresh admission, and replays suspension idempotently', async () => {
    const fixture = await startInstallationLifecycleFixture();
    const control = fixture.store();
    const admission = openCommitSnapshotStore(fixture.tenantDatabase);
    const entered = deferred();
    const abortController = new AbortController();
    const pending: Promise<unknown>[] = [];
    cleanup = async () => {
      abortController.abort();
      await Promise.allSettled(pending);
      await fixture.close();
    };

    const initial = await control.read();
    expect(
      await control.apply({
        deliveryId: randomUUID(),
        expectedRevision: initial.revision,
        expectedBinding: initial,
        observation: fixture.observation(),
      }),
    ).toMatchObject({ status: 'applied', state: 'active' });

    const repository = await fixture.admin.query<{ id: string }>(
      `SELECT id FROM "${fixture.schema}".repositories WHERE tenant_id=$1 AND github_repo_id=301`,
      [fixture.tenantId],
    );
    const repositoryId = repository.rows[0]!.id;
    const active = await control.read();

    let captureSignalAborted = false;
    const admissionPromise = admission.admit(
      {
        tenantId: fixture.tenantId,
        repositoryId,
        app: 'review',
        pullNumber: 7,
        expectedHeadSha: head,
        signal: abortController.signal,
      },
      async (_binding, signal) => {
        entered.resolve();
        await new Promise<never>((_, reject) => {
          const onAbort = () => {
            captureSignalAborted = true;
            reject(new Error('capture cancelled'));
          };
          if (signal.aborted) {
            onAbort();
            return;
          }
          signal.addEventListener('abort', onAbort, { once: true });
        });
        throw new Error('unreachable');
      },
    );
    pending.push(admissionPromise);

    await entered.promise;

    const suspensionDeliveryId = randomUUID();
    const suspension = fixture.observation({
      state: 'suspended',
      suspendedAt: '2026-11-13T12:00:00.000Z',
      repositories: [],
    });
    const suspensionPromise = control.apply({
      deliveryId: suspensionDeliveryId,
      expectedRevision: active.revision,
      expectedBinding: active,
      observation: suspension,
    });
    pending.push(suspensionPromise);

    expect(await waitForLifecycleLockWait(fixture)).toBe(true);

    abortController.abort();
    await expect(admissionPromise).rejects.toMatchObject({
      name: 'SnapshotAdmissionError',
      reason: 'unavailable',
    });
    expect(captureSignalAborted).toBe(true);

    const expectedSuspendedRevision = String(Number(active.revision) + 1);
    const suspended = await suspensionPromise;
    expect(suspended).toEqual({
      status: 'applied',
      revision: expectedSuspendedRevision,
      state: 'suspended',
    });

    const persisted = await fixture.admin.query<{
      pullRequests: number;
      snapshots: number;
      runs: number;
    }>(
      `SELECT
         (SELECT count(*)::int FROM "${fixture.schema}".pull_requests WHERE tenant_id=$1 AND repository_id=$2 AND github_pr_number=7) AS "pullRequests",
         (SELECT count(*)::int FROM "${fixture.schema}".commit_snapshots WHERE tenant_id=$1 AND repository_id=$2) AS snapshots,
         (SELECT count(*)::int FROM "${fixture.schema}".review_runs WHERE tenant_id=$1 AND repository_id=$2) AS runs`,
      [fixture.tenantId, repositoryId],
    );
    expect(persisted.rows[0]).toEqual({
      pullRequests: 0,
      snapshots: 0,
      runs: 0,
    });

    let freshCaptureRan = false;
    await expect(
      admission.admit(
        {
          tenantId: fixture.tenantId,
          repositoryId,
          app: 'review',
          pullNumber: 8,
          expectedHeadSha: head,
        },
        async () => {
          freshCaptureRan = true;
          return captureFor(8, 'Fresh admission after cancelled capture');
        },
      ),
    ).rejects.toMatchObject({ name: 'SnapshotAdmissionError', reason: 'missing_binding' });
    expect(freshCaptureRan).toBe(false);

    const receiptsBeforeReplay = await fixture.admin.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM "${fixture.schema}".installation_lifecycle_receipts`,
    );
    const replay = await control.apply({
      deliveryId: suspensionDeliveryId,
      expectedRevision: active.revision,
      expectedBinding: active,
      observation: suspension,
    });
    expect(replay).toEqual({
      status: 'replayed',
      revision: expectedSuspendedRevision,
      state: 'suspended',
    });
    expect(await control.read()).toMatchObject({
      revision: expectedSuspendedRevision,
      state: 'suspended',
    });
    const receiptsAfterReplay = await fixture.admin.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM "${fixture.schema}".installation_lifecycle_receipts`,
    );
    expect(receiptsAfterReplay.rows[0]!.count).toBe(receiptsBeforeReplay.rows[0]!.count);
  }, 60_000);
});
