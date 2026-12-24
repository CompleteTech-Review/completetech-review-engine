import { observedManifest } from './observed-manifest.mjs';
import process from 'node:process';
import { URL } from 'node:url';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startReviewExecutionFixture } from '../../../../packages/db/test/support/review-execution-fixture.ts';
import { createAgentManifestRegistry } from '../../../../packages/db/src/agent-manifest-registry.ts';
import { openMockAgentCatalog } from '../../../../packages/db/src/mock-agent-catalog.ts';

const fixture = await startReviewExecutionFixture();
try {
  for (const [name, privileges] of [
    ['review_run_agents', 'SELECT, INSERT, UPDATE'],
    ['findings', 'SELECT, INSERT'],
    ['finding_evidence', 'SELECT, INSERT'],
    ['finding_votes', 'SELECT'],
  ])
    await fixture.postgres.admin.query(
      `GRANT ${privileges} ON ${fixture.table(name)} TO mock_execution_service`,
    );
  await fixture.postgres.admin.query('REVOKE TEMPORARY ON DATABASE postgres FROM PUBLIC');
  await fixture.postgres.admin.query('REVOKE USAGE ON SCHEMA public FROM PUBLIC');
  await fixture.postgres.admin.query(
    `REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA "${fixture.schema}" FROM PUBLIC`,
  );
  await fixture.postgres.admin.query(
    `GRANT EXECUTE ON FUNCTION "${fixture.schema}".tenant_context_id() TO mock_execution_service`,
  );
  const password = randomUUID();
  await fixture.postgres.admin.query(
    `CREATE ROLE mock_catalog_reader LOGIN PASSWORD '${password}'`,
  );
  await fixture.postgres.admin.query(
    `GRANT USAGE ON SCHEMA "${fixture.schema}" TO mock_catalog_reader`,
  );
  await fixture.postgres.admin.query(
    `GRANT SELECT ON ${fixture.table('agent_manifests')} TO mock_catalog_reader`,
  );
  const access = await fixture.postgres.admin.query(
    `SELECT has_table_privilege('mock_execution_service', $1, 'SELECT') AS tenant_catalog, has_table_privilege('mock_catalog_reader', $2, 'SELECT') AS reader_runs`,
    [fixture.table('agent_manifests'), fixture.table('review_runs')],
  );
  assert.deepEqual(access.rows[0], { tenant_catalog: false, reader_runs: false });
  const registry = createAgentManifestRegistry(fixture.postgres.admin, {
    schema: fixture.schema,
    registrar: 'owned-cli-test',
  });
  const registered = await registry.register(observedManifest);
  const catalog = openMockAgentCatalog({
    tenantConnectionString: fixture.serviceConnectionString,
    schema: fixture.schema,
    observer: { user: 'mock_catalog_reader', password },
  });
  try {
    assert.equal(
      (await catalog.load({ key: 'mock-reviewer', version: '1.0.0' })).id,
      registered.id,
    );
  } finally {
    await catalog.close();
  }
  const seed = await fixture.seed([
    { path: 'src/unsafe.ts', content: 'export const run = (input: string) => eval(input);\n' },
  ]);
  const env = {
    ...process.env,
    CTR_REVIEW_EXECUTION_MODE: 'mock',
    CTR_MOCK_TENANT_DATABASE_URL: fixture.serviceConnectionString,
    CTR_MOCK_TENANT_ID: seed.tenantId,
    CTR_MOCK_DATABASE_SCHEMA: fixture.schema,
    CTR_MOCK_OBSERVED_MODE: 'enabled',
    CTR_MOCK_OBSERVED_MANIFEST_ID: registered.id,
    CTR_MOCK_OBSERVED_MANIFEST_CHECKSUM: registered.checksum,
    CTR_MOCK_OBSERVED_CATALOG_USER: 'mock_catalog_reader',
    CTR_MOCK_OBSERVED_CATALOG_PASSWORD: password,
  };
  const cli = fileURLToPath(new URL('../../src/execute-mock.ts', import.meta.url));
  const invoke = (overrides = {}) =>
    new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [
          '--import',
          'tsx',
          cli,
          seed.runId,
          seed.expectedHeadSha,
          seed.expectedRepository,
          String(seed.expectedPullRequestNumber),
          '--mock',
        ],
        { env: { ...env, ...overrides }, stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (data) => {
        stdout += data;
      });
      child.stderr.on('data', (data) => {
        stderr += data;
      });
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, stdout, stderr }));
    });
  const partial = await invoke({ CTR_MOCK_OBSERVED_MANIFEST_CHECKSUM: '' });
  assert.equal(partial.code, 1);
  assert.equal(partial.stdout, '');
  assert.ok(!partial.stderr.includes(password));
  const first = await invoke();
  assert.equal(first.code, 1);
  assert.equal(first.stderr, '');
  assert.ok(!first.stdout.includes(password));
  assert.ok(!first.stdout.includes('eval('));
  const firstResult = JSON.parse(first.stdout);
  assert.equal(firstResult.status, 'completed');
  assert.equal(firstResult.replayed, false);
  const saved = await fixture.postgres.admin.query(
    `SELECT (SELECT count(*)::int FROM ${fixture.table('findings')} WHERE review_run_id=$1) AS findings, (SELECT count(*)::int FROM ${fixture.table('finding_evidence')} e JOIN ${fixture.table('findings')} f ON f.id=e.finding_id WHERE f.review_run_id=$1) AS evidence, (SELECT count(*)::int FROM ${fixture.table('review_execution_evidence')} WHERE review_run_id=$1) AS receipts`,
    [seed.runId],
  );
  assert.ok(saved.rows[0].findings > 0);
  assert.equal(saved.rows[0].findings, saved.rows[0].evidence);
  assert.equal(saved.rows[0].receipts, 1);
  const replay = await invoke();
  assert.equal(replay.code, 1);
  assert.equal(replay.stderr, '');
  const replayResult = JSON.parse(replay.stdout);
  assert.equal(replayResult.replayed, true);
  assert.equal(replayResult.evidenceDigest, firstResult.evidenceDigest);
  const after = await fixture.postgres.admin.query(
    `SELECT (SELECT count(*)::int FROM ${fixture.table('findings')} WHERE review_run_id=$1) AS findings, (SELECT count(*)::int FROM ${fixture.table('finding_evidence')} e JOIN ${fixture.table('findings')} f ON f.id=e.finding_id WHERE f.review_run_id=$1) AS evidence, (SELECT count(*)::int FROM ${fixture.table('review_execution_evidence')} WHERE review_run_id=$1) AS receipts`,
    [seed.runId],
  );
  assert.deepEqual(after.rows, saved.rows);
  const badPin = await invoke({ CTR_MOCK_OBSERVED_MANIFEST_CHECKSUM: '0'.repeat(64) });
  assert.equal(badPin.code, 1);
  assert.equal(badPin.stdout, '');
  assert.ok(!badPin.stderr.includes(password));
  process.stdout.write('owned observed CLI integration passed\n');
} finally {
  await fixture.close();
}
