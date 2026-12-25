import process from 'node:process';
import { describe, expect, it } from 'vitest';
import { startWorkflowHandoffFixture } from '../../../packages/db/test/support/workflow-handoff-fixture.ts';
import { openTenantDatabase } from '../../../packages/db/src/tenant-database.ts';
import { prepareReview } from '../src/activities.ts';
import { createMockReviewExecutor, readMockWorkerConfiguration } from '../src/mock-execution.ts';
import { createQueueMockExecutionCredential } from './support/queue-mock-execution-role.mjs';

const enabled = process.env.CTR_QUEUE_ROLE_PG_TESTS === '1';

describe.skipIf(!enabled)('restricted joined mock role with owned PostgreSQL', () => {
  it('executes an admitted capture and preserves authority and tenant boundaries', async () => {
    const fixture = await startWorkflowHandoffFixture();
    let worker;
    try {
      const credential = await createQueueMockExecutionCredential(fixture);
      worker = openTenantDatabase({ connectionString: credential, schema: fixture.schema });
      const first = await fixture.seed();
      const foreign = await fixture.seed();
      const { tenantId, installationId, repositoryId } = first.binding;
      const receipt = first.admission;
      const authoritySnapshot = async () => {
        const installations = await fixture.postgres.admin.query(
          `SELECT * FROM ${fixture.table('installations')} ORDER BY id`,
        );
        const bindings = await fixture.postgres.admin.query(
          `SELECT * FROM ${fixture.table('repository_installation_bindings')} ORDER BY tenant_id,repository_id`,
        );
        return { installations: installations.rows, bindings: bindings.rows };
      };
      const before = await authoritySnapshot();
      const privilege = await fixture.postgres.admin.query(
        `SELECT has_table_privilege('snapshot_admission_service', $1, 'SELECT') AS reads,
                has_table_privilege('snapshot_admission_service', $1, 'INSERT') AS inserts`,
        [fixture.table('review_execution_evidence')],
      );
      expect(privilege.rows[0]).toEqual({ reads: false, inserts: false });
      const config = readMockWorkerConfiguration({
        CTR_REVIEW_EXECUTION_MODE: 'mock',
        CTR_MOCK_TENANT_DATABASE_URL: credential,
        CTR_MOCK_TENANT_ID: tenantId,
        CTR_MOCK_DATABASE_SCHEMA: fixture.schema,
      });
      const prepared = await prepareReview({
        tenantId,
        repository: receipt.repository,
        pullRequestNumber: receipt.pullNumber,
        headSha: receipt.headSha,
        persistedRunId: receipt.runId,
      });
      const result = await createMockReviewExecutor(config, worker).execute(prepared);
      expect(result.status).toBe('completed');
      const evidence = await fixture.postgres.admin.query(
        `SELECT evidence_digest FROM ${fixture.table('review_execution_evidence')} WHERE review_run_id=$1`,
        [receipt.runId],
      );
      expect(evidence.rows).toHaveLength(1);
      expect(evidence.rows[0].evidence_digest).toBe(result.evidenceDigest);
      const query = (db, tenant, sql, values = []) =>
        db.transaction(tenant, (tx) => tx.query(sql, values));
      const handoffs = await query(worker, tenantId, 'SELECT * FROM review_workflow_handoffs');
      expect(handoffs.rowCount).toBe(0);
      const receipts = await query(
        worker,
        tenantId,
        'SELECT reference_id,tenant_id,run_id FROM webhook_workflow_receipts',
      );
      expect(receipts.rowCount).toBe(0);
      for (const sql of [
        'SELECT created_at FROM webhook_workflow_receipts',
        'UPDATE webhook_workflow_receipts SET run_id=run_id WHERE false',
        'UPDATE review_transport_outcomes SET transport_status=transport_status WHERE false',
        'DELETE FROM review_transport_outcomes WHERE false',
      ])
        await expect(query(worker, tenantId, sql)).rejects.toThrow();
      // The consumer may test whether the pinned execution was reconciled.
      // Outcome details and writes stay with the execution role.
      await expect(
        query(
          fixture.database,
          tenantId,
          'SELECT tenant_id, review_run_id, temporal_run_id FROM review_transport_outcomes',
        ),
      ).resolves.toBeDefined();
      for (const sql of [
        'SELECT * FROM review_transport_outcomes',
        'SELECT transport_status FROM review_transport_outcomes',
        'SELECT created_at FROM review_transport_outcomes',
        'INSERT INTO review_transport_outcomes DEFAULT VALUES',
      ])
        await expect(query(fixture.database, tenantId, sql)).rejects.toMatchObject({
          reason: 'unavailable',
        });
      for (const sql of [
        'UPDATE installations SET id=gen_random_uuid() WHERE id=$1',
        "UPDATE installations SET app_namespace='planner' WHERE id=$1",
        'UPDATE installations SET suspended_at=now() WHERE id=$1',
        "UPDATE installations SET permissions='{}'::jsonb WHERE id=$1",
      ])
        await expect(query(worker, tenantId, sql, [installationId])).rejects.toThrow();
      for (const sql of [
        'UPDATE repository_installation_bindings SET tenant_id=gen_random_uuid() WHERE repository_id=$1',
        'UPDATE repository_installation_bindings SET tenant_id=tenant_id WHERE repository_id=$1',
      ])
        await expect(query(worker, tenantId, sql, [repositoryId])).rejects.toThrow();
      await expect(
        query(fixture.database, tenantId, 'SELECT * FROM review_execution_evidence'),
      ).rejects.toThrow();
      await expect(
        query(fixture.database, tenantId, 'INSERT INTO review_execution_evidence DEFAULT VALUES'),
      ).rejects.toThrow();
      for (const [table, id] of [
        ['installations', foreign.binding.installationId],
        ['repository_installation_bindings', foreign.binding.repositoryId],
      ]) {
        const column = table === 'installations' ? 'id' : 'repository_id';
        for (const lock of ['', ' FOR SHARE']) {
          const rows = await query(
            worker,
            tenantId,
            `SELECT * FROM ${table} WHERE ${column}=$1${lock}`,
            [id],
          );
          expect(rows.rowCount).toBe(0);
        }
      }
      const foreignUpdate = await query(
        worker,
        tenantId,
        'UPDATE installations SET id=id WHERE id=$1',
        [foreign.binding.installationId],
      );
      expect(foreignUpdate.rowCount).toBe(0);
      const bindingUpdate = await query(
        worker,
        tenantId,
        'UPDATE repository_installation_bindings SET tenant_id=tenant_id WHERE repository_id=$1',
        [foreign.binding.repositoryId],
      );
      expect(bindingUpdate.rowCount).toBe(0);
      expect(await authoritySnapshot()).toEqual(before);
      const ownerBinding = await fixture.postgres.admin.query(
        `UPDATE ${fixture.table('repository_installation_bindings')} SET tenant_id=tenant_id WHERE repository_id=$1`,
        [repositoryId],
      );
      expect(ownerBinding.rowCount).toBe(1);
      const owner = await fixture.postgres.admin.query(
        `UPDATE ${fixture.table('installations')} SET suspended_at=now() WHERE id=$1 RETURNING id`,
        [installationId],
      );
      expect(owner.rowCount).toBe(1);
      await fixture.postgres.admin.query(
        `UPDATE ${fixture.table('installations')} SET suspended_at=NULL WHERE id=$1`,
        [installationId],
      );
      const unchanged = await fixture.postgres.admin.query(
        `SELECT id,suspended_at,permissions FROM ${fixture.table('installations')} WHERE id=ANY($1::uuid[])`,
        [[installationId, foreign.binding.installationId]],
      );
      expect(unchanged.rows).toHaveLength(2);
      expect(unchanged.rows.every((row) => row.suspended_at === null)).toBe(true);
    } finally {
      await worker?.close();
      await fixture.close();
    }
  }, 120_000);
});
