import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openEvidenceUploadAdmissionStore } from '../src/evidence-upload-admission.js';
import { startSnapshotAdmissionFixture } from './support/snapshot-admission-fixture.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
describe.runIf(enabled)('evidence upload admission', () => {
  it('denies a valid upload on suspension, consumes replay and shares quota', async () => {
    const f = await startSnapshotAdmissionFixture();
    const password = randomUUID();
    let stores: ReturnType<typeof openEvidenceUploadAdmissionStore>[] = [];
    try {
      const b = await f.seedBinding();
      const run = randomUUID();
      const pull = randomUUID();
      const snapshot = randomUUID();
      const head = 'a'.repeat(40);
      const workflow = 'b'.repeat(40);
      const table = f.table;
      const ownerQuery = async (sql: string, values: unknown[]) => {
        const client = await f.postgres.worker.connect();
        try {
          await client.query('BEGIN');
          await client.query("SELECT set_config('app.tenant_id',$1,true)", [b.tenantId]);
          await client.query(sql, values);
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        } finally {
          client.release();
        }
      };
      await f.postgres.admin.query(
        `INSERT INTO ${table('pull_requests')}(id,tenant_id,repository_id,github_pr_number,title,author_login,base_ref,head_ref,state) VALUES($1,$2,$3,1,'test','author','main','branch','open')`,
        [pull, b.tenantId, b.repositoryId],
      );
      await f.postgres.admin.query(
        `INSERT INTO ${table('commit_snapshots')}(id,tenant_id,repository_id,pull_request_id,head_sha) VALUES($1,$2,$3,$4,$5)`,
        [snapshot, b.tenantId, b.repositoryId, pull, head],
      );
      await f.postgres.admin.query(
        `INSERT INTO ${table('review_runs')}(id,tenant_id,repository_id,pull_request_id,commit_snapshot_id,head_sha) VALUES($1,$2,$3,$4,$5,$6)`,
        [run, b.tenantId, b.repositoryId, pull, snapshot, head],
      );
      await ownerQuery(
        `INSERT INTO ${table('installation_lifecycle_state')}(tenant_id,installation_id,revision,state) VALUES($1,$2,1,'active')`,
        [b.tenantId, b.installationId],
      );
      await f.postgres.admin.query(
        `CREATE ROLE upload_admission_service LOGIN PASSWORD '${password}'`,
      );
      await f.postgres.admin.query(
        `GRANT USAGE ON SCHEMA "${f.schema}" TO upload_admission_service`,
      );
      await f.postgres.admin.query(
        `GRANT EXECUTE ON FUNCTION "${f.schema}".evidence_upload_consume(uuid,jsonb) TO upload_admission_service`,
      );
      await ownerQuery(
        `INSERT INTO ${table('evidence_upload_admission_roles')}(tenant_id,role_oid,role_name,enabled) SELECT $1,oid,rolname,true FROM pg_roles WHERE rolname='upload_admission_service'`,
        [b.tenantId],
      );
      await ownerQuery(
        `INSERT INTO ${table('evidence_upload_approvals')}(tenant_id,review_run_id,installation_id,repository_id,head_sha,workflow_ref,workflow_sha,github_run_id,github_run_attempt,tool_name,tool_version,tier,expires_at,enabled) VALUES($1,$2,$3,$4,$5,'approved/workflow@refs/heads/main',$6,'123','1','scanner','1',1,now()+interval '1 hour',true)`,
        [b.tenantId, run, b.installationId, b.repositoryId, head, workflow],
      );
      const url = new URL(f.serviceConnectionString);
      url.username = 'upload_admission_service';
      url.password = password;
      stores = [1, 2].map(() =>
        openEvidenceUploadAdmissionStore({ connectionString: url.toString(), schema: f.schema }, [
          { repositoryId: String(b.githubRepositoryId), tenantId: b.tenantId },
        ]),
      );
      const input = {
        tokenId: randomUUID(),
        expiresAt: Math.floor(Date.now() / 1000) + 600,
        repository: `${b.owner}/${b.repo}`,
        repositoryId: String(b.githubRepositoryId),
        repositoryOwnerId: '1001',
        workflowRef: 'approved/workflow@refs/heads/main',
        workflowSha: workflow,
        eventName: 'push',
        sha: head,
        runId: '123',
        runAttempt: '1',
        reviewRunId: run,
        artifactId: randomUUID(),
      };
      // An otherwise valid upload is denied solely while its installation is suspended.
      await f.postgres.admin.query(
        `UPDATE ${table('installations')} SET suspended_at=now() WHERE id=$1`,
        [b.installationId],
      );
      expect((await stores[0]!.authorizeAndConsume(input)).status).toBe('denied');
      await f.postgres.admin.query(
        `UPDATE ${table('installations')} SET suspended_at=NULL WHERE id=$1`,
        [b.installationId],
      );
      expect((await stores[0]!.authorizeAndConsume(input)).status).toBe('accepted');
      await ownerQuery(`DELETE FROM ${table('evidence_upload_receipts')} WHERE tenant_id=$1`, [
        b.tenantId,
      ]);
      const cancelled = new AbortController();
      cancelled.abort();
      await expect(stores[0]!.authorizeAndConsume(input, cancelled.signal)).rejects.toThrow();
      // Cancel while PostgreSQL is blocked on the approval row, then verify
      // that the same token remains available after the lock is released.
      const locker = await f.postgres.worker.connect();
      try {
        await locker.query('BEGIN');
        await locker.query("SELECT set_config('app.tenant_id',$1,true)", [b.tenantId]);
        await locker.query(
          `SELECT 1 FROM ${table('evidence_upload_approvals')} WHERE tenant_id=$1 AND review_run_id=$2 FOR UPDATE`,
          [b.tenantId, run],
        );
        const controller = new AbortController();
        const blockedInput = { ...input, tokenId: randomUUID() };
        const blocked = stores[0]!.authorizeAndConsume(blockedInput, controller.signal);
        const failure = expect(blocked).rejects.toThrow();
        let waiting = false;
        for (let attempt = 0; attempt < 100 && !waiting; attempt++) {
          const result = await f.postgres.admin.query(
            "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE usename='upload_admission_service' AND wait_event_type='Lock' AND query LIKE '%evidence_upload_consume%') AS waiting",
          );
          waiting = result.rows[0].waiting;
          if (!waiting) await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(waiting).toBe(true);
        controller.abort();
        await failure;
        await locker.query('ROLLBACK');
        expect((await stores[0]!.authorizeAndConsume(blockedInput)).status).toBe('accepted');
        await ownerQuery(`DELETE FROM ${table('evidence_upload_receipts')} WHERE tenant_id=$1`, [
          b.tenantId,
        ]);
      } finally {
        await locker.query('ROLLBACK');
        locker.release();
      }
      expect((await stores[0]!.authorizeAndConsume({ ...input, sha: 'c'.repeat(40) })).status).toBe(
        'denied',
      );
      for (const changed of [
        { repository: 'other/repo' },
        { repositoryId: '9999' },
        { repositoryOwnerId: '9999' },
        { workflowRef: 'other/workflow@refs/heads/main' },
        { workflowSha: 'c'.repeat(40) },
        { runId: '124' },
        { runAttempt: '2' },
        { eventName: 'pull_request' },
        { expiresAt: Math.floor(Date.now() / 1000) - 1 },
      ]) {
        expect((await stores[0]!.authorizeAndConsume({ ...input, ...changed })).status).toBe(
          'denied',
        );
      }
      const duplicate = await Promise.all(stores.map((s) => s.authorizeAndConsume(input)));
      expect(duplicate.map((x) => x.status).sort()).toEqual(['accepted', 'replay']);
      const burst = await Promise.all(
        Array.from({ length: 65 }, (_, i) =>
          stores[i % 2]!.authorizeAndConsume({ ...input, tokenId: randomUUID() }),
        ),
      );
      expect(burst.filter((x) => x.status === 'accepted')).toHaveLength(59);
      expect(burst.filter((x) => x.status === 'rate_limited')).toHaveLength(6);
      // Reset only test receipts so the retention scenarios are independent of the quota burst.
      await ownerQuery(`DELETE FROM ${table('evidence_upload_receipts')} WHERE tenant_id=$1`, [
        b.tenantId,
      ]);
      await ownerQuery(
        `UPDATE ${table('evidence_upload_approvals')} SET expires_at=clock_timestamp()+interval '90 days' WHERE tenant_id=$1`,
        [b.tenantId],
      );
      const first = await stores[0]!.authorizeAndConsume({ ...input, tokenId: randomUUID() });
      expect(first.status).toBe('accepted');
      await new Promise((resolve) => setTimeout(resolve, 30));
      const retry = await stores[1]!.authorizeAndConsume({ ...input, tokenId: randomUUID() });
      expect(retry.status).toBe('accepted');
      if (first.status !== 'accepted' || retry.status !== 'accepted')
        throw new Error('expected admissions');
      expect(retry.expiresAt).toBe(first.expiresAt);
      const deadline = await f.postgres.admin.query<{ deadline: string }>(
        `SELECT to_char((created_at + interval '720 hours') AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS deadline FROM ${table('evidence_upload_approvals')} WHERE tenant_id=$1`,
        [b.tenantId],
      );
      expect(first.expiresAt).toBe(deadline.rows[0]!.deadline);
      const oldRun = randomUUID();
      const oldPull = randomUUID();
      const oldSnapshot = randomUUID();
      await f.postgres.admin.query(
        `INSERT INTO ${table('pull_requests')}(id,tenant_id,repository_id,github_pr_number,title,author_login,base_ref,head_ref,state) VALUES($1,$2,$3,2,'test','author','main','branch','open')`,
        [oldPull, b.tenantId, b.repositoryId],
      );
      await f.postgres.admin.query(
        `INSERT INTO ${table('commit_snapshots')}(id,tenant_id,repository_id,pull_request_id,head_sha) VALUES($1,$2,$3,$4,$5)`,
        [oldSnapshot, b.tenantId, b.repositoryId, oldPull, head],
      );
      await f.postgres.admin.query(
        `INSERT INTO ${table('review_runs')}(id,tenant_id,repository_id,pull_request_id,commit_snapshot_id,head_sha) VALUES($1,$2,$3,$4,$5,$6)`,
        [oldRun, b.tenantId, b.repositoryId, oldPull, oldSnapshot, head],
      );
      for (const invalid of ['infinity', '-infinity', '2999-01-01T00:00:00Z']) {
        await expect(
          ownerQuery(
            `INSERT INTO ${table('evidence_upload_approvals')}(tenant_id,review_run_id,installation_id,repository_id,head_sha,workflow_ref,workflow_sha,github_run_id,github_run_attempt,tool_name,tool_version,tier,created_at,expires_at,enabled)
          SELECT tenant_id,$2,installation_id,repository_id,head_sha,workflow_ref,workflow_sha,github_run_id,github_run_attempt,tool_name,tool_version,tier,$4::timestamptz,expires_at,true FROM ${table('evidence_upload_approvals')} WHERE tenant_id=$1 AND review_run_id=$3`,
            [b.tenantId, oldRun, run, invalid],
          ),
        ).rejects.toMatchObject({ code: '23514' });
      }
      await ownerQuery(
        `INSERT INTO ${table('evidence_upload_approvals')}(tenant_id,review_run_id,installation_id,repository_id,head_sha,workflow_ref,workflow_sha,github_run_id,github_run_attempt,tool_name,tool_version,tier,created_at,expires_at,enabled)
        SELECT tenant_id,$2,installation_id,repository_id,head_sha,workflow_ref,workflow_sha,github_run_id,github_run_attempt,tool_name,tool_version,tier,clock_timestamp()-interval '721 hours',clock_timestamp()+interval '90 days',true FROM ${table('evidence_upload_approvals')} WHERE tenant_id=$1 AND review_run_id=$3`,
        [b.tenantId, oldRun, run],
      );
      expect(
        (
          await stores[0]!.authorizeAndConsume({
            ...input,
            reviewRunId: oldRun,
            tokenId: randomUUID(),
          })
        ).status,
      ).toBe('denied');
      const receipts = await f.postgres.admin.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM ${table('evidence_upload_receipts')} WHERE tenant_id=$1`,
        [b.tenantId],
      );
      expect(receipts.rows[0]!.count).toBe('2');
      await expect(
        ownerQuery(
          `UPDATE ${table('evidence_upload_approvals')} SET created_at=created_at-interval '1 hour' WHERE tenant_id=$1 AND review_run_id=$2`,
          [b.tenantId, run],
        ),
      ).rejects.toThrow('creation time is immutable');
      await ownerQuery(
        `UPDATE ${table('evidence_upload_approvals')} SET enabled=false WHERE tenant_id=$1`,
        [b.tenantId],
      );
      expect(
        (await stores[0]!.authorizeAndConsume({ ...input, tokenId: randomUUID() })).status,
      ).toBe('denied');
      await f.postgres.admin.query(
        `GRANT SELECT ON ${table('evidence_upload_approvals')} TO upload_admission_service`,
      );
      await expect(
        stores[0]!.authorizeAndConsume({ ...input, tokenId: randomUUID() }),
      ).rejects.toMatchObject({ reason: 'unsafe_role' });
    } finally {
      await Promise.all(stores.map((s) => s.close()));
      await f.close();
    }
  }, 120_000);
});
