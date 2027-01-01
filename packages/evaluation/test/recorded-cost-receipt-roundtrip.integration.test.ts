import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { evaluationDocumentDigest, openEvaluationStore } from '@ctr/db';
import { composeConsolidatedReview, runMockReview } from '@ctr/review';
import { baselineCostEvidenceReport } from '../src/baseline-cost-evidence.js';
import { evaluationHeadSha, type LoadedEvaluationCorpus } from '../src/corpus.js';
import { runRecordedEvaluation } from '../src/recorded-run.js';

const enabled = Boolean(process.env['CTR_FIXTURE_TESTS'] || process.env['DB_TESTS_REQUIRED']);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

describe.skipIf(!enabled)('recorded cost receipt roundtrip with owned PostgreSQL', () => {
  it('reconstructs baseline cost evidence from a receipt after reopening the store', async () => {
    const fixturePath = fileURLToPath(
      new URL('../../db/test/support/evaluation-fixture.ts', import.meta.url),
    );
    const { startEvaluationFixture } = await import(fixturePath);
    const fixture = await startEvaluationFixture();
    try {
      const tenantId = await fixture.seedTenant();
      const items = ['case-a', 'case-b', 'case-c'].map((id, index) => ({
        id,
        caseDigest: hash(`${id}-case`),
        baseDigest: hash(`${id}-base`),
        headDigest: hash(`${id}-head`),
        diffDigest: hash(`${id}-diff`),
        repository: 'synthetic/synthetic-review-example' as const,
        path: `${id}.ts`,
        headContent: `export const value${index} = ${index};`,
        expected: [] as const,
      }));
      const corpus: LoadedEvaluationCorpus = {
        id: 'cost-roundtrip',
        revision: 'v1',
        cases: items,
        provenance: {
          id: 'cost-roundtrip',
          revision: 'v1',
          format: 'companion-v1+exact-matchers/v1',
          manifestDigest: hash('cost-roundtrip-manifest'),
          cases: items.map((item) => ({
            id: item.id,
            caseDigest: item.caseDigest,
            baseDigest: item.baseDigest,
            headDigest: item.headDigest,
            diffDigest: item.diffDigest,
            expectedFindings: 0,
          })),
        },
      };
      const configuration = {
        mode: 'recorded-reference-v1' as const,
        agent: 'agent',
        agentVersion: 'v1',
        preset: 'standard',
        presetVersion: 'v1',
        model: 'model',
        modelVersion: 'v1',
        perCaseTimeoutMs: 1000,
        totalTimeoutMs: 10000,
      };
      const runtimeProvenance = {
        runnerVersion: 'ctr-eval/recorded-reference-v1' as const,
        nodeVersion: process.version,
        executableDigest: hash('cost-roundtrip-runtime'),
      };
      const records = await Promise.all(
        items.map(async (item) => {
          const result = await runMockReview({
            tenantId,
            repository: item.repository,
            pullRequestNumber: 17,
            headSha: evaluationHeadSha(item.headDigest),
            files: [{ path: item.path, content: item.headContent }],
          });
          return {
            caseId: item.id,
            caseDigest: item.caseDigest,
            headDigest: item.headDigest,
            corpusDigest: evaluationDocumentDigest(corpus.provenance),
            configurationDigest: evaluationDocumentDigest(configuration),
            result,
            publication: composeConsolidatedReview(result),
            elapsedMs: 3,
          };
        }),
      );
      const runId = randomUUID();
      const request = { tenantId, runId, corpus, configuration, runtimeProvenance, records };
      const committed = await runRecordedEvaluation(request, fixture.database);
      expect(committed.outcome.status).toBe('completed');

      // A newly opened store models the reporting process starting fresh.
      const reportingStore = openEvaluationStore(fixture.database);
      const receipt = await reportingStore.read({ tenantId, runId });
      expect(receipt).toBeDefined();
      const evaluations = [{ receipt: receipt!, configuration }];
      const mappings = items.map((item, index) => ({
        evaluationRunId: runId,
        caseId: item.id,
        repository: index === 2 ? 'synthetic/other-repository' : 'synthetic/primary-repository',
        pullRequestNumber: 17,
        preset: configuration.preset,
      }));
      const observations = items.map((item, index) => ({
        evaluationRunId: runId,
        caseId: item.id,
        reviewRunId: `review-${index + 1}`,
        completedAt: `2026-01-0${index + 1}T00:00:00.000Z`,
        actualMicros: [100, 250, 400][index]!,
      }));
      const report = baselineCostEvidenceReport({ evaluations, mappings, observations });
      expect(report.groups).toHaveLength(1);
      expect(report.groups[0]).toMatchObject({
        completedRuns: 1,
        completedCases: 3,
        metrics: { truePositives: 0, falsePositives: 0, falseNegatives: 0, cleanCases: 3 },
        costCoverage: { completedCases: 3, mappedCases: 3, observedCases: 3, complete: true },
        costPerPr: {
          pullRequests: 2,
          runs: 3,
          totalActualMicros: 750,
          averageActualMicros: 375,
        },
        costPerPrStatus: 'measured',
      });

      const replayed = await runRecordedEvaluation(request, fixture.database);
      expect(replayed.replayed).toBe(true);
      const repeated = await reportingStore.read({ tenantId, runId });
      const replayReport = baselineCostEvidenceReport({
        evaluations: [...evaluations, { receipt: repeated!, configuration }],
        mappings: [...mappings].reverse(),
        observations: [...observations].reverse(),
      });
      expect(replayReport.groups).toEqual(report.groups);

      const partial = baselineCostEvidenceReport({
        evaluations,
        mappings,
        observations: observations.slice(0, 2),
      });
      expect(partial.groups[0]).toMatchObject({
        completedCases: 3,
        metrics: { truePositives: 0, falsePositives: 0, falseNegatives: 0, cleanCases: 3 },
        costCoverage: { completedCases: 3, mappedCases: 3, observedCases: 2, complete: false },
        costPerPr: null,
        costPerPrStatus: 'not_measured',
      });
    } finally {
      await fixture.close();
    }
  }, 125000);
});
