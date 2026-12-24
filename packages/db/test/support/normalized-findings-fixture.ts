import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { AgentManifestV1 } from '@ctr/core';
import type { ValidatedAgentManifestRecord } from '../../src/agent-manifest-registry.js';
import { canonicalManifest } from '../../src/agent-manifest-canonical.js';
import { openDecisionVoteDatabaseInternal } from '../../src/tenant-database.js';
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
    const password = randomUUID();
    await f.postgres.admin.query(`CREATE ROLE vote_reader LOGIN PASSWORD '${password}'`);
    await f.postgres.admin.query(`GRANT USAGE ON SCHEMA "${f.schema}" TO vote_reader`);
    await f.postgres.admin.query(
      `GRANT SELECT ON ${f.table('review_runs')}, ${f.table('review_run_agents')}, ${f.table('finding_votes')} TO vote_reader`,
    );
    await f.postgres.admin.query(
      `GRANT SELECT (id, key, version, checksum) ON ${f.table('agent_manifests')} TO vote_reader`,
    );
    const url = new URL(f.serviceConnectionString);
    url.username = 'vote_reader';
    url.password = password;
    const voteOptions = { connectionString: url.toString(), schema: f.schema };
    const voteDatabase = openDecisionVoteDatabaseInternal(voteOptions);
    const manifests = new Map<string, ValidatedAgentManifestRecord>();
    const source = 'export const a = 1;';
    async function seed(files: unknown = [{ filename: 'src/a.ts', content: source }]) {
      const run = await f.seed(files);
      const agentManifestId = randomUUID();
      const runAgentId = randomUUID();
      const agentKey = 'fixture-specialist';
      const document = JSON.parse(
        readFileSync(
          new URL('../../../../schemas/examples/agent-dedicated.v1.json', import.meta.url),
          'utf8',
        ),
      ) as Record<string, unknown>;
      document['key'] = agentKey;
      document['version'] = `1.0.${++number}`;
      const encoded = canonicalManifest(document);
      await f.postgres.admin.query(
        `INSERT INTO ${f.table('agent_manifests')}
         (id,key,version,name,document,checksum,created_by)
         VALUES($1,$2,$3,$4,$5::jsonb,$6,'fixture')`,
        [
          agentManifestId,
          agentKey,
          document['version'],
          document['name'],
          encoded.canonical,
          encoded.checksum,
        ],
      );
      await f.postgres.admin.query(
        `INSERT INTO ${f.table('review_run_agents')}
         (id,tenant_id,review_run_id,agent_manifest_id,stage,status)
         VALUES($1,$2,$3,$4,'specialist','running')`,
        [runAgentId, run.tenantId, run.runId, agentManifestId],
      );
      manifests.set(agentManifestId, {
        id: agentManifestId,
        key: agentKey,
        version: document['version'] as string,
        name: document['name'] as string,
        checksum: encoded.checksum,
        document: encoded.snapshot as AgentManifestV1,
      });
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
    return {
      ...f,
      seed,
      voteDatabase,
      voteOptions,
      manifests,
      async close() {
        try {
          await voteDatabase.close();
        } finally {
          await f.close();
        }
      },
    };
  } catch (error) {
    await f.close();
    throw error;
  }
}
