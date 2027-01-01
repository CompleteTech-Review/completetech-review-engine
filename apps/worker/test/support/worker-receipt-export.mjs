import process from 'node:process';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { URL } from 'node:url';
import { observedManifest } from './observed-manifest.mjs';
import { startReviewExecutionFixture } from '../../../../packages/db/test/support/review-execution-fixture.ts';
import { createAgentManifestRegistry } from '../../../../packages/db/src/agent-manifest-registry.ts';
import { createMockAgentBinding } from '../../../../packages/db/src/mock-agent-binding.ts';
import { prepareReview } from '../../src/activities.ts';
import { createMockReviewExecutor, readMockWorkerConfiguration } from '../../src/mock-execution.ts';
import { startWorkerRuntimeTelemetry } from '../../src/runtime-telemetry.ts';

const canaries = [
  'worker-receipt-tenant-canary',
  'worker-receipt-source-canary',
  'worker-receipt-error-canary',
  'worker-receipt-credential-canary',
];
const fixture = await startReviewExecutionFixture();
let telemetry;
let collector;

async function startCollector() {
  const requests = [];
  const server = createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      requests.push({ path: request.url ?? '', body: Buffer.concat(chunks).toString('utf8') });
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{}');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return {
    requests,
    url: `http://127.0.0.1:${address.port}`,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}

function decode(requests) {
  const spans = [];
  const points = [];
  for (const request of requests) {
    const payload = JSON.parse(request.body);
    if (request.path === '/v1/traces') {
      for (const resource of payload.resourceSpans ?? []) {
        const service = resource.resource?.attributes?.find((item) => item.key === 'service.name')
          ?.value?.stringValue;
        for (const scope of resource.scopeSpans ?? []) {
          for (const span of scope.spans ?? []) spans.push({ service, ...span });
        }
      }
    }
    if (request.path === '/v1/metrics') {
      for (const resource of payload.resourceMetrics ?? []) {
        for (const scope of resource.scopeMetrics ?? []) {
          for (const metric of scope.metrics ?? []) {
            for (const type of ['sum', 'histogram']) {
              for (const point of metric[type]?.dataPoints ?? []) {
                const outcome = point.attributes?.find((item) => item.key === 'outcome')?.value
                  ?.stringValue;
                points.push({ name: metric.name, type, outcome, point });
              }
            }
          }
        }
      }
    }
  }
  return { spans, points };
}

