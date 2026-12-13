import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { promisify } from 'node:util';
import { evaluationDocumentDigest, openEvaluationStore } from '@ctr/db';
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
  // This independent ID has never been passed to runEvaluation in this process.
  // Its first claimant is the actual compiled CLI, followed by an identical replay.
  const cliFirstRunId = randomUUID();
  const loadCliEvidence = async () => {
    const runs = await fixture.postgres.admin.query(
      `SELECT run_id,status,outcome,evidence_digest FROM ${fixture.table('eval_runs')} WHERE tenant_id=$1 AND run_id=$2`,
      [tenantId, cliFirstRunId],
    );
    const results = await fixture.postgres.admin.query(
      `SELECT case_id,result FROM ${fixture.table('eval_results')} WHERE tenant_id=$1 AND run_id=$2 ORDER BY case_id`,
      [tenantId, cliFirstRunId],
    );
    return { runs: runs.rows, results: results.rows };
  };
  assert.deepEqual(await loadCliEvidence(), { runs: [], results: [] });
  const cliArgs = [
    fileURLToPath(new URL('../../dist/cli.js', import.meta.url)),
    '--root',
    root,
    '--manifest',
    'manifest.json',
    '--run-id',
    cliFirstRunId,
  ];
  const cliOptions = {
    env: {
      CTR_EVALUATION_DATABASE_URL: fixture.serviceConnectionString,
      CTR_EVALUATION_DATABASE_SCHEMA: fixture.schema,
      CTR_EVALUATION_TENANT_ID: tenantId,
    },
    timeout: 30000,
    maxBuffer: 64000,
  };
  const invokeCompiledCli = async () => {
    const output = await promisify(execFile)(process.execPath, cliArgs, cliOptions);
    assert.equal(output.stderr, '');
    assert.ok(Buffer.byteLength(output.stdout) < 8192);
    assert.doesNotMatch(output.stdout, /export const|Synthetic eval call|postgres(?:ql)?:\/\//);
    assert.equal(output.stdout.includes(fixture.serviceConnectionString), false);
    assert.equal(output.stdout.includes(new URL(fixture.serviceConnectionString).password), false);
    assert.equal(output.stdout.includes(root), false);
    const parsed = JSON.parse(output.stdout);
    assert.deepEqual(Object.keys(parsed).sort(), [
      'baseline',
      'evidenceDigest',
      'inference',
      'metrics',
      'monetaryCost',
      'presetReport',
      'replayed',
      'runId',
      'status',
    ]);
    assert.equal(parsed.runId, cliFirstRunId);
    assert.equal(parsed.status, 'completed');
    assert.equal(parsed.inference, 'synthetic_heuristic');
    assert.equal(parsed.monetaryCost, 'not_measured');
    assert.deepEqual(parsed.presetReport, {
      version: 1,
      agent: 'mock-reviewer',
      agentVersion: '1.0.0',
      preset: 'default',
      model: 'ctr-mock/heuristic-v1',
      status: 'completed',
      metrics: parsed.metrics,
      timeToFirstReview: null,
      timeToFirstReviewStatus: 'not_measured',
      costPerPr: null,
      costPerPrStatus: 'not_measured',
    });
    assert.match(parsed.evidenceDigest, /^[0-9a-f]{64}$/);
    return parsed;
  };
  const cliFirst = await invokeCompiledCli();
  assert.equal(cliFirst.replayed, false);
  const afterFirst = await loadCliEvidence();
  assert.equal(afterFirst.runs.length, 1);
  assert.equal(afterFirst.results.length, 1);
  assert.equal(afterFirst.runs[0].run_id, cliFirstRunId);
  assert.equal(afterFirst.runs[0].status, 'completed');
  assert.equal(afterFirst.runs[0].evidence_digest, cliFirst.evidenceDigest);
  assert.deepEqual(afterFirst.runs[0].outcome.metrics, cliFirst.metrics);
  assert.equal(afterFirst.results[0].case_id, 'engine-owned-synthetic');
  assert.equal(afterFirst.results[0].result.status, 'completed');
  assert.equal(afterFirst.results[0].result.caseDigest, digest(item));
  assert.equal(afterFirst.results[0].result.headDigest, digest(head));
  const caseResult = afterFirst.results[0].result;
  assert.deepEqual(
    {
      caseId: caseResult.caseId,
      truePositives: caseResult.truePositives,
      falsePositives: caseResult.falsePositives,
      falseNegatives: caseResult.falseNegatives,
      blockingTruePositives: caseResult.blockingTruePositives,
      blockingFalsePositives: caseResult.blockingFalsePositives,
      expectedFindings: caseResult.expectedFindings,
      actualFindings: caseResult.actualFindings,
      clean: caseResult.clean,
      falseBlock: caseResult.falseBlock,
      inputTokens: caseResult.inputTokens,
      outputTokens: caseResult.outputTokens,
    },
    {
      caseId: 'engine-owned-synthetic',
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      blockingTruePositives: 1,
      blockingFalsePositives: 0,
      expectedFindings: 1,
      actualFindings: 1,
      clean: false,
      falseBlock: false,
      inputTokens: Math.ceil(head.length / 4),
      outputTokens: 24,
    },
  );
  // One persisted case makes its counts and measurements the aggregate's totals.
  const { truePositives: tp, falsePositives: fp, falseNegatives: fn } = caseResult;
  const { blockingTruePositives: btp, blockingFalsePositives: bfp } = caseResult;
  const cleanCases = Number(caseResult.clean);
  const falseBlocks = Number(caseResult.falseBlock);
  assert.deepEqual(afterFirst.runs[0].outcome.metrics, {
    truePositives: tp,
    falsePositives: fp,
    falseNegatives: fn,
    precision: tp + fp ? tp / (tp + fp) : null,
    recall: tp + fn ? tp / (tp + fn) : null,
    blockingTruePositives: btp,
    blockingFalsePositives: bfp,
    blockingPrecision: btp + bfp ? btp / (btp + bfp) : null,
    cleanCases,
    falseBlocks,
    falseBlockRate: cleanCases ? falseBlocks / cleanCases : null,
    inlineCommentsPerPr: caseResult.inlineComments,
    meanLatencyMs: caseResult.elapsedMs,
    inputTokens: caseResult.inputTokens,
    outputTokens: caseResult.outputTokens,
    cost: null,
    costStatus: 'not_measured',
  });
  // The transient review and publication are not persisted, so this checks shape only.
  assert.match(afterFirst.results[0].result.resultDigest, /^[0-9a-f]{64}$/);
  assert.equal(
    evaluationDocumentDigest({
      outcome: afterFirst.runs[0].outcome,
      results: afterFirst.results.map((row) => row.result),
    }),
    cliFirst.evidenceDigest,
  );
  const cliReplay = await invokeCompiledCli();
  assert.equal(cliReplay.replayed, true);
  assert.equal(cliReplay.evidenceDigest, cliFirst.evidenceDigest);
  assert.deepEqual(await loadCliEvidence(), afterFirst);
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
