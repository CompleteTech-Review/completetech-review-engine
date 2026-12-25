import { URL } from 'node:url';
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createQueueMockExecutionCredential } from './support/queue-mock-execution-role.mjs';

test('joined mock role is separate and limited to execution, handoff reads and transport reconciliation', async () => {
  const queries = [];
  const fixture = {
    postgres: { admin: { query: async (query) => queries.push(query) } },
    schema: 'isolated',
    table: (name) => `"isolated"."${name}"`,
    serviceConnectionString: 'postgresql://snapshot_admission_service:secret@localhost/db',
  };
  const result = new URL(await createQueueMockExecutionCredential(fixture));
  assert.equal(result.username, 'queue_join_mock_execution');
  assert.notEqual(result.password, 'secret');
  assert.equal(result.hostname, 'localhost');
  assert.equal(result.pathname, '/db');
  assert.equal(new URL(fixture.serviceConnectionString).username, 'snapshot_admission_service');
  assert.match(queries[0], /^CREATE ROLE queue_join_mock_execution LOGIN PASSWORD '[0-9a-f-]+'$/);
  assert.deepEqual(queries.slice(1), [
    'GRANT USAGE ON SCHEMA "isolated" TO queue_join_mock_execution',
    ...['review_runs', 'commit_snapshots', 'pull_requests', 'repositories'].map(
      (table) => `GRANT SELECT, UPDATE ON "isolated"."${table}" TO queue_join_mock_execution`,
    ),
    'GRANT SELECT, INSERT ON "isolated"."review_execution_evidence" TO queue_join_mock_execution',
    'GRANT SELECT ON "isolated"."review_workflow_handoffs" TO queue_join_mock_execution',
    'GRANT SELECT (reference_id,tenant_id,run_id) ON "isolated"."webhook_workflow_receipts" TO queue_join_mock_execution',
    'GRANT SELECT, INSERT ON "isolated"."review_transport_outcomes" TO queue_join_mock_execution',
    'GRANT SELECT, UPDATE (id) ON "isolated"."installations" TO queue_join_mock_execution',
    'GRANT SELECT, UPDATE (tenant_id) ON "isolated"."repository_installation_bindings" TO queue_join_mock_execution',
  ]);
});
