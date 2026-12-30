import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as DB from '@ctr/db';
import {
  evaluationDocumentDigest,
  type EvaluationBeginRequest,
  type EvaluationFinishRequest,
  type EvaluationReceipt,
  type EvaluationRuntimeProvenance,
  type TenantDatabase,
} from '@ctr/db';
import { composeConsolidatedReview, runMockReview } from '@ctr/review';
import type { DiffPositionContext, MockReviewResult } from '@ctr/review';
import {
  evaluationHeadSha,
  type LoadedEvaluationCase,
  type LoadedEvaluationCorpus,
} from '../src/corpus.js';
import { groupedReceiptReport } from '../src/grouped-receipt-report.js';
import { combinedPresetMetricsReport } from '../src/combined-preset-metrics.js';
import type { RecordedEvaluationOutput } from '../src/recorded-replay.js';

type RecordedEvaluationConfiguration = Extract<
  DB.EvaluationConfiguration,
  { mode: 'recorded-reference-v1' }
>;

interface PendingClaim {
  readonly begin: EvaluationBeginRequest;
  readonly epoch: string;
}

const storeState = vi.hoisted(() => {
  const pending = new Map<string, PendingClaim>();
  const committed = new Map<string, EvaluationReceipt>();
  const capturedFinishes: EvaluationFinishRequest[] = [];
  let nextEpoch = 1;

  const key = (tenantId: string, runId: string) => `${tenantId}:${runId}`;
  const sortCaseResults = <T extends { caseId: string }>(results: readonly T[]): T[] =>
    [...results].sort((a, b) => (a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0));

  const begin = vi.fn(async (request: EvaluationBeginRequest) => {
    const id = key(request.tenantId, request.runId);
    const existing = committed.get(id);
    if (existing) {
      return { kind: 'replayed' as const, receipt: { ...existing, replayed: true } };
    }
    if (pending.has(id)) {
      return { kind: 'busy' as const };
    }
    const epoch = String(nextEpoch++);
    pending.set(id, { begin: structuredClone(request), epoch });
    return { kind: 'claimed' as const, epoch };
  });

  const finish = vi.fn(async (request: EvaluationFinishRequest): Promise<EvaluationReceipt> => {
    const id = key(request.tenantId, request.runId);
    const claim = pending.get(id);
    if (!claim || claim.epoch !== request.epoch) {
      throw new Error('Stale or missing in-memory claim');
    }
    capturedFinishes.push(structuredClone(request));
    const orderedResults = sortCaseResults(structuredClone(request.results));
    const outcome = structuredClone(request.outcome);
    const receipt: EvaluationReceipt = {
      runId: request.runId,
      corpusDigest: claim.begin.corpusDigest,
      configurationDigest: claim.begin.configurationDigest,
      configuration: structuredClone(claim.begin.configuration),
      runtimeProvenance: structuredClone(claim.begin.runtimeProvenance),
      baselineRunId: claim.begin.baselineRunId ?? null,
      epoch: request.epoch,
      outcome,
      results: orderedResults,
      evidenceDigest: evaluationDocumentDigest({ outcome, results: orderedResults }),
      replayed: false,
    };
    pending.delete(id);
    committed.set(id, receipt);
    return structuredClone(receipt);
  });

  const reset = () => {
    pending.clear();
    committed.clear();
    capturedFinishes.length = 0;
    nextEpoch = 1;
    begin.mockClear();
    finish.mockClear();
  };

  return { begin, finish, pending, committed, capturedFinishes, reset };
});

vi.mock('@ctr/db', async (original) => ({
  ...(await original<typeof DB>()),
  openEvaluationStore: () => ({ begin: storeState.begin, finish: storeState.finish }),
}));

// Keep real replay scoring and persistence handoff; only the store boundary is in-memory.
import { runRecordedEvaluation } from '../src/recorded-run.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

const tenantId = '10000000-0000-4000-8000-000000000001';
const runIds = {
  aRun1: '10000000-0000-4000-8000-000000000101',
  aRun2: '10000000-0000-4000-8000-000000000102',
  bRun1: '10000000-0000-4000-8000-000000000201',
  cRun1: '10000000-0000-4000-8000-000000000301',
  wrongConfig: '10000000-0000-4000-8000-000000000901',
} as const;

