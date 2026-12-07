import { randomUUID } from 'node:crypto';
import { startReviewExecutionFixture } from './review-execution-fixture.js';

/** Synthetic authority is seeded only through the disposable cluster administrator. */
export async function startNormalizedFindingsFixture() {
  const f = await startReviewExecutionFixture();
  try {
    await f.postgres.admin.query(
      `GRANT SELECT, UPDATE ON ${f.table('review_run_agents')} TO mock_execution_service`,
    );
    await f.postgres.admin.query(
      `GRANT SELECT, INSERT ON ${f.table('findings')}, ${f.table('finding_evidence')} TO mock_execution_service`,
    );
    const source = 'export const a = 1;';
    async function seed(files: unknown = [{ filename: 'src/a.ts', content: source }]) {
      const run = await f.seed(files);
      const agentManifestId = randomUUID();
      const runAgentId = randomUUID();
      const agentKey = 'fixture-specialist';
      await f.postgres.admin.query(
        `INSERT INTO ${f.table('agent_manifests')}
         (id,key,version,name,document,checksum,created_by)
         VALUES($1,$2,$3,'Synthetic specialist','{}'::jsonb,$4,'fixture')`,
        [agentManifestId, agentKey, `1.0.${++number}`, 'b'.repeat(64)],
      );
      await f.postgres.admin.query(
        `INSERT INTO ${f.table('review_run_agents')}
         (id,tenant_id,review_run_id,agent_manifest_id,stage,status)
         VALUES($1,$2,$3,$4,'specialist','running')`,
        [runAgentId, run.tenantId, run.runId, agentManifestId],
      );
      return {
        tenantId: run.tenantId,
        runId: run.runId,
        runAgentId,
        agentManifestId,
        agentKey,
        headSha: run.expectedHeadSha,
        commitSnapshotId: run.snapshotId,
      };
    }
    let number = 0;
    return { ...f, seed };
  } catch (error) {
    await f.close();
    throw error;
  }
}
