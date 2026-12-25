import { URL } from 'node:url';
import { randomUUID } from 'node:crypto';

// Matches the restricted review-execution fixture, plus read-only handoff verification.
export async function createQueueMockExecutionCredential(fixture) {
  const role = 'queue_join_mock_execution';
  const password = randomUUID();
  const { admin } = fixture.postgres;
  await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${password}'`);
  await admin.query(`GRANT USAGE ON SCHEMA "${fixture.schema}" TO ${role}`);
  for (const name of ['review_runs', 'commit_snapshots', 'pull_requests', 'repositories']) {
    await admin.query(`GRANT SELECT, UPDATE ON ${fixture.table(name)} TO ${role}`);
  }
  await admin.query(
    `GRANT SELECT, INSERT ON ${fixture.table('review_execution_evidence')} TO ${role}`,
  );
  await admin.query(`GRANT SELECT ON ${fixture.table('review_workflow_handoffs')} TO ${role}`);
  await admin.query(
    `GRANT SELECT (reference_id,tenant_id,run_id) ON ${fixture.table('webhook_workflow_receipts')} TO ${role}`,
  );
  await admin.query(
    `GRANT SELECT, INSERT ON ${fixture.table('review_transport_outcomes')} TO ${role}`,
  );
  // FOR SHARE requires UPDATE privilege; column grants avoid broad authority writes.
  await admin.query(`GRANT SELECT, UPDATE (id) ON ${fixture.table('installations')} TO ${role}`);
  await admin.query(
    `GRANT SELECT, UPDATE (tenant_id) ON ${fixture.table('repository_installation_bindings')} TO ${role}`,
  );
  const url = new URL(fixture.serviceConnectionString);
  url.username = role;
  url.password = password;
  return url.toString();
}