const runtimeProvenance: EvaluationRuntimeProvenance = {
  runnerVersion: 'ctr-eval/recorded-reference-v1',
  nodeVersion: process.version,
  executableDigest: hash('synthetic-matrix-runner'),
};

const cases: LoadedEvaluationCase[] = [
  {
    id: 'clean-case',
    caseDigest: hash('case:clean-case'),
    baseDigest: hash('base:clean-case'),
    headDigest: hash('head:clean-case'),
    diffDigest: hash('diff:clean-case'),
    repository: 'synthetic/synthetic-review-example',
    path: 'src/clean.tsx',
    headContent: 'export const ok = 1;',
    expected: [],
  },
  {
    id: 'blocker-case',
    caseDigest: hash('case:blocker-case'),
    baseDigest: hash('base:blocker-case'),
    headDigest: hash('head:blocker-case'),
    diffDigest: hash('diff:blocker-case'),
    repository: 'synthetic/synthetic-review-example',
    path: 'src/blocker.tsx',
    headContent: 'eval(input);',
    expected: [
      {
        file: 'src/blocker.tsx',
        severity: 'blocker',
        title: 'Avoid eval() on untrusted input',
        line: 1,
      },
    ],
  },
];

const corpus: LoadedEvaluationCorpus = {
  id: 'synthetic-matrix-corpus',
  revision: 'v1',
  cases,
  provenance: {
    id: 'synthetic-matrix-corpus',
    revision: 'v1',
    format: 'companion-v1+exact-matchers/v1',
    manifestDigest: hash('manifest:synthetic-matrix-corpus:v1'),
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
const db = {} as TenantDatabase;

function makeConfig(overrides: {
  agent: string;
  agentVersion: string;
  preset: string;
  presetVersion: string;
  model: string;
  modelVersion: string;
}): RecordedEvaluationConfiguration {
  return {
    mode: 'recorded-reference-v1',
    ...overrides,
    perCaseTimeoutMs: 1000,
    totalTimeoutMs: 10000,
  };
}

const configA = makeConfig({
  agent: 'reviewer-a',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '1',
  model: 'synth-model',
  modelVersion: '1',
});
const configB = makeConfig({
  agent: 'reviewer-a',
  agentVersion: '1',
  preset: 'strict',
  presetVersion: '2',
  model: 'synth-model',
  modelVersion: '1',
});
const configC = makeConfig({
  agent: 'reviewer-b',
  agentVersion: '2',
  preset: 'strict',
  presetVersion: '2',
  model: 'synth-model',
  modelVersion: '2',
});

async function buildRecord(
  item: LoadedEvaluationCase,
  configuration: RecordedEvaluationConfiguration,
  content: string,
  elapsedMs: number,
  options: { positioned?: boolean; maxInlineComments?: number } = {},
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
    findings: base.findings.map((finding) => ({
      ...finding,
      line: 1,
    })),
    ...(options.maxInlineComments === undefined
      ? {}
      : {
          policy: {
            ...base.policy,
            values: { ...base.policy.values, maxInlineComments: options.maxInlineComments },
          },
        }),
  };
  const context: DiffPositionContext | undefined = options.positioned
    ? {
        snapshot: {
          owner: item.repository.split('/')[0]!,
          repo: item.repository.split('/')[1]!,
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
              additions: content.split('\n').length,
              deletions: 0,
              changes: content.split('\n').length,
              content,
            },
          ],
          diff: `diff --git a/${item.path} b/${item.path}\n--- /dev/null\n+++ b/${item.path}\n@@ -0,0 +1,${content.split('\n').length} @@\n+${content.replaceAll('\n', '\n+')}${content.endsWith('\n') ? '' : '\n\\ No newline at end of file'}\n`,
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
    corpusDigest,
    configurationDigest: evaluationDocumentDigest(configuration),
    result,
    publication: composeConsolidatedReview(result, context),
    elapsedMs,
  };
}

