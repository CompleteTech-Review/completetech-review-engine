import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  openEvaluationStore,
  openTenantDatabase,
  type EvaluationReceipt,
  type EvaluationRuntimeProvenance,
  type TenantDatabase,
} from '@ctr/db';
import { composeConsolidatedReview, runMockReview } from '@ctr/review';
import {
  evaluationHeadSha,
  type LoadedEvaluationCase,
  type LoadedEvaluationCorpus,
} from '../src/corpus.js';
import {
  evaluateManifestRegressionMatrix,
  type ManifestRegressionMatrixInput,
} from '../src/manifest-regression-matrix.js';
import type { RecordedEvaluationOutput } from '../src/recorded-replay.js';
import { runRecordedEvaluation } from '../src/recorded-run.js';

const enabled = Boolean(process.env['CTR_FIXTURE_TESTS'] || process.env['DB_TESTS_REQUIRED']);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

const configuration = {
  mode: 'recorded-reference-v1' as const,
  agent: 'reviewer-a',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '1',
  model: 'synthetic-model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 10000,
};

const runtimeProvenance: EvaluationRuntimeProvenance = {
  runnerVersion: 'ctr-eval/recorded-reference-v1',
  nodeVersion: process.version,
  executableDigest: hash('stored-manifest-gate-replay-runner'),
};

const cases: LoadedEvaluationCase[] = [
  {
    id: 'clean-case',
    caseDigest: hash('case:clean'),
    baseDigest: hash('base:clean'),
    headDigest: hash('head:clean'),
    diffDigest: hash('diff:clean'),
    repository: 'synthetic/synthetic-review-example',
    path: 'src/clean.ts',
    headContent: 'export const clean = true;',
    expected: [],
  },
  {
    id: 'blocker-case',
    caseDigest: hash('case:blocker'),
    baseDigest: hash('base:blocker'),
    headDigest: hash('head:blocker'),
    diffDigest: hash('diff:blocker'),
    repository: 'synthetic/synthetic-review-example',
    path: 'src/blocker.ts',
    headContent: 'eval(input);',
    expected: [
      {
        file: 'src/blocker.ts',
        severity: 'blocker',
        title: 'Avoid eval() on untrusted input',
        line: 1,
      },
    ],
  },
];

const corpus: LoadedEvaluationCorpus = {
  id: 'stored-manifest-gate-corpus',
  revision: '1',
  cases,
  provenance: {
    id: 'stored-manifest-gate-corpus',
    revision: '1',
    format: 'companion-v1+exact-matchers/v1',
    manifestDigest: hash('stored-manifest-gate-corpus:v1'),
    cases: cases.map(({ id, caseDigest, baseDigest, headDigest, diffDigest, expected }) => ({
      id,
      caseDigest,
      baseDigest,
      headDigest,
      diffDigest,
      expectedFindings: expected.length,
    })),
  },
};

const corpusDigest = evaluationDocumentDigest(corpus.provenance);
const configurationDigest = evaluationDocumentDigest(configuration);
const testPolicy = { version: 1 as const, maxPrecisionDecline: 0.01 };

async function record(
  tenantId: string,
  item: LoadedEvaluationCase,
  source: string,
): Promise<RecordedEvaluationOutput> {
  const result = await runMockReview({
    tenantId,
    repository: item.repository,
    pullRequestNumber: 1,
    headSha: evaluationHeadSha(item.headDigest),
    files: [{ path: item.path, content: source }],
    reviewEventPolicy: 'state_driven',
  });
  return {
    caseId: item.id,
    caseDigest: item.caseDigest,
    headDigest: item.headDigest,
    corpusDigest,
    configurationDigest,
    result: { ...result, findings: result.findings.map((finding) => ({ ...finding, line: 1 })) },
    publication: composeConsolidatedReview(result),
    elapsedMs: 10,
  };
}

function matrix(
  baseline: EvaluationReceipt,
  candidate: EvaluationReceipt,
  bindingCandidate: EvaluationReceipt = candidate,
): ManifestRegressionMatrixInput {
  const candidateProvenanceDigest = hash('manifest-revision:2');
  return {
    changedKeys: [
      {
        key: 'reviewer-a',
        agentId: 'reviewer-a',
        baselineVersion: 'manifest-1',
        candidateVersion: 'manifest-2',
      },
    ],
    candidates: [
      {
        key: 'reviewer-a',
        agentId: 'reviewer-a',
        version: 'manifest-2',
        agentVersion: '1',
        provenanceDigest: candidateProvenanceDigest,
      },
    ],
    conformance: [{ key: 'reviewer-a', version: 'manifest-2', passed: true }],
    evaluations: [{ key: 'reviewer-a', baseline, candidate }],
    bindings: [
      {
        key: 'reviewer-a',
        agentId: 'reviewer-a',
        baselineVersion: 'manifest-1',
        candidateVersion: 'manifest-2',
        baselineAgentVersion: '1',
        candidateAgentVersion: '1',
        baselineReceiptDigest: evaluationDocumentDigest(baseline),
        candidateReceiptDigest: evaluationDocumentDigest(bindingCandidate),
        candidateProvenanceDigest,
      },
    ],
    policy: testPolicy,
  };
}

