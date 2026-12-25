import { createHash, randomUUID } from 'node:crypto';
import { openCommitSnapshotStore } from '../../src/commit-snapshot-store.js';
import { openWorkflowConsumerRouting } from '../../src/workflow-consumer-routing.js';
import { openWorkflowHandoffStore } from '../../src/workflow-handoff.js';
import { startSnapshotAdmissionFixture } from './snapshot-admission-fixture.js';

export async function startWorkflowHandoffFixture() {
  const fixture = await startSnapshotAdmissionFixture();
  let routing: ReturnType<typeof openWorkflowConsumerRouting> | undefined;
  try {
    const { postgres, table, schema, database } = fixture;
    for (const name of ['webhook_deliveries', 'webhook_outbox']) {
      await postgres.admin.query(
        `GRANT SELECT,INSERT,UPDATE ON ${table(name)} TO snapshot_admission_service`,
      );
    }
    for (const name of ['review_workflow_handoffs', 'webhook_workflow_receipts']) {
      await postgres.admin.query(
        `GRANT SELECT,INSERT,UPDATE,DELETE ON ${table(name)} TO snapshot_admission_service`,
      );
    }
    await postgres.admin.query(
      `GRANT SELECT, INSERT ON ${table('review_draft_cancellations')} TO snapshot_admission_service`,
    );
    await postgres.admin.query(
      `GRANT SELECT (tenant_id, review_run_id, temporal_run_id) ON ${table('review_transport_outcomes')} TO snapshot_admission_service`,
    );
    const password = randomUUID();
    await postgres.admin.query(`CREATE ROLE workflow_consumer_route LOGIN PASSWORD '${password}'`);
    await postgres.admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO workflow_consumer_route`);
    await postgres.admin.query(
      `GRANT SELECT ON ${table('webhook_consumer_routes')} TO workflow_consumer_route`,
    );
    const metadataUrl = new URL(fixture.serviceConnectionString);
    metadataUrl.username = 'workflow_consumer_route';
    metadataUrl.password = password;
    routing = openWorkflowConsumerRouting({ connectionString: metadataUrl.toString(), schema });
    const captureStore = openCommitSnapshotStore(database);
    type Binding = Awaited<ReturnType<typeof fixture.seedBinding>>;
    async function seed(
      options: {
        binding?: Binding;
        queued?: boolean;
        headSha?: string;
        projectedHeadSha?: string;
        form?: boolean;
        action?: string;
        draft?: boolean;
      } = {},
    ) {
      const binding = options.binding ?? (await fixture.seedBinding());
      const headSha = options.headSha ?? 'a'.repeat(40);
      const payload = {
        action: options.action ?? 'opened',
        number: 7,
        installation: { id: binding.githubInstallationId },
        repository: { id: binding.githubRepositoryId },
        pull_request: {
          number: 7,
          state: 'open',
          draft: options.draft ?? false,
          head: { sha: headSha },
        },
      };
      const body = Buffer.from(
        options.form
          ? new URLSearchParams({ payload: JSON.stringify(payload) }).toString()
          : JSON.stringify(payload),
      );
      // Exercise a mismatched convenience projection without changing signed bytes.
      if (options.projectedHeadSha) payload.pull_request.head.sha = options.projectedHeadSha;
      const deliveryId = randomUUID();
      const saved = await postgres.admin.query<{ id: string }>(
        `INSERT INTO ${table('webhook_deliveries')}(tenant_id,app_slug,delivery_id,event,action,payload,signature_valid,
          installation_id,github_app_id,raw_body,raw_sha256,retained_headers,key_generation)
         VALUES($1,$2,$3,'pull_request',$10,$4,true,$5,$6,$7,$8,$9,'current') RETURNING id`,
        [
          binding.tenantId,
          binding.app,
          deliveryId,
          payload,
          binding.installationId,
          binding.githubAppId,
          body,
          createHash('sha256').update(body).digest('hex'),
          {
            'content-type': options.form ? 'application/x-www-form-urlencoded' : 'application/json',
            'x-github-delivery': deliveryId,
            'x-github-event': 'pull_request',
          },
          payload.action,
        ],
      );
      const outbox = await postgres.admin.query<{ id: string }>(
        `INSERT INTO ${table('webhook_outbox')}(tenant_id,delivery_id,installation_id,app_namespace,state,queued_at)
         VALUES($1,$2,$3,$4,$5,CASE WHEN $5='queued' THEN now() ELSE NULL END) RETURNING id`,
        [
          binding.tenantId,
          saved.rows[0]!.id,
          binding.installationId,
          binding.app,
          options.queued === false ? 'pending' : 'queued',
        ],
      );
      const content = 'export const safe = true;\n';
      const bytes = Buffer.from(content);
      const document = {
        schemaVersion: 1,
        app: binding.app,
        installationId: binding.githubInstallationId,
        repositoryId: binding.githubRepositoryId,
        owner: binding.owner,
        repo: binding.repo,
        pullNumber: 7,
        headSha,
        baseSha: 'b'.repeat(40),
        mergeBaseSha: 'c'.repeat(40),
        files: [
          {
            filename: 'src/a.ts',
            status: 'added',
            sha: createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'),
            additions: 1,
            deletions: 0,
            changes: 1,
            content,
          },
        ],
        diff: `diff --git a/src/a.ts b/src/a.ts\n--- /dev/null\n+++ b/src/a.ts\n@@ -0,0 +1 @@\n+${content}`,
      };
      const admission = await captureStore.admit(
        {
          tenantId: binding.tenantId,
          repositoryId: binding.repositoryId,
          app: binding.app,
          pullNumber: 7,
          expectedHeadSha: headSha,
        },
        async () => ({
          snapshot: {
            ...document,
            contentHash: createHash('sha256').update(JSON.stringify(document)).digest('hex'),
          },
          pullRequest: {
            title: 'Real fixture capture',
            authorLogin: 'fixture-author',
            baseRef: 'main',
            headRef: 'topic',
            state: 'open',
          },
        }),
      );
      return {
        binding,
        admission,
        referenceId: outbox.rows[0]!.id,
        store: openWorkflowHandoffStore(database, routing!, { tenantId: binding.tenantId }),
      };
    }
    return {
      ...fixture,
      routing,
      metadataConnectionString: metadataUrl.toString(),
      seed,
      async close() {
        await routing?.close();
        await fixture.close();
      },
    };
  } catch (error) {
    await routing?.close();
    await fixture.close();
    throw error;
  }
}
