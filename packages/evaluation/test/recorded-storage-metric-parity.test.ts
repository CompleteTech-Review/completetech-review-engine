import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  openEvaluationStore,
  type EvaluationConfiguration,
} from '@ctr/db';
import { composeConsolidatedReview, runMockReview } from '@ctr/review';
import { evaluationHeadSha, type LoadedEvaluationCorpus } from '../src/corpus.js';
import { groupedReceiptReport } from '../src/grouped-receipt-report.js';
import { presetPrFindingRatesReport } from '../src/preset-pr-finding-rates.js';
import { replayRecordedEvaluation } from '../src/recorded-replay.js';
import { runRecordedEvaluation } from '../src/recorded-run.js';

type Configuration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const enabled = Boolean(process.env['CTR_FIXTURE_TESTS'] || process.env['DB_TESTS_REQUIRED']);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

describe.skipIf(!enabled)('recorded storage metric parity with owned PostgreSQL', () => {
  it('retains metric inputs across runs, versions, replays, and refused conflicts', async () => {
    const fixturePath = fileURLToPath(
      new URL('../../db/test/support/evaluation-fixture.ts', import.meta.url),
    );
    const { startEvaluationFixture } = await import(fixturePath);
    const fixture = await startEvaluationFixture();
    try {
      const tenantId = await fixture.seedTenant();
      const cases = [
        {
          id: 'finding-case',
          path: 'finding.ts',
          headContent: 'eval(input);',
          expected: [
            {
              file: 'finding.ts',
              severity: 'blocker' as const,
              title: 'Avoid eval() on untrusted input',
            },
          ],
        },
        {
          id: 'clean-case',
          path: 'clean.ts',
          headContent: 'export const value = 1;',
          expected: [] as const,
        },
      ].map((item) => ({
        ...item,
        caseDigest: hash(`${item.id}:case`),
        baseDigest: hash(`${item.id}:base`),
        headDigest: hash(`${item.id}:head`),
        diffDigest: hash(`${item.id}:diff`),
        repository: 'synthetic/synthetic-review-example' as const,
      }));
      const corpus: LoadedEvaluationCorpus = {
        id: 'storage-metric-parity',
        revision: 'v1',
        cases,
        provenance: {
          id: 'storage-metric-parity',
          revision: 'v1',
          format: 'companion-v1+exact-matchers/v1',
          manifestDigest: hash('storage-metric-parity-manifest'),
          cases: cases.map((item) => ({
            id: item.id,
            caseDigest: item.caseDigest,
            baseDigest: item.baseDigest,
            headDigest: item.headDigest,
            diffDigest: item.diffDigest,
            expectedFindings: item.expected.length,
          })),
        },
      };
      const configuration = (modelVersion: string): Configuration => ({
        mode: 'recorded-reference-v1',
        agent: 'offline-agent',
        agentVersion: 'v1',
        preset: 'synthetic-preset',
        presetVersion: 'v1',
        model: 'disabled-provider',
        modelVersion,
        perCaseTimeoutMs: 1000,
        totalTimeoutMs: 10000,
      });
      const runtimeProvenance = {
        runnerVersion: 'ctr-eval/recorded-reference-v1' as const,
        nodeVersion: process.version,
        executableDigest: hash('offline-recorded-runner'),
      };
      const corpusDigest = evaluationDocumentDigest(corpus.provenance);
      async function records(config: Configuration) {
        const configurationDigest = evaluationDocumentDigest(config);
        return Promise.all(
          cases.map(async (item) => {
            const result = await runMockReview({
              tenantId,
              repository: item.repository,
              pullRequestNumber: 1,
              headSha: evaluationHeadSha(item.headDigest),
              files: [{ path: item.path, content: item.headContent }],
            });
            return {
              caseId: item.id,
              caseDigest: item.caseDigest,
              headDigest: item.headDigest,
              corpusDigest,
              configurationDigest,
              result,
              publication: composeConsolidatedReview(result),
              elapsedMs: 3,
            };
          }),
        );
      }

      const casesByRun: Array<{
        runId: string;
        configuration: Configuration;
        records: Awaited<ReturnType<typeof records>>;
      }> = [];
      const receipts = [] as Awaited<ReturnType<typeof runRecordedEvaluation>>[];
      for (const modelVersion of ['revision-1', 'revision-2']) {
        const config = configuration(modelVersion);
        const inputRecords = await records(config);
        const inMemory = replayRecordedEvaluation(corpus, config, inputRecords);
        const reverse = replayRecordedEvaluation(corpus, config, inputRecords.toReversed());
        expect(reverse).toEqual(inMemory);

        const runId = randomUUID();
        const request = {
          tenantId,
          runId,
          corpus,
          configuration: config,
          runtimeProvenance,
          records: inputRecords,
        };
        const first = await runRecordedEvaluation(request, fixture.database);
        expect(first.outcome).toEqual(inMemory.outcome);
        const reversedRetry = await runRecordedEvaluation(
          { ...request, records: inputRecords.toReversed() },
          fixture.database,
        );
        expect(reversedRetry.replayed).toBe(true);
        expect(reversedRetry.evidenceDigest).toBe(first.evidenceDigest);

        // A separate store instance proves the metric report starts from persisted receipts.
        const freshStore = openEvaluationStore(fixture.database);
        const stored = await freshStore.read({ tenantId, runId });
        expect(stored).toBeDefined();
        expect(stored?.results).toEqual(first.results);
        receipts.push(stored!);
        casesByRun.push({ runId, configuration: config, records: inputRecords });

        const refused = inputRecords.map((record, index) =>
          index === 0 ? { ...record, elapsedMs: record.elapsedMs + 1 } : record,
        );
        await expect(
          runRecordedEvaluation({ ...request, records: refused }, fixture.database),
        ).rejects.toMatchObject({ reason: 'conflict' });
        const afterRefusal = await freshStore.read({ tenantId, runId });
        expect(afterRefusal).toEqual(stored);
        const persistedRows = await fixture.postgres.admin.query(
          `SELECT case_id FROM ${fixture.table('eval_results')} WHERE tenant_id=$1 AND run_id=$2 ORDER BY case_id`,
          [tenantId, runId],
        );
        expect(persistedRows.rows).toEqual([
          { case_id: 'clean-case' },
          { case_id: 'finding-case' },
        ]);
      }

      // Counts below are derived from the deliberately seeded corpus labels and one mock finding
      // in finding-case; the clean case has no expected or actual findings.
      const expected = {
        completedRuns: 1,
        completedCases: 2,
        truePositives: 1,
        falsePositives: 0,
        falseNegatives: 0,
        cleanCases: 1,
        falseBlocks: 0,
        inlineCommentsPerPr: 1,
      };
      for (const modelVersion of ['revision-1', 'revision-2']) {
        const selection = receipts
          .map((receipt) => ({ receipt, configuration: receipt.configuration as Configuration }))
          .filter((entry) => entry.configuration.modelVersion === modelVersion);
        const grouped = groupedReceiptReport(selection);
        expect(grouped.groups).toHaveLength(1);
        expect(grouped.groups[0]).toMatchObject({
          completedRuns: expected.completedRuns,
          completedCases: expected.completedCases,
          metrics: {
            truePositives: expected.truePositives,
            falsePositives: expected.falsePositives,
            falseNegatives: expected.falseNegatives,
            cleanCases: expected.cleanCases,
            falseBlocks: expected.falseBlocks,
            inlineCommentsPerPr: expected.inlineCommentsPerPr,
          },
        });
        const run = casesByRun.find((item) => item.configuration.modelVersion === modelVersion)!;
        const mapped = presetPrFindingRatesReport({
          evaluations: selection,
          mappings: cases.map((item) => ({
            evaluationRunId: run.runId,
            caseId: item.id,
            repository: item.repository,
            pullRequestNumber: item.id === 'clean-case' ? 12 : 11,
            preset: run.configuration.preset,
          })),
        });
        expect(mapped.groups[0]?.pullRequests).toEqual([
          {
            runId: run.runId,
            repository: 'synthetic/synthetic-review-example',
            pullRequestNumber: 11,
            completedCases: 1,
            truePositives: 1,
            falsePositives: 0,
            falseNegatives: 0,
            precision: 1,
            recall: 1,
          },
          {
            runId: run.runId,
            repository: 'synthetic/synthetic-review-example',
            pullRequestNumber: 12,
            completedCases: 1,
            truePositives: 0,
            falsePositives: 0,
            falseNegatives: 0,
            precision: null,
            recall: null,
          },
        ]);
      }
    } finally {
      await fixture.close();
    }
  }, 125000);
});
