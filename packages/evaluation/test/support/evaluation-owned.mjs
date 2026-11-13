import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { promisify } from 'node:util';
import { openEvaluationStore } from '@ctr/db';
import { startEvaluationFixture } from '../../../db/test/support/evaluation-fixture.ts';
import { runEvaluation } from '../../src/runtime.ts';

// Independently authored engine fixtures: no private companion corpus is copied.
const fixture = await startEvaluationFixture();
let root;
const digest = (value) => createHash('sha256').update(value).digest('hex');
try {
  root = await mkdtemp(join(tmpdir(), 'ctr-eval-corpus-'));
  await mkdir(join(root, 'cases'));
  const base = 'export const answer = 0;\n';
  const head = 'export const answer = eval("input");\n';
  const diff = `--- a/example.tsx\n+++ b/example.tsx\n@@ -1 +1 @@\n-${base}+${head}`;
  await writeFile(join(root, 'base.txt'), base);
  await writeFile(join(root, 'head.txt'), head);
  await writeFile(join(root, 'change.diff'), diff);
  const item = JSON.stringify({
    version: 1,
    id: 'engine-owned-synthetic',
    source: {
      repo: 'synthetic/synthetic-review-example',
      pr: 0,
      captured_at: '2026-11-13',
      synthetic: true,
    },
    snapshot: {
      base: { path: 'base.txt', repo_path: 'example.tsx', sha256: digest(base) },
      head: { path: 'head.txt', repo_path: 'example.tsx', sha256: digest(head) },
    },
    diff_path: 'change.diff',
    expected_findings: [
      { path: 'example.tsx', severity: 'blocking', rationale: 'Synthetic eval call.' },
    ],
    labels: ['synthetic', 'security'],
  });
  await writeFile(join(root, 'cases', 'case.json'), item);
  await writeFile(
    join(root, 'manifest.json'),
    JSON.stringify({
      version: 1,
      id: 'engine-owned-roundtrip',
      corpusRevision: 'independently-authored-fixture-v1',
      cases: [
        {
          path: 'cases/case.json',
          sha256: digest(item),
          matchers: [{ title: 'Avoid eval() on untrusted input', line: 1 }],
        },
      ],
    }),
  );
  const tenantId = await fixture.seedTenant();
  const otherTenant = await fixture.seedTenant();
  const runId = randomUUID();
  const request = { tenantId, runId, root, manifestPath: 'manifest.json' };
  const first = await runEvaluation(request, fixture.database);
  assert.equal(first.receipt.outcome.status, 'completed');
  assert.equal(first.receipt.replayed, false);
  assert.equal(first.receipt.outcome.metrics.truePositives, 1);
  assert.equal(first.receipt.outcome.metrics.cost, null);
  const store = openEvaluationStore(fixture.database);
  assert.equal(
    (await store.read({ tenantId, runId })).evidenceDigest,
    first.receipt.evidenceDigest,
  );
  assert.equal(await store.read({ tenantId: otherTenant, runId }), undefined);
  const persisted = await fixture.postgres.admin.query(
    `SELECT outcome,runtime_provenance FROM ${fixture.table('eval_runs')} WHERE tenant_id=$1 AND run_id=$2`,
    [tenantId, runId],
  );
  assert.equal(persisted.rowCount, 1);
  assert.equal(persisted.rows[0].outcome.status, 'completed');
  assert.equal(persisted.rows[0].runtime_provenance.nodeVersion, process.version);
  assert.doesNotMatch(JSON.stringify(persisted.rows), /export const|Synthetic eval call/);
  const cli = await promisify(execFile)(
    process.execPath,
    [
      fileURLToPath(new URL('../../dist/cli.js', import.meta.url)),
      '--root',
      root,
      '--manifest',
      'manifest.json',
      '--run-id',
      runId,
    ],
    {
      env: {
        ...process.env,
        CTR_EVALUATION_DATABASE_URL: fixture.serviceConnectionString,
        CTR_EVALUATION_DATABASE_SCHEMA: fixture.schema,
        CTR_EVALUATION_TENANT_ID: tenantId,
      },
      timeout: 30000,
      maxBuffer: 64000,
    },
  );
  assert.equal(cli.stderr, '');
  const report = JSON.parse(cli.stdout);
  assert.equal(report.status, 'completed');
  assert.equal(report.replayed, true);
  assert.equal(report.evidenceDigest, first.receipt.evidenceDigest);
  assert.equal(report.inference, 'synthetic_heuristic');
  assert.doesNotMatch(cli.stdout, /export const|Synthetic eval call|postgres(?:ql)?:\/\//);
  await writeFile(join(root, 'head.txt'), 'changed source');
  await assert.rejects(
    runEvaluation({ ...request, runId: randomUUID() }, fixture.database),
    (error) => error.reason === 'invalid_input',
  );
  assert.equal(await store.read({ tenantId, runId: randomUUID() }), undefined);
  process.stdout.write('owned evaluation integration passed\n');
} finally {
  if (root) await rm(root, { recursive: true, force: true });
  await fixture.close();
}