describe.skipIf(!enabled)('stored manifest gate replay with owned PostgreSQL', () => {
  it('persists, reopens, replays receipts into evaluateManifestRegressionMatrix, and rejects regression or wrong binding', async () => {
    const fixturePath = fileURLToPath(
      new URL('../../db/test/support/evaluation-fixture.ts', import.meta.url),
    );
    const { startEvaluationFixture } = await import(fixturePath);
    const fixture = await startEvaluationFixture();
    let reopenedDatabase: TenantDatabase | undefined;
    try {
      const tenantId = await fixture.seedTenant();
      const baselineRecords = await Promise.all([
        record(tenantId, cases[0]!, 'export const clean = true;'),
        record(tenantId, cases[1]!, 'eval(input);'),
      ]);
      const passingCandidateRecords = await Promise.all([
        record(tenantId, cases[0]!, 'export const clean = true;'),
        record(tenantId, cases[1]!, 'eval(input);'),
      ]);
      const regressedCandidateRecords = await Promise.all([
        record(tenantId, cases[0]!, 'eval(input);'),
        record(tenantId, cases[1]!, 'eval(input);'),
      ]);

      const baselineRequest = {
        tenantId,
        runId: randomUUID(),
        corpus,
        configuration,
        runtimeProvenance,
        records: baselineRecords,
      };
      const passingCandidateRequest = {
        tenantId,
        runId: randomUUID(),
        corpus,
        configuration,
        runtimeProvenance,
        records: passingCandidateRecords,
      };
      const regressedCandidateRequest = {
        tenantId,
        runId: randomUUID(),
        corpus,
        configuration,
        runtimeProvenance,
        records: regressedCandidateRecords,
      };

      const persistedBaseline = await runRecordedEvaluation(baselineRequest, fixture.database);
      const persistedPassing = await runRecordedEvaluation(
        passingCandidateRequest,
        fixture.database,
      );
      const persistedRegressed = await runRecordedEvaluation(
        regressedCandidateRequest,
        fixture.database,
      );

      for (const receipt of [persistedBaseline, persistedPassing, persistedRegressed]) {
        expect(receipt.outcome.status).toBe('completed');
        expect(receipt.replayed).toBe(false);
        expect(receipt.results).toHaveLength(2);
      }

      // Reopen the store over a fresh connection pool against the same fixture database.
      reopenedDatabase = openTenantDatabase({
        connectionString: fixture.serviceConnectionString,
        schema: fixture.schema,
        maxConnections: 2,
        transactionTimeoutMs: 30000,
      });
      const reopenedStore = openEvaluationStore(reopenedDatabase);

      const replayedBaseline = await runRecordedEvaluation(baselineRequest, reopenedDatabase);
      const replayedPassing = await runRecordedEvaluation(
        passingCandidateRequest,
        reopenedDatabase,
      );
      const replayedRegressed = await runRecordedEvaluation(
        regressedCandidateRequest,
        reopenedDatabase,
      );

      for (const [original, replayed] of [
        [persistedBaseline, replayedBaseline],
        [persistedPassing, replayedPassing],
        [persistedRegressed, replayedRegressed],
      ] as const) {
        expect(replayed.replayed).toBe(true);
        expect(replayed.runId).toBe(original.runId);
        expect(replayed.results).toHaveLength(original.results.length);
        expect(replayed.evidenceDigest).toBe(original.evidenceDigest);
        const stored = await reopenedStore.read({ tenantId, runId: original.runId });
        expect(stored?.evidenceDigest).toBe(original.evidenceDigest);
        expect(stored?.results).toHaveLength(original.results.length);
      }

      expect(replayedBaseline.runId).not.toBe(replayedPassing.runId);
      expect(replayedBaseline.runId).not.toBe(replayedRegressed.runId);
      expect(replayedPassing.runId).not.toBe(replayedRegressed.runId);

      // Identical replay must not duplicate persisted runs or case result rows.
      const runRows = await fixture.postgres.admin.query(
        `SELECT COUNT(*)::int AS count FROM ${fixture.table('eval_runs')} WHERE tenant_id=$1`,
        [tenantId],
      );
      const resultRows = await fixture.postgres.admin.query(
        `SELECT COUNT(*)::int AS count FROM ${fixture.table('eval_results')} WHERE tenant_id=$1`,
        [tenantId],
      );
      expect(runRows.rows[0]?.count).toBe(3);
      expect(resultRows.rows[0]?.count).toBe(6);

      // Passing pair under test-only tolerance policy.
      expect(evaluateManifestRegressionMatrix(matrix(replayedBaseline, replayedPassing))).toEqual({
        status: 'passed',
        entries: [
          {
            key: 'reviewer-a',
            agentId: 'reviewer-a',
            candidateVersion: 'manifest-2',
            status: 'passed',
            comparison: {
              status: 'passed',
              policy: testPolicy,
            },
          },
        ],
      });

      // False positive on the clean case causes precision regression.
      expect(replayedRegressed.outcome.metrics!.falsePositives).toBeGreaterThan(
        replayedBaseline.outcome.metrics!.falsePositives,
      );
      expect(
        evaluateManifestRegressionMatrix(matrix(replayedBaseline, replayedRegressed)),
      ).toMatchObject({
        status: 'failed',
        entries: [{ status: 'regressed' }],
      });

      // Candidate receipt paired with the wrong independent binding fails closed.
      expect(
        evaluateManifestRegressionMatrix(
          matrix(replayedBaseline, replayedPassing, replayedRegressed),
        ),
      ).toMatchObject({
        status: 'failed',
        entries: [{ status: 'missing_evidence', comparison: null }],
      });
    } finally {
      await reopenedDatabase?.close();
      await fixture.close();
    }
  }, 125000);
});
