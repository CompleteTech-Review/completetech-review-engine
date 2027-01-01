import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEVELOPER_FIXTURE_TENANT_ID,
  fixtureId,
} from '../../../packages/db/src/fixtures/billing-scenarios.ts';
import { inspectMockLedger } from '../../../packages/db/src/inspect-mock-ledger.ts';
import { openReviewExecutionStore } from '../../../packages/db/src/review-execution-store.ts';
import { startReviewExecutionFixture } from '../../../packages/db/test/support/review-execution-fixture.ts';

const enabled =
  process.env['DB_TESTS_REQUIRED'] === '1' || process.env['CTR_FIXTURE_TESTS'] === '1';

const TERMINAL_OUTCOMES = {
  failed: {
    status: 'failed',
    runStatus: 'failed',
    payload: {
      status: 'failed',
      decision: 'incomplete',
      result: null,
      publication: null,
      reason: 'execution_failed',
    },
  },
  incomplete: {
    status: 'incomplete',
    runStatus: 'blocked',
    payload: {
      status: 'incomplete',
      decision: 'incomplete',
      result: null,
      publication: null,
      reason: 'execution_incomplete',
    },
  },
  cancelled: {
    status: 'cancelled',
    runStatus: 'cancelled',
    payload: {
      status: 'cancelled',
      decision: 'incomplete',
      result: null,
      publication: null,
      reason: 'execution_cancelled',
    },
  },
};

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function withDeadline(promise, timeoutMs, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = globalThis.setTimeout(() => {
          reject(new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`));
        }, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) globalThis.clearTimeout(timer);
  }
}

describe.skipIf(!enabled)('competing terminal outcomes for one developer mock reservation', () => {
  let fixture;
  const tenantId = DEVELOPER_FIXTURE_TENANT_ID;
  const accountId = fixtureId('ledger:developer');
  const repositoryId = randomUUID();
  const pullRequestId = randomUUID();

  beforeAll(async () => {
    fixture = await startReviewExecutionFixture();
    const q = fixture.postgres.admin;
    const t = fixture.table;
    const organizationId = randomUUID();
    const installationId = randomUUID();
    await q.query(`GRANT SELECT ON ${t('usage_reservations')} TO mock_execution_service`);
    await q.query(
      `INSERT INTO ${t('tenants')}(id,slug,name) VALUES($1,'dev-mock-race','Developer')`,
      [tenantId],
    );
    await q.query(
      `INSERT INTO ${t('organizations')}(id,tenant_id,github_org_id,login) VALUES($1,$2,1,'fixture')`,
      [organizationId, tenantId],
    );
    await q.query(
      `INSERT INTO ${t('installations')}(id,tenant_id,organization_id,github_installation_id,app_slug) VALUES($1,$2,$3,1,'completetech-review')`,
      [installationId, tenantId, organizationId],
    );
    await q.query(
      `INSERT INTO ${t('repositories')}(id,tenant_id,organization_id,installation_id,github_repo_id,full_name) VALUES($1,$2,$3,$4,1,'fixture/repo')`,
      [repositoryId, tenantId, organizationId, installationId],
    );
    await q.query(
      `INSERT INTO ${t('pull_requests')}(id,tenant_id,repository_id,github_pr_number,title,author_login,base_ref,head_ref,state) VALUES($1,$2,$3,1,'Fixture','fixture','main','branch','open')`,
      [pullRequestId, tenantId, repositoryId],
    );
    await q.query(
      `INSERT INTO ${t('usage_ledger_accounts')}(id,tenant_id,review_unit_balance,safety_reserve_units) VALUES($1,$2,20,0)`,
      [accountId, tenantId],
    );
  }, 30_000);

  afterAll(async () => {
    await fixture?.close();
  });

  async function seed() {
    const q = fixture.postgres.admin;
    const t = fixture.table;
    const snapshotId = randomUUID();
    const runId = randomUUID();
    const headSha = randomUUID().replaceAll('-', '') + 'b'.repeat(8);
    await q.query(
      `INSERT INTO ${t('commit_snapshots')}(id,tenant_id,repository_id,pull_request_id,head_sha,files) VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
      [
        snapshotId,
        tenantId,
        repositoryId,
        pullRequestId,
        headSha,
        JSON.stringify([{ path: 'src/a.ts', content: 'export const a = 1;' }]),
      ],
    );
    await q.query(
      `INSERT INTO ${t('review_runs')}(id,tenant_id,repository_id,pull_request_id,commit_snapshot_id,head_sha) VALUES($1,$2,$3,$4,$5,$6)`,
      [runId, tenantId, repositoryId, pullRequestId, snapshotId, headSha],
    );
    await q.query(
      `INSERT INTO ${t('usage_reservations')}(tenant_id,account_id,review_run_id,idempotency_key,requested_units,requested_cost_micros) VALUES($1,$2,$3,$4,1,0)`,
      [tenantId, accountId, runId, `developer-mock-review:${runId}`],
    );
    const request = {
      tenantId,
      runId,
      expectedHeadSha: headSha,
      expectedRepository: 'fixture/repo',
      expectedPullRequestNumber: 1,
      configuration: {
        mode: 'mock',
        configurationVersion: 'mock-v1',
        model: 'ctr-mock/heuristic-v1',
        timeoutMs: 10_000,
      },
    };
    return {
      runId,
      headSha,
      request,
      store: openReviewExecutionStore(fixture.database),
    };
  }

  async function waitForAdvisoryLockWaiter(timeoutMs = 2_500) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const waiting = await fixture.postgres.admin.query(
        `SELECT count(*)::int AS count
           FROM pg_catalog.pg_stat_activity
          WHERE usename = 'mock_execution_service'
            AND datname = current_database()
            AND state = 'active'
            AND wait_event_type = 'Lock'
            AND query LIKE '%pg_advisory_xact_lock%'`,
      );
      if (waiting.rows[0]?.count > 0) return;
      await new Promise((resolve) => {
        const timer = globalThis.setTimeout(resolve, 10);
        timer.unref?.();
      });
    }
    throw new Error(
      `Timed out after ${timeoutMs}ms waiting for second caller to block on advisory lock`,
    );
  }

  async function observePersistedEvidence(run, winner, receipt) {
    const q = fixture.postgres.admin;
    const t = fixture.table;
    const counts = await q.query(
      `SELECT
         (SELECT count(*)::int FROM ${t('usage_reservations')} WHERE tenant_id=$1 AND review_run_id=$2) AS reservations,
         (SELECT count(*)::int FROM ${t('review_execution_evidence')} WHERE tenant_id=$1 AND review_run_id=$2) AS receipts,
         (SELECT count(*)::int FROM ${t('usage_events')} WHERE tenant_id=$1 AND review_run_id=$2) AS events`,
      [tenantId, run.runId],
    );
    expect(counts.rows[0]).toEqual({ reservations: 1, receipts: 1, events: 1 });

    const joined = await q.query(
      `SELECT r.status AS run_status,
              r.decision AS run_decision,
              e.execution_status,
              e.decision AS receipt_decision,
              e.evidence_digest,
              e.outcome,
              c.id AS reservation_id,
              c.tenant_id AS reservation_tenant_id,
              c.account_id AS reservation_account_id,
              c.review_run_id AS reservation_run_id,
              c.idempotency_key AS reservation_key,
              c.requested_units::text AS reservation_units,
              c.requested_cost_micros::text AS reservation_cost_micros,
              c.status AS reservation_status,
              u.id AS event_id,
              u.tenant_id AS event_tenant_id,
              u.reservation_id AS event_reservation_id,
              u.review_run_id AS event_run_id,
              u.kind AS event_kind,
              u.units::text AS event_units,
              u.cost_micros::text AS event_cost_micros,
              u.idempotency_key AS event_key,
              u.details AS event_details
         FROM ${t('review_runs')} r
         JOIN ${t('review_execution_evidence')} e ON e.tenant_id=r.tenant_id AND e.review_run_id=r.id
         JOIN ${t('usage_reservations')} c ON c.tenant_id=r.tenant_id AND c.review_run_id=r.id
         JOIN ${t('usage_events')} u ON u.tenant_id=r.tenant_id AND u.review_run_id=r.id
        WHERE r.tenant_id=$1 AND r.id=$2`,
      [tenantId, run.runId],
    );
    expect(joined.rows).toHaveLength(1);
    const row = joined.rows[0];
    expect(row).toMatchObject({
      run_status: winner.runStatus,
      run_decision: 'incomplete',
      execution_status: winner.status,
      receipt_decision: 'incomplete',
      evidence_digest: receipt.evidenceDigest,
      outcome: winner.payload,
      reservation_tenant_id: tenantId,
      reservation_account_id: accountId,
      reservation_run_id: run.runId,
      reservation_key: `developer-mock-review:${run.runId}`,
      reservation_units: '1.0000',
      reservation_cost_micros: '0',
      reservation_status: 'reserved',
      event_tenant_id: tenantId,
      event_reservation_id: row.reservation_id,
      event_run_id: run.runId,
      event_kind: 'review',
      event_units: '1.0000',
      event_cost_micros: '0',
      event_key: `developer-mock-usage:${run.runId}`,
      event_details: {
        contract: 'developer-mock-v1',
        execution_status: winner.status,
        evidence_digest: receipt.evidenceDigest,
      },
    });

    const inspector = await fixture.postgres.admin.connect();
    try {
      await inspector.query(`SET search_path TO "${fixture.schema}"`);
      const inspected = await inspectMockLedger(inspector, run.runId);
      expect(inspected).toHaveLength(1);
      expect(inspected[0]).toMatchObject({
        id: row.event_id,
        tenant_id: tenantId,
        reservation_id: row.reservation_id,
        review_run_id: run.runId,
        kind: 'review',
        units: '1.0000',
        cost_micros: '0',
        idempotency_key: `developer-mock-usage:${run.runId}`,
        details: {
          contract: 'developer-mock-v1',
          execution_status: winner.status,
          evidence_digest: receipt.evidenceDigest,
        },
      });
      return inspected;
    } finally {
      inspector.release();
    }
  }

  async function assertReplayMatches(run, winner, receipt, alternateOutcome, beforeReplay) {
    let replayCalls = 0;
    const replay = await run.store.run(run.request, async () => {
      replayCalls += 1;
      return alternateOutcome.payload;
    });
    expect(replayCalls).toBe(0);
    expect(replay).toMatchObject({
      runId: run.runId,
      headSha: run.headSha,
      replayed: true,
      evidenceDigest: receipt.evidenceDigest,
      outcome: winner.payload,
    });
    const afterReplay = await observePersistedEvidence(run, winner, receipt);
    expect(afterReplay).toEqual(beforeReplay);
  }

  it.each([
    { winner: TERMINAL_OUTCOMES.failed, contender: TERMINAL_OUTCOMES.incomplete },
    { winner: TERMINAL_OUTCOMES.incomplete, contender: TERMINAL_OUTCOMES.failed },
  ])(
    'commits $winner.status while a waiting caller offers $contender.status and replays $winner.status',
    async ({ winner, contender }) => {
      const run = await seed();
      const firstEntered = createDeferred();
      const releaseFirst = createDeferred();
      let firstCalls = 0;
      let secondCalls = 0;
      let firstPromise;
      let secondPromise;

      try {
        firstPromise = run.store.run(run.request, async () => {
          firstCalls += 1;
          firstEntered.resolve();
          await withDeadline(releaseFirst.promise, 5_000, 'release first callback');
          return winner.payload;
        });

        await withDeadline(firstEntered.promise, 5_000, 'first callback entry');

        secondPromise = run.store.run(run.request, async () => {
          secondCalls += 1;
          return contender.payload;
        });

        await waitForAdvisoryLockWaiter();
        releaseFirst.resolve();

        const [firstResult, secondResult] = await withDeadline(
          Promise.all([firstPromise, secondPromise]),
          10_000,
          'competing callers to settle',
        );

        expect(firstCalls).toBe(1);
        expect(secondCalls).toBe(0);
        expect(firstResult).toMatchObject({
          runId: run.runId,
          headSha: run.headSha,
          replayed: false,
          outcome: winner.payload,
        });
        expect(secondResult).toMatchObject({
          runId: run.runId,
          headSha: run.headSha,
          replayed: true,
          evidenceDigest: firstResult.evidenceDigest,
          outcome: winner.payload,
        });

        const inspected = await observePersistedEvidence(run, winner, firstResult);
        await assertReplayMatches(run, winner, firstResult, contender, inspected);
      } finally {
        releaseFirst.resolve();
        await Promise.allSettled([firstPromise, secondPromise].filter(Boolean));
      }
    },
    30_000,
  );

  it('rolls back the first writer so a waiting caller finishes and posts the single usage event', async () => {
    const run = await seed();
    const winner = TERMINAL_OUTCOMES.cancelled;
    const alternate = TERMINAL_OUTCOMES.failed;
    const firstEntered = createDeferred();
    const releaseFirst = createDeferred();
    let firstCalls = 0;
    let secondCalls = 0;
    let firstPromise;
    let secondPromise;

    try {
      firstPromise = run.store.run(run.request, async () => {
        firstCalls += 1;
        firstEntered.resolve();
        await withDeadline(releaseFirst.promise, 5_000, 'release failing callback');
        throw new Error('simulated first-writer rollback');
      });

      await withDeadline(firstEntered.promise, 5_000, 'first callback entry');

      secondPromise = run.store.run(run.request, async () => {
        secondCalls += 1;
        return winner.payload;
      });

      await waitForAdvisoryLockWaiter();
      releaseFirst.resolve();

      const [firstResult, secondResult] = await withDeadline(
        Promise.allSettled([firstPromise, secondPromise]),
        10_000,
        'rollback and waiting caller to settle',
      );

      expect(firstCalls).toBe(1);
      expect(secondCalls).toBe(1);
      expect(firstResult.status).toBe('rejected');
      expect(firstResult.reason).toMatchObject({ reason: 'unavailable' });
      expect(secondResult.status).toBe('fulfilled');
      expect(secondResult.value).toMatchObject({
        runId: run.runId,
        headSha: run.headSha,
        replayed: false,
        outcome: winner.payload,
      });

      const inspected = await observePersistedEvidence(run, winner, secondResult.value);
      await assertReplayMatches(run, winner, secondResult.value, alternate, inspected);
    } finally {
      releaseFirst.resolve();
      await Promise.allSettled([firstPromise, secondPromise].filter(Boolean));
    }
  }, 30_000);
});
