import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  openEvaluationStore,
  type EvaluationConfiguration,
} from '@ctr/db';
import { composeConsolidatedReview, runMockReview } from '@ctr/review';
import type { DiffPositionContext, MockReviewResult } from '@ctr/review';
import {
  evaluationHeadSha,
  type LoadedEvaluationCase,
  type LoadedEvaluationCorpus,
} from '../src/corpus.js';
import { groupedReceiptReport } from '../src/grouped-receipt-report.js';
import { runRecordedEvaluation } from '../src/recorded-run.js';
import type { RecordedEvaluationOutput } from '../src/recorded-replay.js';

const enabled = Boolean(process.env['CTR_FIXTURE_TESTS'] || process.env['DB_TESTS_REQUIRED']);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
type Configuration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

const cases: LoadedEvaluationCase[] = [
  {
    id: 'clean-case',
    caseDigest: hash('matrix-case:clean'),
    baseDigest: hash('matrix-base:clean'),
    headDigest: hash('matrix-head:clean'),
    diffDigest: hash('matrix-diff:clean'),
    repository: 'synthetic/synthetic-review-example',
    path: 'src/clean.ts',
    headContent: 'export const clean = true;',
    expected: [],
  },
  {
    id: 'expected-finding-case',
    caseDigest: hash('matrix-case:expected'),
    baseDigest: hash('matrix-base:expected'),
    headDigest: hash('matrix-head:expected'),
    diffDigest: hash('matrix-diff:expected'),
    repository: 'synthetic/synthetic-review-example',
    path: 'src/expected.ts',
    headContent: 'eval(input);',
    expected: [
      {
        file: 'src/expected.ts',
        severity: 'blocker',
        title: 'Avoid eval() on untrusted input',
        line: 1,
      },
    ],
  },
];