try {
  collector = await startCollector();
  telemetry = await startWorkerRuntimeTelemetry({
    CTR_OBSERVABILITY_MODE: 'local_reference',
    CTR_OBSERVABILITY_COLLECTOR_URL: collector.url,
  });
  assert.equal(telemetry.enabled, true);
  await fixture.postgres.admin.query(`ALTER ROLE mock_execution_service PASSWORD '${canaries[4]}'`);
  const serviceUrl = new URL(fixture.serviceConnectionString);
  serviceUrl.password = canaries[4];
  for (const [name, privileges] of [
    ['review_run_agents', 'SELECT, INSERT, UPDATE'],
    ['findings', 'SELECT, INSERT'],
    ['finding_evidence', 'SELECT, INSERT'],
    ['finding_votes', 'SELECT'],
  ]) {
    await fixture.postgres.admin.query(
      `GRANT ${privileges} ON ${fixture.table(name)} TO mock_execution_service`,
    );
  }
  const registry = createAgentManifestRegistry(fixture.postgres.admin, {
    schema: fixture.schema,
    registrar: 'owned-receipt-export-test',
  });
  const registered = await registry.register(observedManifest);
  const binding = createMockAgentBinding(registry, {
    id: registered.id,
    checksum: registered.checksum,
  });
  const files = [
    { path: `src/${canaries[2]}.ts`, content: `export const token = '${canaries[4]}';` },
  ];
  const prepare = (seed) =>
    prepareReview({
      tenantId: seed.tenantId,
      repository: seed.expectedRepository,
      pullRequestNumber: seed.expectedPullRequestNumber,
      headSha: seed.expectedHeadSha,
      persistedRunId: seed.runId,
    });
  const configurationFor = (seed) =>
    readMockWorkerConfiguration({
      CTR_REVIEW_EXECUTION_MODE: 'mock',
      CTR_MOCK_TENANT_DATABASE_URL: serviceUrl.toString(),
      CTR_MOCK_TENANT_ID: seed.tenantId,
      CTR_MOCK_DATABASE_SCHEMA: fixture.schema,
    });
  const run = (seed) =>
    createMockReviewExecutor(
      configurationFor(seed),
      fixture.database,
      undefined,
      binding,
      undefined,
      telemetry.measurements,
    );
  const state = async (seed) =>
    (
      await fixture.postgres.admin.query(
        `SELECT status,decision FROM ${fixture.table('review_runs')} WHERE id=$1`,
        [seed.runId],
      )
    ).rows[0];
  const counts = async (seed) =>
    (
      await fixture.postgres.admin.query(
        `SELECT
       (SELECT count(*)::int FROM ${fixture.table('findings')} WHERE review_run_id=$1) AS findings,
       (SELECT count(*)::int FROM ${fixture.table('finding_evidence')} e JOIN ${fixture.table('findings')} f ON f.id=e.finding_id WHERE f.review_run_id=$1) AS evidence,
       (SELECT count(*)::int FROM ${fixture.table('review_execution_evidence')} WHERE review_run_id=$1) AS receipts`,
        [seed.runId],
      )
    ).rows[0];

  const completedSeed = await fixture.seed(files);
  const completed = await run(completedSeed).execute(await prepare(completedSeed));
  assert.equal(completed.status, 'completed');
  assert.equal(completed.replayed, false);
  const durable = await counts(completedSeed);
  assert.ok(durable.findings > 0);
  assert.equal(durable.evidence, durable.findings);
  assert.equal(durable.receipts, 1);
  assert.deepEqual(await state(completedSeed), { status: 'completed', decision: 'blocking' });

  const replay = await run(completedSeed).execute(await prepare(completedSeed));
  assert.equal(replay.status, 'completed');
  assert.equal(replay.replayed, true);
  assert.deepEqual(await counts(completedSeed), durable);

  const rollbackSeed = await fixture.seed(files);
  await fixture.postgres.admin.query(
    `CREATE FUNCTION "${fixture.schema}".reject_export_evidence() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '${canaries[3]}'; END $$`,
  );
  await fixture.postgres.admin.query(
    `CREATE TRIGGER reject_export_evidence BEFORE INSERT ON ${fixture.table('finding_evidence')} FOR EACH ROW EXECUTE FUNCTION "${fixture.schema}".reject_export_evidence()`,
  );
  await assert.rejects(
    run(rollbackSeed).execute(await prepare(rollbackSeed)),
    new RegExp(canaries[3]),
  );
  assert.deepEqual(await state(rollbackSeed), { status: 'admitted', decision: null });
  assert.deepEqual(await counts(rollbackSeed), { findings: 0, evidence: 0, receipts: 0 });
  await fixture.postgres.admin.query(
    `DROP TRIGGER reject_export_evidence ON ${fixture.table('finding_evidence')}`,
  );

  assert.equal(await telemetry.flush(), true);
  assert.equal(await telemetry.shutdown(), true);
  const { spans, points } = decode(collector.requests);
  const expected = ['completed', 'replayed', 'failed'];
  assert.equal(spans.length, expected.length);
  assert.deepEqual(
    spans
      .map((span) => span.attributes?.find((item) => item.key === 'outcome')?.value?.stringValue)
      .sort(),
    [...expected].sort(),
  );
  for (const span of spans) {
    assert.equal(span.name, 'ctr.review.execution');
    assert.equal(span.service, 'ctr-worker');
    assert.deepEqual(
      span.attributes?.map((item) => item.key),
      ['outcome'],
    );
  }
  for (const outcome of expected) {
    for (const [name, type] of [
      ['ctr.runtime.execution.total', 'sum'],
      ['ctr.runtime.execution.duration', 'histogram'],
    ]) {
      const exported = points.filter(
        (item) => item.name === name && item.type === type && item.outcome === outcome,
      );
      assert.ok(exported.length > 0, `${name} missing ${outcome}`);
      const latest = exported.at(-1).point;
      assert.equal(Number(type === 'sum' ? (latest.asInt ?? latest.asDouble) : latest.count), 1);
      if (type === 'histogram') assert.ok(Number.isFinite(latest.sum) && latest.sum >= 0);
    }
  }
  const serialized = JSON.stringify(collector.requests);
  for (const canary of [
    ...canaries,
    completedSeed.tenantId,
    completedSeed.expectedRepository,
    completedSeed.runId,
    completedSeed.expectedHeadSha,
  ]) {
    assert.equal(serialized.includes(canary), false, `export leaked ${canary}`);
  }
  process.stdout.write('owned worker receipt export integration passed\n');
} finally {
  await telemetry?.shutdown();
  await collector?.close();
  await fixture.close();
}
