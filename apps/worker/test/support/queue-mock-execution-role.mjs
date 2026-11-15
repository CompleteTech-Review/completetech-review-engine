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
  const url = new URL(fixture.serviceConnectionString);
  url.username = role;
  url.password = password;
  return url.toString();
}