const corpus: LoadedEvaluationCorpus = {
  id: 'synthetic-recorded-storage-matrix',
  revision: 'v1',
  cases,
  provenance: {
    id: 'synthetic-recorded-storage-matrix',
    revision: 'v1',
    format: 'companion-v1+exact-matchers/v1',
    manifestDigest: hash('matrix-manifest:v1'),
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

const configurations: Configuration[] = [
  {
    mode: 'recorded-reference-v1',
    agent: 'reviewer-a',
    agentVersion: '1',
    preset: 'standard',
    presetVersion: '1',
    model: 'synthetic-model',
    modelVersion: '1',
    perCaseTimeoutMs: 1000,
    totalTimeoutMs: 10000,
  },
  {
    mode: 'recorded-reference-v1',
    agent: 'reviewer-a',
    agentVersion: '1',
    preset: 'strict',
    presetVersion: '2',
    model: 'synthetic-model',
    modelVersion: '1',
    perCaseTimeoutMs: 1000,
    totalTimeoutMs: 10000,
  },
  {
    mode: 'recorded-reference-v1',
    agent: 'reviewer-b',
    agentVersion: '2',
    preset: 'strict',
    presetVersion: '2',
    model: 'synthetic-model',
    modelVersion: '2',
    perCaseTimeoutMs: 1000,
    totalTimeoutMs: 10000,
  },
];

const runtimeProvenance = {
  runnerVersion: 'ctr-eval/recorded-reference-v1' as const,
  nodeVersion: process.version,
  executableDigest: hash('synthetic-recorded-matrix-runner'),
};

async function makeRecord(
  tenantId: string,
  item: LoadedEvaluationCase,
  configuration: Configuration,
  content: string,
  elapsedMs: number,
): Promise<RecordedEvaluationOutput> {
  const base = await runMockReview({
    tenantId,
    repository: item.repository,
    pullRequestNumber: 1,
    headSha: evaluationHeadSha(item.headDigest),
    files: [{ path: item.path, content }],
    reviewEventPolicy: 'state_driven',
  });
  const result: MockReviewResult = {
    ...base,
    findings: base.findings.map((finding) => ({ ...finding, line: 1 })),
  };
  const context: DiffPositionContext | undefined = result.findings.length
    ? {
        snapshot: {
          owner: 'synthetic',
          repo: 'synthetic-review-example',
          pullNumber: 1,
          headSha: result.headSha,
          files: [
            {
              filename: item.path,
              status: 'added',
              sha: createHash('sha1')
                .update(`blob ${Buffer.byteLength(content)}\0`)
                .update(content)
                .digest('hex'),
              additions: 1,
              deletions: 0,
              changes: 1,
              content,
            },
          ],
          diff: `diff --git a/${item.path} b/${item.path}\n--- /dev/null\n+++ b/${item.path}\n@@ -0,0 +1,1 @@\n+${content}\n`,
        },
        ranges: result.findings.map((_, findingIndex) => ({
          findingIndex,
          side: 'RIGHT' as const,
        })),
      }
    : undefined;
  return {
    caseId: item.id,
    caseDigest: item.caseDigest,
    headDigest: item.headDigest,
    corpusDigest: evaluationDocumentDigest(corpus.provenance),
    configurationDigest: evaluationDocumentDigest(configuration),
    result,
    publication: composeConsolidatedReview(result, context),
    elapsedMs,
  };
}

describe.skipIf(!enabled)('recorded matrix storage with owned PostgreSQL', () => {
  it('reads persisted matrix receipts and deduplicates identical runs without replacing conflicts', async () => {
    const fixturePath = fileURLToPath(
      new URL('../../db/test/support/evaluation-fixture.ts', import.meta.url),
    );
    const { startEvaluationFixture } = await import(fixturePath);
    const fixture = await startEvaluationFixture();
    try {
      const tenantId = await fixture.seedTenant();
      const [clean, expected] = cases;
      const [standard, strict, secondModel] = configurations;
      const runIds = [randomUUID(), randomUUID(), randomUUID()];
      const recordsByRun = [
        [
          await makeRecord(tenantId, clean!, standard!, 'export const clean = true;', 10),
          await makeRecord(tenantId, expected!, standard!, 'eval(input);', 12),
        ],
        [
          await makeRecord(tenantId, clean!, strict!, 'eval(input);', 8),
          await makeRecord(tenantId, expected!, strict!, 'export const missed = true;', 9),
        ],
        [
          await makeRecord(tenantId, clean!, secondModel!, 'export const clean = true;', 5),
          await makeRecord(tenantId, expected!, secondModel!, 'eval(input);', 5),
        ],
      ];
      const store = openEvaluationStore(fixture.database);
      const requests = configurations.map((configuration, index) => ({
        tenantId,
        runId: runIds[index]!,
        corpus,
        configuration,
        runtimeProvenance,
        records: recordsByRun[index]!,
      }));
      const firstReceipts = [];
      for (const request of requests)
        firstReceipts.push(await runRecordedEvaluation(request, fixture.database));
      const persisted = [];
      for (const runId of runIds) {
        const receipt = await store.read({ tenantId, runId });
        expect(receipt).toBeDefined();
        persisted.push(receipt!);
      }

      expect(persisted.map((receipt) => receipt.results.map((result) => result.caseId))).toEqual(
        runIds.map(() => ['expected-finding-case', 'clean-case']),
      );
      for (const [index, receipt] of persisted.entries()) {
        expect(receipt.configurationDigest).toBe(evaluationDocumentDigest(configurations[index]));
        expect(receipt.results).toHaveLength(2);
        expect(receipt.outcome.status).toBe('completed');
      }
      expect(
        persisted[0]!.results.map(({ caseId, truePositives, falsePositives, falseNegatives }) => [
          caseId,
          truePositives,
          falsePositives,
          falseNegatives,
        ]),
      ).toEqual([
        ['expected-finding-case', 1, 0, 0],
        ['clean-case', 0, 0, 0],
      ]);
      expect(
        persisted[1]!.results.map(({ caseId, truePositives, falsePositives, falseNegatives }) => [
          caseId,
          truePositives,
          falsePositives,
          falseNegatives,
        ]),
      ).toEqual([
        ['expected-finding-case', 0, 0, 1],
        ['clean-case', 0, 1, 0],
      ]);

      const replay = await runRecordedEvaluation(requests[1]!, fixture.database);
      expect(replay.replayed).toBe(true);
      expect(replay.evidenceDigest).toBe(persisted[1]!.evidenceDigest);
      const report = groupedReceiptReport([
        ...persisted.map((receipt, index) => ({ receipt, configuration: configurations[index]! })),
        { receipt: replay, configuration: strict! },
      ]);
      expect(report.groups).toHaveLength(3);
      const strictGroup = report.groups.find(
        (group) =>
          group.configuration.preset === 'strict' && group.configuration.modelVersion === '1',
      );
      expect(strictGroup).toMatchObject({
        completedRuns: 1,
        completedCases: 2,
        metrics: {
          truePositives: 0,
          falsePositives: 1,
          falseNegatives: 1,
          cleanCases: 1,
          falseBlocks: 1,
        },
      });
      expect(
        report.groups.map((group) => [
          group.configuration.preset,
          group.configuration.modelVersion,
          group.completedRuns,
          group.completedCases,
        ]),
      ).toEqual([
        ['strict', '2', 1, 2],
        ['strict', '1', 1, 2],
        ['standard', '1', 1, 2],
      ]);

      const beforeConflict = await store.read({ tenantId, runId: runIds[1]! });
      await expect(
        runRecordedEvaluation(
          {
            ...requests[1]!,
            records: requests[1]!.records.map((record, index) =>
              index === 0 ? { ...record, elapsedMs: record.elapsedMs + 1 } : record,
            ),
          },
          fixture.database,
        ),
      ).rejects.toMatchObject({ reason: 'conflict' });
      expect(await store.read({ tenantId, runId: runIds[1]! })).toEqual(beforeConflict);
    } finally {
      await fixture.close();
    }
  }, 125000);
});
