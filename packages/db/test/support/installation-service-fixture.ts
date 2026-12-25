import { startInstallationLifecycleFixture } from './installation-lifecycle-fixture.js';

// This child owns its whole disposable cluster. No arbitrary SQL or caller
// identity is accepted over IPC; inspect returns a fixed, nonsensitive proof.
let fixture: Awaited<ReturnType<typeof startInstallationLifecycleFixture>> | undefined;
let stopping = false;
async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  await fixture?.close();
  if (process.connected) process.disconnect();
}
process.once('disconnect', () => {
  void stop();
});
process.once('SIGINT', () => {
  void stop();
});
process.once('SIGTERM', () => {
  void stop();
});
try {
  fixture = await startInstallationLifecycleFixture();
  if (stopping || !process.connected) {
    await fixture.close();
  } else {
    process.on('message', (message: unknown) => {
      if (!message || typeof message !== 'object') return;
      const request = message as { type?: unknown };
      if (request.type === 'stop') void stop();
      else if (request.type === 'inspect') {
        void (async () => {
          if (!fixture || stopping) return;
          const proof = await fixture.admin.query(
            `SELECT (SELECT count(*)::int FROM "${fixture.schema}".installation_lifecycle_receipts WHERE tenant_id=$1) AS receipts,
              (SELECT count(*)::int FROM "${fixture.schema}".repository_installation_bindings WHERE tenant_id=$1 AND installation_id=$2) AS repositories,
              (SELECT count(*)::int FROM "${fixture.schema}".repositories WHERE tenant_id=$1 AND github_repo_id IN (301,302) AND NOT archived) AS "retainedRepositories",
              (SELECT array_agg(r.github_repo_id::int ORDER BY r.github_repo_id)
               FROM "${fixture.schema}".repository_installation_bindings b
               JOIN "${fixture.schema}".repositories r ON r.id=b.repository_id AND r.tenant_id=b.tenant_id
               WHERE b.tenant_id=$1 AND b.installation_id=$2) AS "boundRepositoryIds",
              (SELECT jsonb_object_agg(receipt.revision::text, ARRAY(
                 SELECT (repo->>'id')::int FROM jsonb_array_elements(receipt.observation->'repositories') repo
                 ORDER BY (repo->>'id')::int))
               FROM "${fixture.schema}".installation_lifecycle_receipts receipt
               WHERE receipt.tenant_id=$1 AND receipt.installation_id=$2) AS "receiptRepositoryIds",
              (SELECT count(*)::int FROM "${fixture.schema}".webhook_installation_routes WHERE installation_id=$2) AS routes,
              (SELECT suspended_at IS NOT NULL FROM "${fixture.schema}".installations WHERE tenant_id=$1 AND id=$2) AS suspended,
              (SELECT revision::text FROM "${fixture.schema}".installation_lifecycle_state WHERE tenant_id=$1 AND installation_id=$2) AS revision,
              (SELECT state FROM "${fixture.schema}".installation_lifecycle_state WHERE tenant_id=$1 AND installation_id=$2) AS state`,
            [fixture.tenantId, fixture.installationId],
          );
          if (process.connected) process.send?.({ type: 'inspection', ...proof.rows[0] });
        })().catch(() => {
          if (process.connected) process.send?.({ type: 'failure' });
        });
      }
    });
    process.send?.({
      type: 'ready',
      connectionString: fixture.connectionString,
      schema: fixture.schema,
    });
  }
} catch {
  process.exitCode = 1;
  if (process.connected) process.send?.({ type: 'failure' });
  await stop();
}
