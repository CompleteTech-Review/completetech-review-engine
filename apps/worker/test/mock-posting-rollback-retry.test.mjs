import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEVELOPER_FIXTURE_TENANT_ID,
  fixtureId,
} from '../../../packages/db/src/fixtures/billing-scenarios.ts';
import { inspectMockLedger } from '../../../packages/db/src/inspect-mock-ledger.ts';
import { openReviewExecutionStore } from '../../../packages/db/src/review-execution-store.ts';
import { openTenantDatabase } from '../../../packages/db/src/tenant-database.ts';
import { startReviewExecutionFixture } from '../../../packages/db/test/support/review-execution-fixture.ts';
import { prepareReview } from '../src/activities.js';

const enabled =
  process.env['DB_TESTS_REQUIRED'] === '1' || process.env['CTR_FIXTURE_TESTS'] === '1';

describe.skipIf(!enabled)(
  'developer mock usage recovery across execution store replacement',
  () => {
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

    function openStoreDatabase() {
      return openTenantDatabase({
        connectionString: fixture.serviceConnectionString,
        schema: fixture.schema,
        maxConnections: 2,
        transactionTimeoutMs: 30_000,
      });
    }

    async function seedRun() {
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
      const request = {
        tenantId,
        runId,
        expectedHeadSha: prepared.headSha,
        expectedRepository: 'fixture/repo',
        expectedPullRequestNumber: 1,
        configuration: {
          mode: 'mock',
          configurationVersion: 'mock-v1',
          model: 'ctr-mock/heuristic-v1',
          timeoutMs: 10000,
        },
      };
      return { runId, request };
    }

    async function readReservation(client, runId) {
      const result = await client.query(
        `SELECT id, tenant_id, account_id, review_run_id, idempotency_key,
                requested_units::text, requested_cost_micros::text,
                reserved_units::text, reserved_cost_micros::text,
                status, created_at, closed_at
           FROM ${fixture.table('usage_reservations')}
          WHERE tenant_id = $1 AND review_run_id = $2`,
        [tenantId, runId],
      );
      return result.rows;
    }

    it('rolls back a posting failure after terminal outcome and recovers once across store replacement', async () => {
      const { runId, request } = await seedRun();
      const outcome = {
        status: 'failed',
        decision: 'incomplete',
        result: null,
        publication: null,
        reason: 'execution_failed',
      };
      const schema = fixture.schema;
      const originalReservations = await readReservation(fixture.postgres.admin, runId);
      expect(originalReservations).toHaveLength(1);
      const originalReservation = originalReservations[0];

      let faultInstalled = false;
      async function removeFault() {
        if (!faultInstalled) return;
        await fixture.postgres.admin.query(
          `DROP TRIGGER IF EXISTS reject_mock_usage ON ${fixture.table('usage_events')}`,
        );
        await fixture.postgres.admin.query(
          `DROP FUNCTION IF EXISTS "${schema}".reject_mock_usage()`,
        );
        faultInstalled = false;
      }

      let initialCallbacks = 0;
      await fixture.postgres.admin.query(
        `CREATE FUNCTION "${schema}".reject_mock_usage() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'disposable posting fault'; END $$`,
      );
      await fixture.postgres.admin.query(
        `CREATE TRIGGER reject_mock_usage BEFORE INSERT ON ${fixture.table('usage_events')} FOR EACH ROW EXECUTE FUNCTION "${schema}".reject_mock_usage()`,
      );
      faultInstalled = true;

      try {
        const initialDatabase = openStoreDatabase();
        try {
          const initialStore = openReviewExecutionStore(initialDatabase);
          await expect(
            initialStore.run(request, async () => {
              initialCallbacks += 1;
              return outcome;
            }),
          ).rejects.toMatchObject({ reason: 'unavailable' });
        } finally {
          await initialDatabase.close();
        }
        expect(initialCallbacks).toBe(1);

        const inspector = await fixture.postgres.admin.connect();
        try {
          await inspector.query(`SET search_path TO "${schema}"`);
          const runState = await inspector.query(
            `SELECT status, decision, started_at, completed_at
               FROM ${fixture.table('review_runs')}
              WHERE tenant_id = $1 AND id = $2`,
            [tenantId, runId],
          );
          expect(runState.rows).toEqual([
            { status: 'admitted', decision: null, started_at: null, completed_at: null },
          ]);

          const evidenceCount = await inspector.query(
            `SELECT count(*)::int AS count
               FROM ${fixture.table('review_execution_evidence')}
              WHERE tenant_id = $1 AND review_run_id = $2`,
            [tenantId, runId],
          );
          expect(evidenceCount.rows[0]).toEqual({ count: 0 });

          expect(await inspectMockLedger(inspector, runId)).toEqual([]);
          expect(await readReservation(inspector, runId)).toEqual([originalReservation]);
        } finally {
          inspector.release();
        }
      } finally {
        await removeFault();
      }

      let retryCallbacks = 0;
      let retryReceipts;
      const retryDatabaseA = openStoreDatabase();
      const retryDatabaseB = openStoreDatabase();
      try {
        const retryStoreA = openReviewExecutionStore(retryDatabaseA);
        const retryStoreB = openReviewExecutionStore(retryDatabaseB);
        const retryOperation = async () => {
          retryCallbacks += 1;
          return outcome;
        };
        const settled = await Promise.allSettled([
          retryStoreA.run(request, retryOperation),
          retryStoreB.run(request, retryOperation),
        ]);
        retryReceipts = settled
          .filter((result) => result.status === 'fulfilled')
          .map((result) => result.value);
        expect(retryReceipts.length).toBeGreaterThanOrEqual(1);

        // If the losing store hit a bounded lock wait, retry the identical request on it.
        if (retryReceipts.length === 1) {
          const retryStore = settled[0].status === 'rejected' ? retryStoreA : retryStoreB;
          retryReceipts.push(await retryStore.run(request, retryOperation));
        }
      } finally {
        await retryDatabaseA.close();
        await retryDatabaseB.close();
      }

      expect(retryCallbacks).toBe(1);
      expect(retryReceipts).toHaveLength(2);
      const committed = retryReceipts.filter((receipt) => !receipt.replayed);
      const replayed = retryReceipts.filter((receipt) => receipt.replayed);
      expect(committed).toHaveLength(1);
      expect(replayed).toHaveLength(1);
      expect(replayed[0].evidenceDigest).toBe(committed[0].evidenceDigest);
      expect(replayed[0].outcome).toMatchObject(outcome);
      const committedDigest = committed[0].evidenceDigest;

      let readbackCallbacks = 0;
      const readbackDatabase = openStoreDatabase();
      try {
        const readbackStore = openReviewExecutionStore(readbackDatabase);
        const readback = await readbackStore.run(request, async () => {
          readbackCallbacks += 1;
          throw new Error('durable readback must not re-execute callback');
        });
        expect(readbackCallbacks).toBe(0);
        expect(readback).toMatchObject({
          runId,
          replayed: true,
          evidenceDigest: committedDigest,
          outcome,
        });
      } finally {
        await readbackDatabase.close();
      }

      const finalInspector = await fixture.postgres.admin.connect();
      try {
        await finalInspector.query(`SET search_path TO "${schema}"`);
        const runState = await finalInspector.query(
          `SELECT status, decision
             FROM ${fixture.table('review_runs')}
            WHERE tenant_id = $1 AND id = $2`,
          [tenantId, runId],
        );
        expect(runState.rows).toEqual([{ status: 'failed', decision: 'incomplete' }]);

        const evidence = await finalInspector.query(
          `SELECT evidence_digest, execution_status, decision, outcome->>'reason' AS reason
             FROM ${fixture.table('review_execution_evidence')}
            WHERE tenant_id = $1 AND review_run_id = $2`,
          [tenantId, runId],
        );
        expect(evidence.rows).toEqual([
          {
            evidence_digest: committedDigest,
            execution_status: 'failed',
            decision: 'incomplete',
            reason: 'execution_failed',
          },
        ]);

        const usageRows = await inspectMockLedger(finalInspector, runId);
        expect(usageRows).toHaveLength(1);
        expect(usageRows[0]).toMatchObject({
          tenant_id: tenantId,
          reservation_id: originalReservation.id,
          review_run_id: runId,
          kind: 'review',
          units: '1.0000',
          cost_micros: '0',
          idempotency_key: `developer-mock-usage:${runId}`,
          details: {
            contract: 'developer-mock-v1',
            execution_status: 'failed',
            evidence_digest: committedDigest,
          },
        });

        expect(await readReservation(finalInspector, runId)).toEqual([originalReservation]);
      } finally {
        finalInspector.release();
      }
    }, 30000);
  },
);
