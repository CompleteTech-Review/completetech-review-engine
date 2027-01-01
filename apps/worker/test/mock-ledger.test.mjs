import { createAgentManifestRegistry } from '../../../packages/db/src/agent-manifest-registry.ts';
import { createMockAgentBinding } from '../../../packages/db/src/mock-agent-binding.ts';
import { openReviewExecutionStore } from '../../../packages/db/src/review-execution-store.ts';
import { observedManifest } from './support/observed-manifest.mjs';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEVELOPER_FIXTURE_TENANT_ID,
  fixtureId,
} from '../../../packages/db/src/fixtures/billing-scenarios.ts';
import { startReviewExecutionFixture } from '../../../packages/db/test/support/review-execution-fixture.ts';
import { prepareReview } from '../src/activities.js';
import { createMockReviewExecutor } from '../src/mock-execution.js';
import { inspectMockLedger } from '../../../packages/db/src/inspect-mock-ledger.ts';

const enabled =
  process.env['DB_TESTS_REQUIRED'] === '1' || process.env['CTR_FIXTURE_TESTS'] === '1';
describe.skipIf(!enabled)('developer mock usage on the real worker', () => {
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
    await q.query(`INSERT INTO ${t('tenants')}(id,slug,name) VALUES($1,'dev-mock','Developer')`, [
      tenantId,
    ]);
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
  }, 30000);
  afterAll(async () => {
    await fixture?.close();
  });

  async function seed(reserve = true, timeoutMs = 10000) {
    const q = fixture.postgres.admin;
    const t = fixture.table;
    const snapshotId = randomUUID();
    const runId = randomUUID();
    const headSha = randomUUID().replaceAll('-', '') + 'a'.repeat(8);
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
    if (reserve)
      await q.query(
        `INSERT INTO ${t('usage_reservations')}(tenant_id,account_id,review_run_id,idempotency_key,requested_units,requested_cost_micros) VALUES($1,$2,$3,$4,1,0)`,
        [tenantId, accountId, runId, `developer-mock-review:${runId}`],
      );
    const prepared = await prepareReview({
      tenantId,
      repository: 'fixture/repo',
      pullRequestNumber: 1,
      headSha,
      persistedRunId: runId,
    });
    const configuration = {
      tenantId,
      connectionString: fixture.serviceConnectionString,
      schema: fixture.schema,
      execution: {
        mode: 'mock',
        configurationVersion: 'mock-v1',
        model: 'ctr-mock/heuristic-v1',
        timeoutMs,
      },
    };
    return {
      runId,
      prepared,
      configuration,
      executor: createMockReviewExecutor(configuration, fixture.database),
    };
  }
  it('does not grant the execution role ledger mutation or direct trigger access', async () => {
    const permissions = await fixture.postgres.admin.query(
      `SELECT has_table_privilege('mock_execution_service',$1,'INSERT') AS insert_event,
              has_table_privilege('mock_execution_service',$2,'UPDATE') AS update_reservation,
              has_function_privilege('mock_execution_service',$3,'EXECUTE') AS execute_trigger`,
      [
        `${fixture.schema}.usage_events`,
        `${fixture.schema}.usage_reservations`,
        `${fixture.schema}.post_developer_mock_usage()`,
      ],
    );
    expect(permissions.rows[0]).toEqual({
      insert_event: false,
      update_reservation: false,
      execute_trigger: false,
    });
  });
  it('atomically posts a run-bound synthetic usage event and replays without another event', async () => {
    const run = await seed();
    const first = await run.executor.execute(run.prepared);
    expect(first.status).toBe('completed');
    expect((await run.executor.execute(run.prepared)).replayed).toBe(true);
    const events = await fixture.postgres.admin.query(
      `SELECT e.tenant_id,e.review_run_id,e.reservation_id,e.kind,e.units::text,e.cost_micros::text,e.idempotency_key,e.details,r.review_run_id AS reservation_run FROM ${fixture.table('usage_events')} e JOIN ${fixture.table('usage_reservations')} r ON r.id=e.reservation_id WHERE e.review_run_id=$1`,
      [run.runId],
    );
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0]).toMatchObject({
      tenant_id: tenantId,
      review_run_id: run.runId,
      reservation_run: run.runId,
      kind: 'review',
      units: '1.0000',
      cost_micros: '0',
      idempotency_key: `developer-mock-usage:${run.runId}`,
      details: {
        contract: 'developer-mock-v1',
        execution_status: 'completed',
        evidence_digest: first.evidenceDigest,
      },
    });
    await expect(
      fixture.postgres.admin.query(
        `DELETE FROM ${fixture.table('usage_events')} WHERE review_run_id=$1`,
        [run.runId],
      ),
    ).rejects.toThrow();
  }, 30000);
  it('inspects only committed usage posted by distinct store executions', async () => {
    const first = await seed();
    const second = await seed();
    const rolledBack = await seed();
    const store = openReviewExecutionStore(fixture.database);
    const requestFor = (run) => ({
      tenantId,
      runId: run.runId,
      expectedHeadSha: run.prepared.headSha,
      expectedRepository: 'fixture/repo',
      expectedPullRequestNumber: 1,
      configuration: run.configuration.execution,
    });
    const outcome = {
      status: 'failed',
      decision: 'incomplete',
      result: null,
      publication: null,
      reason: 'execution_failed',
    };

    const firstReceipt = await store.run(requestFor(first), async () => outcome);
    const inspector = await fixture.postgres.admin.connect();
    await inspector.query(`SET search_path TO "${fixture.schema}"`);
    let rollbacks = 0;
    try {
      const beforeReplay = await inspectMockLedger(inspector, first.runId);
      const replay = await store.run(requestFor(first), async () => {
        throw new Error('replay must not execute');
      });
      const secondReceipt = await store.run(requestFor(second), async () => outcome);
      await expect(
        store.run(requestFor(rolledBack), async () => {
          rollbacks += 1;
          throw new Error('rollback before receipt');
        }),
      ).rejects.toMatchObject({ reason: 'unavailable' });
      expect(rollbacks).toBe(1);

      const firstRows = await inspectMockLedger(inspector, first.runId);
      const secondRows = await inspectMockLedger(inspector, second.runId);
      expect(replay).toMatchObject({ replayed: true, evidenceDigest: firstReceipt.evidenceDigest });
      expect(firstRows).toEqual(beforeReplay);
      expect(firstRows).toHaveLength(1);
      expect(secondRows).toHaveLength(1);
      for (const [rows, run, receipt] of [
        [firstRows, first, firstReceipt],
        [secondRows, second, secondReceipt],
      ]) {
        expect(rows[0]).toMatchObject({
          tenant_id: tenantId,
          review_run_id: run.runId,
          reservation_id: expect.any(String),
          kind: 'review',
          units: '1.0000',
          cost_micros: '0',
          idempotency_key: `developer-mock-usage:${run.runId}`,
          details: { execution_status: 'failed' },
        });
        expect(rows[0].id).toBeTruthy();
        expect(receipt.replayed).toBe(false);
      }
      const links = await fixture.postgres.admin.query(
        `SELECT id,review_run_id FROM ${fixture.table('usage_reservations')} WHERE id=ANY($1::uuid[])`,
        [[firstRows[0].reservation_id, secondRows[0].reservation_id]],
      );
      expect(links.rows).toEqual(
        expect.arrayContaining([
          { id: firstRows[0].reservation_id, review_run_id: first.runId },
          { id: secondRows[0].reservation_id, review_run_id: second.runId },
        ]),
      );
      expect(firstRows[0].id).not.toBe(secondRows[0].id);
      expect(firstRows[0].reservation_id).not.toBe(secondRows[0].reservation_id);
      expect(await inspectMockLedger(inspector, randomUUID())).toEqual([]);
      expect(await inspectMockLedger(inspector, rolledBack.runId)).toEqual([]);

      const retryReceipt = await store.run(requestFor(rolledBack), async () => outcome);
      expect(retryReceipt.replayed).toBe(false);
      const retriedRows = await inspectMockLedger(inspector, rolledBack.runId);
      expect(retriedRows).toHaveLength(1);
      expect(retriedRows[0]).toMatchObject({
        review_run_id: rolledBack.runId,
        idempotency_key: `developer-mock-usage:${rolledBack.runId}`,
        units: '1.0000',
        cost_micros: '0',
      });
    } finally {
      inspector.release();
    }
  }, 30000);
  it('rejects crossed run and expected-head bindings without consuming reservations or returning the wrong receipt', async () => {
    const first = await seed();
    const second = await seed();
    expect(first.runId).not.toBe(second.runId);
    expect(first.prepared.headSha).not.toBe(second.prepared.headSha);
    expect(first.prepared.pullRequestNumber).toBe(second.prepared.pullRequestNumber);

    const store = openReviewExecutionStore(fixture.database);
    const requestFor = (run, expectedHeadSha = run.prepared.headSha) => ({
      tenantId,
      runId: run.runId,
      expectedHeadSha,
      expectedRepository: 'fixture/repo',
      expectedPullRequestNumber: run.prepared.pullRequestNumber,
      configuration: run.configuration.execution,
    });
    const outcome = {
      status: 'failed',
      decision: 'incomplete',
      result: null,
      publication: null,
      reason: 'execution_failed',
    };

    const reservations = await fixture.postgres.admin.query(
      `SELECT id, review_run_id, status FROM ${fixture.table('usage_reservations')}
       WHERE tenant_id=$1 AND review_run_id=ANY($2::uuid[])`,
      [tenantId, [first.runId, second.runId]],
    );
    const reservationFor = new Map(reservations.rows.map((row) => [row.review_run_id, row.id]));
    const firstReservationId = reservationFor.get(first.runId);
    const secondReservationId = reservationFor.get(second.runId);
    expect(firstReservationId).toBeTruthy();
    expect(secondReservationId).toBeTruthy();
    expect(firstReservationId).not.toBe(secondReservationId);

    const readState = async (runId) => {
      const state = await fixture.postgres.admin.query(
        `SELECT r.status,
                (SELECT count(*)::int FROM ${fixture.table('usage_reservations')} ur
                 WHERE ur.tenant_id=$1 AND ur.review_run_id=r.id AND ur.status='reserved') AS open_reservations,
                (SELECT count(*)::int FROM ${fixture.table('review_execution_evidence')} e
                 WHERE e.tenant_id=$1 AND e.review_run_id=r.id) AS receipts
         FROM ${fixture.table('review_runs')} r
         WHERE r.tenant_id=$1 AND r.id=$2`,
        [tenantId, runId],
      );
      return state.rows[0];
    };

    let mismatchedInvocations = 0;
    const forbiddenOperation = async () => {
      mismatchedInvocations += 1;
      throw new Error('crossed binding must not invoke executor');
    };
    const assertCrossedRejected = async () => {
      await expect(
        store.run(requestFor(first, second.prepared.headSha), forbiddenOperation),
      ).rejects.toMatchObject({ name: 'TenantDatabaseError', reason: 'unavailable' });
      await expect(
        store.run(requestFor(second, first.prepared.headSha), forbiddenOperation),
      ).rejects.toMatchObject({ name: 'TenantDatabaseError', reason: 'unavailable' });
      expect(mismatchedInvocations).toBe(0);
    };

    const inspector = await fixture.postgres.admin.connect();
    await inspector.query(`SET search_path TO "${fixture.schema}"`);
    try {
      // Phase 1: before either run executes.
      await assertCrossedRejected();
      expect(await inspectMockLedger(inspector, first.runId)).toEqual([]);
      expect(await inspectMockLedger(inspector, second.runId)).toEqual([]);
      expect(await readState(first.runId)).toEqual({
        status: 'admitted',
        open_reservations: 1,
        receipts: 0,
      });
      expect(await readState(second.runId)).toEqual({
        status: 'admitted',
        open_reservations: 1,
        receipts: 0,
      });

      // Phase 2: after first commits, while second is still admitted.
      const firstReceipt = await store.run(requestFor(first), async () => outcome);
      expect(firstReceipt.replayed).toBe(false);
      expect(firstReceipt.runId).toBe(first.runId);
      expect(firstReceipt.headSha).toBe(first.prepared.headSha);

      const firstInitialRows = await inspectMockLedger(inspector, first.runId);
      expect(firstInitialRows).toHaveLength(1);
      expect(firstInitialRows[0]).toMatchObject({
        tenant_id: tenantId,
        review_run_id: first.runId,
        reservation_id: firstReservationId,
        kind: 'review',
        units: '1.0000',
        cost_micros: '0',
        idempotency_key: `developer-mock-usage:${first.runId}`,
        details: {
          contract: 'developer-mock-v1',
          execution_status: 'failed',
          evidence_digest: firstReceipt.evidenceDigest,
        },
      });
      expect(await inspectMockLedger(inspector, second.runId)).toEqual([]);

      await assertCrossedRejected();
      const firstMidRetry = await store.run(requestFor(first), async () => {
        throw new Error('replay must not execute');
      });
      expect(firstMidRetry).toMatchObject({
        replayed: true,
        runId: first.runId,
        headSha: first.prepared.headSha,
        evidenceDigest: firstReceipt.evidenceDigest,
      });
      expect(await inspectMockLedger(inspector, first.runId)).toEqual(firstInitialRows);
      expect(await inspectMockLedger(inspector, second.runId)).toEqual([]);
      expect(await readState(second.runId)).toEqual({
        status: 'admitted',
        open_reservations: 1,
        receipts: 0,
      });

      // Phase 3: after both runs commit, interleave crossed and valid retries.
      const secondReceipt = await store.run(requestFor(second), async () => outcome);
      expect(secondReceipt.replayed).toBe(false);
      expect(secondReceipt.runId).toBe(second.runId);
      expect(secondReceipt.headSha).toBe(second.prepared.headSha);
      expect(secondReceipt.evidenceDigest).not.toBe(firstReceipt.evidenceDigest);

      const secondInitialRows = await inspectMockLedger(inspector, second.runId);
      expect(secondInitialRows).toHaveLength(1);
      expect(secondInitialRows[0]).toMatchObject({
        tenant_id: tenantId,
        review_run_id: second.runId,
        reservation_id: secondReservationId,
        kind: 'review',
        units: '1.0000',
        cost_micros: '0',
        idempotency_key: `developer-mock-usage:${second.runId}`,
        details: {
          contract: 'developer-mock-v1',
          execution_status: 'failed',
          evidence_digest: secondReceipt.evidenceDigest,
        },
      });
      expect(secondInitialRows[0].id).not.toBe(firstInitialRows[0].id);

      await assertCrossedRejected();
      const secondRetry = await store.run(requestFor(second), async () => {
        throw new Error('replay must not execute');
      });
      await assertCrossedRejected();
      const firstRetry = await store.run(requestFor(first), async () => {
        throw new Error('replay must not execute');
      });

      expect(firstRetry).toMatchObject({
        replayed: true,
        runId: first.runId,
        headSha: first.prepared.headSha,
        evidenceDigest: firstReceipt.evidenceDigest,
      });
      expect(secondRetry).toMatchObject({
        replayed: true,
        runId: second.runId,
        headSha: second.prepared.headSha,
        evidenceDigest: secondReceipt.evidenceDigest,
      });
      expect(await inspectMockLedger(inspector, first.runId)).toEqual(firstInitialRows);
      expect(await inspectMockLedger(inspector, second.runId)).toEqual(secondInitialRows);
      expect(await readState(first.runId)).toEqual({
        status: 'failed',
        open_reservations: 1,
        receipts: 1,
      });
      expect(await readState(second.runId)).toEqual({
        status: 'failed',
        open_reservations: 1,
        receipts: 1,
      });
      expect(mismatchedInvocations).toBe(0);
    } finally {
      inspector.release();
    }
  }, 30000);
  it('posts exactly one zero-cost event for an observed mock receipt and replay', async () => {
    const run = await seed();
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
      registrar: 'owned-ledger',
    });
    const { id, checksum } = await registry.register(observedManifest);
    const executor = createMockReviewExecutor(
      run.configuration,
      fixture.database,
      undefined,
      createMockAgentBinding(registry, { id, checksum }),
    );
    const first = await executor.execute(run.prepared);
    expect(first.status).toBe('completed');
    expect((await executor.execute(run.prepared)).replayed).toBe(true);
    const posted = await fixture.postgres.admin.query(
      `SELECT r.configuration->>'configurationVersion' AS version, e.units::text, e.cost_micros::text,
       e.details->>'evidence_digest' AS digest FROM ${fixture.table('review_execution_evidence')} r
       JOIN ${fixture.table('usage_events')} e ON (e.tenant_id,e.review_run_id)=(r.tenant_id,r.review_run_id)
       WHERE r.tenant_id=$1 AND r.review_run_id=$2`,
      [tenantId, run.runId],
    );
    expect(posted.rows).toEqual([
      {
        version: 'mock-observed-v1',
        units: '1.0000',
        cost_micros: '0',
        digest: first.evidenceDigest,
      },
    ]);
  }, 30000);

  it('serializes concurrent execution retries into one receipt and one usage event', async () => {
    const run = await seed();
    const results = await Promise.allSettled([
      run.executor.execute(run.prepared),
      run.executor.execute(run.prepared),
    ]);
    // A duplicate may hit the checked database's bounded lock wait; it must be
    // safely retryable after the winning execution commits.
    expect(results.some((result) => result.status === 'fulfilled')).toBe(true);
    const retry = await run.executor.execute(run.prepared);
    expect(retry.replayed).toBe(true);
    for (const result of results) {
      if (result.status === 'fulfilled') {
        expect(result.value.evidenceDigest).toBe(retry.evidenceDigest);
      }
    }
    const retained = await fixture.postgres.admin.query(
      `SELECT
         (SELECT count(*)::int FROM ${fixture.table('usage_reservations')} WHERE tenant_id=$1 AND review_run_id=$2) AS reservations,
         (SELECT count(*)::int FROM ${fixture.table('review_execution_evidence')} WHERE tenant_id=$1 AND review_run_id=$2) AS receipts,
         (SELECT count(*)::int FROM ${fixture.table('usage_events')} WHERE tenant_id=$1 AND review_run_id=$2) AS events`,
      [tenantId, run.runId],
    );
    expect(retained.rows[0]).toEqual({ reservations: 1, receipts: 1, events: 1 });
  }, 30000);

  it('protects committed usage against update, truncate and cascading reservation deletion', async () => {
    const run = await seed();
    await run.executor.execute(run.prepared);
    for (const sql of [
      `UPDATE ${fixture.table('usage_events')} SET units=0 WHERE review_run_id=$1`,
      `DELETE FROM ${fixture.table('usage_reservations')} WHERE review_run_id=$1`,
    ]) {
      await expect(fixture.postgres.admin.query(sql, [run.runId])).rejects.toThrow();
    }
    await expect(
      fixture.postgres.admin.query(`TRUNCATE ${fixture.table('usage_events')}`),
    ).rejects.toThrow();
    const retained = await fixture.postgres.admin.query(
      `SELECT e.units::text, e.cost_micros::text FROM ${fixture.table('usage_events')} e
       JOIN ${fixture.table('usage_reservations')} r ON r.id=e.reservation_id
       WHERE e.tenant_id=$1 AND e.review_run_id=$2 AND r.review_run_id=$2`,
      [tenantId, run.runId],
    );
    expect(retained.rows).toEqual([{ units: '1.0000', cost_micros: '0' }]);
  }, 30000);

  it.each([
    { status: 'failed', reason: 'execution_failed', runStatus: 'failed' },
    { status: 'incomplete', reason: 'execution_incomplete', runStatus: 'blocked' },
    { status: 'cancelled', reason: 'execution_cancelled', runStatus: 'cancelled' },
  ])(
    'commits and replays the $status terminal outcome with one ledger event',
    async (terminal) => {
      const run = await seed();
      const store = openReviewExecutionStore(fixture.database);
      const request = {
        tenantId,
        runId: run.runId,
        expectedHeadSha: run.prepared.headSha,
        expectedRepository: 'fixture/repo',
        expectedPullRequestNumber: 1,
        configuration: run.configuration.execution,
      };
      let executions = 0;
      const operation = async () => {
        executions += 1;
        return {
          status: terminal.status,
          decision: 'incomplete',
          result: null,
          publication: null,
          reason: terminal.reason,
        };
      };

      const first = await store.run(request, operation);
      const replay = await store.run(request, operation);
      expect(first.replayed).toBe(false);
      expect(replay).toMatchObject({ replayed: true, evidenceDigest: first.evidenceDigest });
      expect(replay.outcome).toMatchObject({ status: terminal.status, reason: terminal.reason });
      expect(executions).toBe(1);

      const retained = await fixture.postgres.admin.query(
        `SELECT r.status, e.outcome->>'reason' AS receipt_reason, e.evidence_digest,
              u.tenant_id, u.review_run_id, u.reservation_id, u.kind,
              u.units::text, u.cost_micros::text, u.details,
              c.review_run_id AS reservation_run
       FROM ${fixture.table('review_runs')} r
       JOIN ${fixture.table('review_execution_evidence')} e ON e.review_run_id=r.id
       JOIN ${fixture.table('usage_events')} u ON u.review_run_id=r.id
       JOIN ${fixture.table('usage_reservations')} c ON c.id=u.reservation_id
       WHERE r.tenant_id=$1 AND r.id=$2`,
        [tenantId, run.runId],
      );
      expect(retained.rows).toHaveLength(1);
      expect(retained.rows[0]).toMatchObject({
        status: terminal.runStatus,
        receipt_reason: terminal.reason,
        evidence_digest: first.evidenceDigest,
        tenant_id: tenantId,
        review_run_id: run.runId,
        reservation_run: run.runId,
        kind: 'review',
        units: '1.0000',
        cost_micros: '0',
        details: {
          contract: 'developer-mock-v1',
          execution_status: terminal.status,
          evidence_digest: first.evidenceDigest,
        },
      });
      expect(retained.rows[0].reservation_id).toBeTruthy();
    },
    30000,
  );

  it('rejects missing reservations and rolls back aborted execution', async () => {
    const missing = await seed(false);
    await expect(missing.executor.execute(missing.prepared)).rejects.toThrow();
    const cancelled = await seed();
    const signal = globalThis.AbortSignal.abort();
    await expect(cancelled.executor.execute(cancelled.prepared, signal)).rejects.toThrow();
    const events = await fixture.postgres.admin.query(
      `SELECT count(*)::int AS count FROM ${fixture.table('usage_events')} WHERE review_run_id=ANY($1::uuid[])`,
      [[missing.runId, cancelled.runId]],
    );
    expect(events.rows[0].count).toBe(0);
    expect((await cancelled.executor.execute(cancelled.prepared)).status).toBe('completed');
  }, 30000);
  it('retains timed out attempts and rolls back a failed posting', async () => {
    const timedOut = await seed(true, 1);
    const outcome = await timedOut.executor.execute(timedOut.prepared);
    expect(outcome.status).toBe('timed_out');
    const recorded = await fixture.postgres.admin.query(
      `SELECT units::text,cost_micros::text,details FROM ${fixture.table('usage_events')} WHERE review_run_id=$1`,
      [timedOut.runId],
    );
    expect(recorded.rows).toHaveLength(1);
    expect(recorded.rows[0]).toMatchObject({
      units: '1.0000',
      cost_micros: '0',
      details: { execution_status: 'timed_out' },
    });

    const run = await seed();
    const schema = fixture.schema;
    await fixture.postgres.admin.query(
      `CREATE FUNCTION "${schema}".reject_mock_usage() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test failure'; END $$`,
    );
    await fixture.postgres.admin.query(
      `CREATE TRIGGER reject_mock_usage BEFORE INSERT ON ${fixture.table('usage_events')} FOR EACH ROW EXECUTE FUNCTION "${schema}".reject_mock_usage()`,
    );
    try {
      await expect(run.executor.execute(run.prepared)).rejects.toThrow();
      const state = await fixture.postgres.admin.query(
        `SELECT r.status,(SELECT count(*)::int FROM ${fixture.table('review_execution_evidence')} e WHERE e.review_run_id=r.id) AS receipts,(SELECT count(*)::int FROM ${fixture.table('usage_events')} e WHERE e.review_run_id=r.id) AS events FROM ${fixture.table('review_runs')} r WHERE r.id=$1`,
        [run.runId],
      );
      expect(state.rows[0]).toEqual({ status: 'admitted', receipts: 0, events: 0 });
    } finally {
      await fixture.postgres.admin.query(
        `DROP TRIGGER reject_mock_usage ON ${fixture.table('usage_events')}`,
      );
      await fixture.postgres.admin.query(`DROP FUNCTION "${schema}".reject_mock_usage()`);
    }
    expect((await run.executor.execute(run.prepared)).status).toBe('completed');
  }, 30000);
});