describe('recorded matrix replay handoff', () => {
  beforeEach(() => {
    storeState.reset();
  });

  it('persists a synthetic matrix through real replay scoring and reports exact grouped totals', async () => {
    const cleanCase = cases[0]!;
    const blockerCase = cases[1]!;

    const requestA1 = {
      tenantId,
      runId: runIds.aRun1,
      corpus,
      configuration: configA,
      runtimeProvenance,
      // Clean case has 0 findings; blocker case matches the expected eval() blocker (1 TP, 1 inline).
      records: [
        await buildRecord(cleanCase, configA, 'export const ok = 1;', 10),
        await buildRecord(blockerCase, configA, 'eval(input);', 12, { positioned: true }),
      ],
    };
    const requestA2 = {
      tenantId,
      runId: runIds.aRun2,
      corpus,
      configuration: configA,
      runtimeProvenance,
      // Clean case falsely triggers eval() blocker (1 FP, 1 falseBlock, 1 inline); blocker case misses (1 FN).
      records: [
        await buildRecord(cleanCase, configA, 'eval(input);', 8, { positioned: true }),
        await buildRecord(blockerCase, configA, 'export const missed = 1;', 9, {
          positioned: true,
        }),
      ],
    };
    const requestB1 = {
      tenantId,
      runId: runIds.bRun1,
      corpus,
      configuration: configB,
      runtimeProvenance,
      records: [
        await buildRecord(cleanCase, configB, 'export const ok = 1;', 6),
        await buildRecord(blockerCase, configB, 'eval(input);', 7),
      ],
    };
    const requestC1 = {
      tenantId,
      runId: runIds.cRun1,
      corpus,
      configuration: configC,
      runtimeProvenance,
      records: [
        await buildRecord(cleanCase, configC, 'export const ok = 1;', 5),
        await buildRecord(blockerCase, configC, 'eval(input);', 5, {
          positioned: true,
          maxInlineComments: 0,
        }),
      ],
    };

    const receiptA1 = await runRecordedEvaluation(requestA1, db);
    const receiptA2 = await runRecordedEvaluation(requestA2, db);
    const receiptB1 = await runRecordedEvaluation(requestB1, db);
    const receiptC1 = await runRecordedEvaluation(requestC1, db);

    // The in-memory store constructs these receipts; keep the test explicit about
    // the receipt fields it does cover without implying the database builder ran.
    for (const receipt of [receiptA1, receiptA2, receiptB1, receiptC1]) {
      expect(receipt.epoch).toBeTruthy();
      expect(receipt.replayed).toBe(false);
      expect(receipt.evidenceDigest).toBe(
        evaluationDocumentDigest({ outcome: receipt.outcome, results: receipt.results }),
      );
    }

    expect(storeState.begin).toHaveBeenCalledTimes(4);
    expect(storeState.finish).toHaveBeenCalledTimes(4);
    expect(storeState.capturedFinishes.map((entry) => entry.epoch)).toEqual(['1', '2', '3', '4']);
    expect(receiptA1.results.map(({ caseId, inlineComments }) => [caseId, inlineComments])).toEqual(
      [
        ['blocker-case', 1],
        ['clean-case', 0],
      ],
    );
    expect(receiptA2.results.map(({ caseId, inlineComments }) => [caseId, inlineComments])).toEqual(
      [
        ['blocker-case', 0],
        ['clean-case', 1],
      ],
    );
    expect(receiptB1.results.every(({ inlineComments }) => inlineComments === 0)).toBe(true);
    expect(receiptC1.results.every(({ inlineComments }) => inlineComments === 0)).toBe(true);
    expect(
      storeState.capturedFinishes.map((entry) => ({
        runId: entry.runId,
        tenantId: entry.tenantId,
        status: entry.outcome.status,
      })),
    ).toEqual([
      { runId: runIds.aRun1, tenantId, status: 'completed' },
      { runId: runIds.aRun2, tenantId, status: 'completed' },
      { runId: runIds.bRun1, tenantId, status: 'completed' },
      { runId: runIds.cRun1, tenantId, status: 'completed' },
    ]);

    const initialReport = groupedReceiptReport([
      { receipt: receiptA1, configuration: configA },
      { receipt: receiptA2, configuration: configA },
      { receipt: receiptB1, configuration: configB },
      { receipt: receiptC1, configuration: configC },
    ]);

    expect(initialReport.version).toBe(1);
    expect(initialReport.groups).toHaveLength(3);

    const groupA = initialReport.groups.find(
      (g) => g.configuration.agent === 'reviewer-a' && g.configuration.preset === 'standard',
    );
    const groupB = initialReport.groups.find(
      (g) => g.configuration.agent === 'reviewer-a' && g.configuration.preset === 'strict',
    );
    const groupC = initialReport.groups.find(
      (g) => g.configuration.agent === 'reviewer-b' && g.configuration.preset === 'strict',
    );

    expect(groupA).toMatchObject({
      corpusDigest,
      configurationDigests: [evaluationDocumentDigest(configA)],
      completedRuns: 2,
      completedCases: 4,
      incompleteRuns: [],
      metrics: {
        truePositives: 1,
        falsePositives: 1,
        falseNegatives: 1,
        precision: 0.5,
        recall: 0.5,
        blockingTruePositives: 1,
        blockingFalsePositives: 1,
        blockingPrecision: 0.5,
        cleanCases: 2,
        falseBlocks: 1,
        falseBlockRate: 0.5,
        inlineCommentsPerPr: 0.5,
      },
      timeToFirstReview: null,
      timeToFirstReviewStatus: 'not_measured',
      costPerPr: null,
      costPerPrStatus: 'not_measured',
    });

    expect(groupB).toMatchObject({
      corpusDigest,
      configurationDigests: [evaluationDocumentDigest(configB)],
      completedRuns: 1,
      completedCases: 2,
      incompleteRuns: [],
      metrics: {
        truePositives: 1,
        falsePositives: 0,
        falseNegatives: 0,
        precision: 1,
        recall: 1,
        blockingTruePositives: 1,
        blockingFalsePositives: 0,
        blockingPrecision: 1,
        cleanCases: 1,
        falseBlocks: 0,
        falseBlockRate: 0,
        inlineCommentsPerPr: 0,
      },
      timeToFirstReview: null,
      timeToFirstReviewStatus: 'not_measured',
      costPerPr: null,
      costPerPrStatus: 'not_measured',
    });

    expect(groupC).toMatchObject({
      corpusDigest,
      configurationDigests: [evaluationDocumentDigest(configC)],
      completedRuns: 1,
      completedCases: 2,
      incompleteRuns: [],
      metrics: {
        truePositives: 1,
        falsePositives: 0,
        falseNegatives: 0,
        precision: 1,
        recall: 1,
        blockingTruePositives: 1,
        blockingFalsePositives: 0,
        blockingPrecision: 1,
        cleanCases: 1,
        falseBlocks: 0,
        falseBlockRate: 0,
        inlineCommentsPerPr: 0,
      },
      timeToFirstReview: null,
      timeToFirstReviewStatus: 'not_measured',
      costPerPr: null,
      costPerPrStatus: 'not_measured',
    });

    // Replay an already completed run: it must not call finish again or alter totals.
    const finishCountBeforeReplay = storeState.finish.mock.calls.length;
    const replayedA1 = await runRecordedEvaluation(requestA1, db);
    expect(replayedA1.replayed).toBe(true);
    expect(replayedA1.evidenceDigest).toBe(receiptA1.evidenceDigest);
    expect(storeState.finish).toHaveBeenCalledTimes(finishCountBeforeReplay);

    const replayedReport = groupedReceiptReport([
      { receipt: receiptA1, configuration: configA },
      { receipt: replayedA1, configuration: configA },
      { receipt: receiptA2, configuration: configA },
      { receipt: receiptB1, configuration: configB },
      { receipt: receiptC1, configuration: configC },
    ]);
    expect(replayedReport).toEqual(initialReport);

    const evaluations = [
      { receipt: receiptA1, configuration: configA },
      { receipt: receiptA2, configuration: configA },
      { receipt: receiptB1, configuration: configB },
      { receipt: receiptC1, configuration: configC },
    ];
    const caseResults = evaluations.flatMap(({ receipt }) =>
      receipt.results.map((result) => ({ receipt, result })),
    );
    const key = (runId: string, caseId: string) => `${runId}:${caseId}`;
    const microsByCase = new Map([
      [key(runIds.aRun1, 'clean-case'), 100],
      [key(runIds.aRun1, 'blocker-case'), 200],
      [key(runIds.aRun2, 'clean-case'), 300],
      [key(runIds.aRun2, 'blocker-case'), 400],
      [key(runIds.bRun1, 'clean-case'), 500],
      [key(runIds.bRun1, 'blocker-case'), 600],
      [key(runIds.cRun1, 'clean-case'), 700],
      [key(runIds.cRun1, 'blocker-case'), 800],
    ]);
    const mappings = caseResults.map(({ receipt, result }) => ({
      evaluationRunId: receipt.runId,
      caseId: result.caseId,
      repository: 'synthetic/synthetic-review-example',
      pullRequestNumber: 1,
      preset: receipt.configuration.preset,
    }));
    const observations = caseResults
      .filter(
        ({ receipt, result }) =>
          // Leave one strict reviewer-a case without an actual spend observation.
          !(receipt.runId === runIds.bRun1 && result.caseId === 'blocker-case'),
      )
      .map(({ receipt, result }) => ({
        evaluationRunId: receipt.runId,
        caseId: result.caseId,
        reviewRunId: `synthetic-review-${receipt.runId}-${result.caseId}`,
        completedAt: '2026-12-29T12:00:00Z',
        actualMicros: microsByCase.get(key(receipt.runId, result.caseId))!,
      }));
    const admittedCases = caseResults.filter(
      ({ receipt, result }) =>
        // Leave one reviewer-b strict case without an admission.
        !(receipt.runId === runIds.cRun1 && result.caseId === 'blocker-case'),
    );
    const admissions = admittedCases.map(({ receipt, result }, index) => ({
      runId: receipt.runId,
      caseId: result.caseId,
      corpusDigest: receipt.corpusDigest,
      configurationDigest: receipt.configurationDigest,
      headDigest: result.headDigest,
      admittedAtMs: 1000 + index * 100,
      failedAtMs: null,
    }));
    const publications = admissions.map((admission, index) => ({
      runId: admission.runId,
      caseId: admission.caseId,
      corpusDigest: admission.corpusDigest,
      configurationDigest: admission.configurationDigest,
      headDigest: admission.headDigest,
      receiptId: `synthetic-publication-${admission.runId}-${admission.caseId}`,
      publishedAtMs: admission.admittedAtMs + 40 + index * 10,
      verified: true as const,
    }));
    const combinedInput = {
      evaluations,
      mappings,
      observations,
      admissions,
      publications,
      asOfMs: 5000,
      deadlineMs: 100,
    };
    const combinedReport = combinedPresetMetricsReport(combinedInput);
    const combinedA = combinedReport.groups.find(
      (group) =>
        group.configuration.agent === 'reviewer-a' && group.configuration.preset === 'standard',
    );
    const combinedB = combinedReport.groups.find(
      (group) =>
        group.configuration.agent === 'reviewer-a' && group.configuration.preset === 'strict',
    );
    const combinedC = combinedReport.groups.find(
      (group) =>
        group.configuration.agent === 'reviewer-b' && group.configuration.preset === 'strict',
    );

    expect(combinedA).toMatchObject({
      metrics: {
        truePositives: 1,
        falsePositives: 1,
        falseNegatives: 1,
        precision: 0.5,
        recall: 0.5,
        falseBlocks: 1,
        falseBlockRate: 0.5,
        inlineCommentsPerPr: 0.5,
      },
      costCoverage: { completedCases: 4, mappedCases: 4, observedCases: 4, complete: true },
      costPerPr: { preset: 'standard', pullRequests: 1, runs: 4, totalActualMicros: 1000 },
      costPerPrStatus: 'measured',
      firstReview: {
        sampleCount: 4,
        pending: 0,
        failed: 0,
        late: 0,
        durationsMs: [40, 50, 60, 70],
      },
    });
    expect(combinedB).toMatchObject({
      metrics: {
        truePositives: 1,
        falsePositives: 0,
        falseNegatives: 0,
        precision: 1,
        recall: 1,
        falseBlocks: 0,
        falseBlockRate: 0,
        inlineCommentsPerPr: 0,
      },
      costCoverage: { completedCases: 2, mappedCases: 2, observedCases: 1, complete: false },
      costPerPr: null,
      costPerPrStatus: 'not_measured',
      firstReview: { sampleCount: 2, pending: 0, failed: 0, late: 0, durationsMs: [80, 90] },
    });
    expect(combinedC).toMatchObject({
      metrics: {
        truePositives: 1,
        falsePositives: 0,
        falseNegatives: 0,
        precision: 1,
        recall: 1,
        falseBlocks: 0,
        falseBlockRate: 0,
        inlineCommentsPerPr: 0,
      },
      costCoverage: { completedCases: 2, mappedCases: 2, observedCases: 2, complete: true },
      costPerPr: { preset: 'strict', pullRequests: 1, runs: 2, totalActualMicros: 1500 },
      costPerPrStatus: 'measured',
      firstReview: { sampleCount: 1, pending: 0, failed: 0, late: 0, durationsMs: [100] },
    });

    // The replayed receipt replaces its original in the repeated report; reordered
    // observations and a duplicate verified publication retry leave results stable.
    const retriedReport = combinedPresetMetricsReport({
      ...combinedInput,
      evaluations: [
        { receipt: replayedA1, configuration: configA },
        { receipt: receiptC1, configuration: configC },
        { receipt: receiptA2, configuration: configA },
        { receipt: receiptB1, configuration: configB },
      ],
      observations: [...observations].reverse(),
      publications: [...publications].reverse().concat(publications[0]!),
    });
    expect(retriedReport).toEqual(combinedReport);
  }, 20000);

  it('rejects a recording bound to the wrong configuration before persistence', async () => {
    const cleanCase = cases[0]!;
    const blockerCase = cases[1]!;

    const mismatchedRequest = {
      tenantId,
      runId: runIds.wrongConfig,
      corpus,
      configuration: configB,
      runtimeProvenance,
      // Bind recordings to configA while claiming the run under configB.
      records: [
        await buildRecord(cleanCase, configA, 'export const ok = 1;', 10),
        await buildRecord(blockerCase, configA, 'eval(input);', 12),
      ],
    };

    await expect(runRecordedEvaluation(mismatchedRequest, db)).rejects.toThrow();
    expect(storeState.begin).not.toHaveBeenCalled();
    expect(storeState.finish).not.toHaveBeenCalled();
    expect(storeState.committed.size).toBe(0);
    expect(storeState.pending.size).toBe(0);
  });

  it.each(['location', 'finding linkage'] as const)(
    'rejects a mutated inline publication %s before persistence',
    async (mutation) => {
      const item = cases[1]!;
      const record = await buildRecord(item, configA, 'eval(input);', 4, { positioned: true });
      expect(record.publication.review.comments).toHaveLength(1);
      const comment = record.publication.review.comments[0]!;
      const clean = await buildRecord(cases[0]!, configA, 'export const ok = 1;', 4);
      const publication =
        mutation === 'location'
          ? {
              ...record.publication,
              review: {
                ...record.publication.review,
                comments: [{ ...comment, path: 'src/elsewhere.ts' }],
              },
            }
          : {
              ...record.publication,
              noiseBudget: {
                ...record.publication.noiseBudget,
                inlineFindingIds: ['unlinked-finding'],
              },
            };
      await expect(
        runRecordedEvaluation(
          {
            tenantId,
            runId: runIds.wrongConfig,
            corpus,
            configuration: configA,
            runtimeProvenance,
            records: [clean, { ...record, publication }],
          },
          db,
        ),
      ).rejects.toThrow();
      expect(storeState.begin).not.toHaveBeenCalled();
      expect(storeState.finish).not.toHaveBeenCalled();
      expect(storeState.committed.size).toBe(0);
    },
  );
});
