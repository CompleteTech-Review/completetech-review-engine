import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationOutcome,
  type EvaluationReceipt,
  type EvaluationRuntimeProvenance,
} from '@ctr/db';
import {
  composeConsolidatedReview,
  runMockReview,
  type DiffPositionContext,
  type MockReviewResult,
} from '@ctr/review';
import { combinedPresetMetricsReport } from '../src/combined-preset-metrics.js';
import {
  evaluationHeadSha,
  type LoadedEvaluationCase,
  type LoadedEvaluationCorpus,
} from '../src/corpus.js';
import { groupedReceiptReport, type GroupedReceiptInput } from '../src/grouped-receipt-report.js';
import { replayRecordedEvaluation, type RecordedEvaluationOutput } from '../src/recorded-replay.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

const TENANT_ID = '20000000-0000-4000-8000-000000000001';
const REPOSITORY = 'synthetic/synthetic-review-example' as const;

const runtimeProvenance: EvaluationRuntimeProvenance = {
  runnerVersion: 'ctr-eval/recorded-reference-v1',
  nodeVersion: process.version,
  executableDigest: hash('synthetic-recorded-metric-reconciliation-runner'),
};

function makeCase(input: {
  id: string;
  path: string;
  headContent: string;
  expected?: LoadedEvaluationCase['expected'];
}): LoadedEvaluationCase {
  return {
    id: input.id,
    caseDigest: hash(`case:${input.id}`),
    baseDigest: hash(`base:${input.id}`),
    headDigest: hash(`head:${input.id}`),
    diffDigest: hash(`diff:${input.id}`),
    repository: REPOSITORY,
    path: input.path,
    headContent: input.headContent,
    expected: input.expected ?? [],
  };
}

function makeCorpus(id: string, cases: readonly LoadedEvaluationCase[]): LoadedEvaluationCorpus {
  return {
    id,
    revision: 'v1',
    cases: [...cases],
    provenance: {
      id,
      revision: 'v1',
      format: 'companion-v1+exact-matchers/v1',
      manifestDigest: hash(`manifest:${id}:v1`),
      cases: cases.map(
        ({ id: caseId, caseDigest, baseDigest, headDigest, diffDigest, expected }) => ({
          id: caseId,
          caseDigest,
          baseDigest,
          headDigest,
          diffDigest,
          expectedFindings: expected.length,
        }),
      ),
    },
  };
}

function makeConfig(modelVersion: string): RecordedConfiguration {
  return {
    mode: 'recorded-reference-v1',
    agent: 'mock-reviewer',
    agentVersion: '1',
    preset: 'standard',
    presetVersion: '1',
    model: 'synth-model',
    modelVersion,
    perCaseTimeoutMs: 1000,
    totalTimeoutMs: 10000,
  };
}

function positionContextFor(
  result: MockReviewResult,
  item: LoadedEvaluationCase,
): DiffPositionContext {
  const content = item.headContent;
  const lineCount = content.split('\n').length;
  return {
    snapshot: {
      owner: item.repository.split('/')[0]!,
      repo: item.repository.split('/')[1]!,
      pullNumber: result.pullRequestNumber,
      headSha: result.headSha,
      files: [
        {
          filename: item.path,
          status: 'added',
          sha: createHash('sha1')
            .update(`blob ${Buffer.byteLength(content)}\0`)
            .update(content)
            .digest('hex'),
          additions: lineCount,
          deletions: 0,
          changes: lineCount,
          content,
        },
      ],
      diff: `diff --git a/${item.path} b/${item.path}\n--- /dev/null\n+++ b/${item.path}\n@@ -0,0 +1,${lineCount} @@\n+${content.replaceAll('\n', '\n+')}${content.endsWith('\n') ? '' : '\n\\ No newline at end of file'}\n`,
    },
    ranges: result.findings
      .map((finding, findingIndex) => ({ finding, findingIndex }))
      .filter(({ finding }) => finding.line !== undefined)
      .map(({ findingIndex }) => ({
        findingIndex,
        side: 'RIGHT' as const,
      })),
  };
}

async function buildRecords(
  corpus: LoadedEvaluationCorpus,
  configuration: RecordedConfiguration,
  elapsedByCaseId: Record<string, number>,
): Promise<RecordedEvaluationOutput[]> {
  const corpusDigest = evaluationDocumentDigest(corpus.provenance);
  const configurationDigest = evaluationDocumentDigest(configuration);
  return Promise.all(
    corpus.cases.map(async (item, index) => {
      const result = await runMockReview({
        tenantId: TENANT_ID,
        repository: item.repository,
        pullRequestNumber: index + 1,
        headSha: evaluationHeadSha(item.headDigest),
        files: [{ path: item.path, content: item.headContent }],
        reviewEventPolicy: 'state_driven',
      });
      const context = positionContextFor(result, item);
      const publication = composeConsolidatedReview(
        result,
        (context.ranges?.length ?? 0) > 0 ? context : undefined,
      );
      return {
        caseId: item.id,
        caseDigest: item.caseDigest,
        headDigest: item.headDigest,
        corpusDigest,
        configurationDigest,
        result,
        publication,
        elapsedMs: elapsedByCaseId[item.id] ?? 10,
      };
    }),
  );
}

function sortCaseResults<T extends { caseId: string }>(results: readonly T[]): T[] {
  return [...results].sort((a, b) => (a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0));
}

function wrapReceipt(input: {
  runId: string;
  corpus: LoadedEvaluationCorpus;
  configuration: RecordedConfiguration;
  epoch: string;
  outcome: EvaluationOutcome;
  results: readonly EvaluationCaseResult[];
  replayed?: boolean;
}): EvaluationReceipt {
  const ordered = sortCaseResults(input.results);
  return {
    runId: input.runId,
    corpusDigest: evaluationDocumentDigest(input.corpus.provenance),
    configurationDigest: evaluationDocumentDigest(input.configuration),
    configuration: structuredClone(input.configuration),
    runtimeProvenance: structuredClone(runtimeProvenance),
    baselineRunId: null,
    epoch: input.epoch,
    outcome: structuredClone(input.outcome),
    results: ordered,
    evidenceDigest: evaluationDocumentDigest({ outcome: input.outcome, results: ordered }),
    replayed: input.replayed ?? false,
  };
}

function entry(
  receipt: EvaluationReceipt,
  configuration: RecordedConfiguration,
): GroupedReceiptInput {
  return { receipt, configuration };
}

function rotate<T>(items: readonly T[], shift: number): T[] {
  if (items.length === 0) return [];
  const offset = ((shift % items.length) + items.length) % items.length;
  return [...items.slice(offset), ...items.slice(0, offset)];
}

// Primary 4-case corpus: caught blocker, clean advisory, false block, and missed defect.
const mainCorpus = makeCorpus('reconciliation-main', [
  makeCase({
    id: 'caught-blocker',
    path: 'src/caught.tsx',
    headContent: 'eval(input);',
    expected: [
      {
        file: 'src/caught.tsx',
        severity: 'blocker',
        title: 'Avoid eval() on untrusted input',
        line: 1,
      },
    ],
  }),
  makeCase({
    id: 'clean-advisory',
    path: 'src/advisory.ts',
    headContent: 'export const ok = 1;',
    expected: [],
  }),
  makeCase({
    id: 'false-block',
    path: 'src/false-block.tsx',
    headContent: 'eval(input);',
    expected: [],
  }),
  makeCase({
    id: 'missed-defect',
    path: 'src/missed.tsx',
    headContent: 'export const ok = 1;',
    expected: [
      {
        file: 'src/missed.tsx',
        severity: 'blocker',
        title: 'Expected defect not flagged',
        line: 1,
      },
    ],
  }),
]);

// Differently sized 1-case corpus with zero actual findings and zero clean cases (null denominators).
const missedOnlyCorpus = makeCorpus('reconciliation-missed-only', [
  makeCase({
    id: 'only-missed',
    path: 'src/only-missed.tsx',
    headContent: 'export const ok = 1;',
    expected: [
      {
        file: 'src/only-missed.tsx',
        severity: 'blocker',
        title: 'Expected defect not flagged',
        line: 1,
      },
    ],
  }),
]);

// Differently sized 2-case clean corpus (precision, recall, and blockingPrecision are null).
const cleanOnlyCorpus = makeCorpus('reconciliation-clean-only', [
  makeCase({
    id: 'clean-one',
    path: 'src/clean-one.tsx',
    headContent: 'export const one = 1;',
    expected: [],
  }),
  makeCase({
    id: 'clean-two',
    path: 'src/clean-two.tsx',
    headContent: 'export const two = 2;',
    expected: [],
  }),
]);

const configV1 = makeConfig('1');
const configV2 = makeConfig('2');

const runIds = {
  mainV1: '20000000-0000-4000-8000-000000000101',
  mainV1Failed: '20000000-0000-4000-8000-000000000102',
  mainV2: '20000000-0000-4000-8000-000000000201',
  missedOnlyV1: '20000000-0000-4000-8000-000000000301',
  cleanOnlyV1: '20000000-0000-4000-8000-000000000401',
  incompleteOnlyV1: '20000000-0000-4000-8000-000000000501',
} as const;

describe('recorded metric reconciliation', () => {
  it('reconciles hand-calculated quality across differently sized corpora, replay, incomplete runs, changed model version, cost/latency evidence, and shuffled rows', async () => {
    const mainV1Records = await buildRecords(mainCorpus, configV1, {
      'caught-blocker': 15,
      'clean-advisory': 25,
      'false-block': 35,
      'missed-defect': 45,
    });
    const mainV2Records = await buildRecords(mainCorpus, configV2, {
      'caught-blocker': 12,
      'clean-advisory': 22,
      'false-block': 32,
      'missed-defect': 42,
    });
    const missedOnlyRecords = await buildRecords(missedOnlyCorpus, configV1, {
      'only-missed': 18,
    });
    const cleanOnlyRecords = await buildRecords(cleanOnlyCorpus, configV1, {
      'clean-one': 11,
      'clean-two': 19,
    });

    const mainV1Replay = replayRecordedEvaluation(mainCorpus, configV1, mainV1Records);
    const mainV2Replay = replayRecordedEvaluation(mainCorpus, configV2, mainV2Records);
    const missedOnlyReplay = replayRecordedEvaluation(
      missedOnlyCorpus,
      configV1,
      missedOnlyRecords,
    );
    const cleanOnlyReplay = replayRecordedEvaluation(cleanOnlyCorpus, configV1, cleanOnlyRecords);

    // Check individual case classifications produced by the real mock review and replay scorer.
    const byId = (results: readonly EvaluationCaseResult[]) =>
      new Map(results.map((item) => [item.caseId, item]));
    const mainCases = byId(mainV1Replay.results);
    expect(mainCases.get('caught-blocker')).toMatchObject({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      blockingTruePositives: 1,
      blockingFalsePositives: 0,
      clean: false,
      falseBlock: false,
      inlineComments: 1,
    });
    expect(mainCases.get('clean-advisory')).toMatchObject({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 0,
      blockingTruePositives: 0,
      blockingFalsePositives: 0,
      clean: true,
      falseBlock: false,
      inlineComments: 0,
    });
    expect(mainCases.get('false-block')).toMatchObject({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 0,
      blockingTruePositives: 0,
      blockingFalsePositives: 1,
      clean: true,
      falseBlock: true,
      inlineComments: 1,
    });
    expect(mainCases.get('missed-defect')).toMatchObject({
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 1,
      blockingTruePositives: 0,
      blockingFalsePositives: 0,
      clean: false,
      falseBlock: false,
      inlineComments: 0,
    });

    // Wrap replay results in valid synthetic receipts (no store or provider calls).
    const mainV1Receipt = wrapReceipt({
      runId: runIds.mainV1,
      corpus: mainCorpus,
      configuration: configV1,
      epoch: '1',
      outcome: mainV1Replay.outcome,
      results: mainV1Replay.results,
    });
    const mainV1DuplicateReplay: EvaluationReceipt = { ...mainV1Receipt, replayed: true };
    const mainV1FailedReceipt = wrapReceipt({
      runId: runIds.mainV1Failed,
      corpus: mainCorpus,
      configuration: configV1,
      epoch: '2',
      outcome: { status: 'failed', metrics: null },
      results: mainV1Replay.results,
    });
    const mainV2Receipt = wrapReceipt({
      runId: runIds.mainV2,
      corpus: mainCorpus,
      configuration: configV2,
      epoch: '3',
      outcome: mainV2Replay.outcome,
      results: mainV2Replay.results,
    });
    const missedOnlyReceipt = wrapReceipt({
      runId: runIds.missedOnlyV1,
      corpus: missedOnlyCorpus,
      configuration: configV1,
      epoch: '4',
      outcome: missedOnlyReplay.outcome,
      results: missedOnlyReplay.results,
    });
    const cleanOnlyReceipt = wrapReceipt({
      runId: runIds.cleanOnlyV1,
      corpus: cleanOnlyCorpus,
      configuration: configV1,
      epoch: '5',
      outcome: cleanOnlyReplay.outcome,
      results: cleanOnlyReplay.results,
    });
    // Incomplete-only group using a distinct modelVersion so it cannot merge with completed runs.
    const incompleteOnlyConfig = makeConfig('3');
    const incompleteOnlyReceipt = wrapReceipt({
      runId: runIds.incompleteOnlyV1,
      corpus: cleanOnlyCorpus,
      configuration: incompleteOnlyConfig,
      epoch: '6',
      outcome: { status: 'cancelled', metrics: null },
      results: cleanOnlyReplay.results,
    });

    const evaluations: GroupedReceiptInput[] = [
      entry(mainV1Receipt, configV1),
      entry(mainV1DuplicateReplay, configV1),
      entry(mainV1FailedReceipt, configV1),
      entry(mainV2Receipt, configV2),
      entry(missedOnlyReceipt, configV1),
      entry(cleanOnlyReceipt, configV1),
      entry(incompleteOnlyReceipt, incompleteOnlyConfig),
    ];

    const mappings = [
      // mainV1 (4 cases, all mapped)
      ...mainV1Receipt.results.map((item, idx) => ({
        evaluationRunId: mainV1Receipt.runId,
        caseId: item.caseId,
        repository: REPOSITORY,
        pullRequestNumber: 10 + idx,
        preset: configV1.preset,
      })),
      // mainV2 (4 cases, all mapped)
      ...mainV2Receipt.results.map((item, idx) => ({
        evaluationRunId: mainV2Receipt.runId,
        caseId: item.caseId,
        repository: REPOSITORY,
        pullRequestNumber: 20 + idx,
        preset: configV2.preset,
      })),
      // cleanOnlyV1 (2 cases, all mapped)
      ...cleanOnlyReceipt.results.map((item, idx) => ({
        evaluationRunId: cleanOnlyReceipt.runId,
        caseId: item.caseId,
        repository: REPOSITORY,
        pullRequestNumber: 30 + idx,
        preset: configV1.preset,
      })),
    ];

    const mainV1Micros = [1000, 2000, 0, 500];
    const observations = [
      ...mainV1Receipt.results.map((item, idx) => ({
        evaluationRunId: mainV1Receipt.runId,
        caseId: item.caseId,
        reviewRunId: `review-${mainV1Receipt.runId}-${item.caseId}`,
        completedAt: '2026-06-01T00:00:00Z',
        actualMicros: mainV1Micros[idx]!,
      })),
      // Explicit zero spend for modelVersion 2 must remain measured zero.
      ...mainV2Receipt.results.map((item) => ({
        evaluationRunId: mainV2Receipt.runId,
        caseId: item.caseId,
        reviewRunId: `review-${mainV2Receipt.runId}-${item.caseId}`,
        completedAt: '2026-06-01T00:01:00Z',
        actualMicros: 0,
      })),
      ...cleanOnlyReceipt.results.map((item, idx) => ({
        evaluationRunId: cleanOnlyReceipt.runId,
        caseId: item.caseId,
        reviewRunId: `review-${cleanOnlyReceipt.runId}-${item.caseId}`,
        completedAt: '2026-06-01T00:02:00Z',
        actualMicros: idx === 0 ? 400 : 800,
      })),
    ];

    const admit = (
      receipt: EvaluationReceipt,
      item: EvaluationCaseResult,
      admittedAtMs: number,
    ) => ({
      runId: receipt.runId,
      caseId: item.caseId,
      corpusDigest: receipt.corpusDigest,
      configurationDigest: receipt.configurationDigest,
      headDigest: item.headDigest,
      admittedAtMs,
      failedAtMs: null,
    });
    const publish = (
      admission: ReturnType<typeof admit>,
      receiptId: string,
      publishedAtMs: number,
    ) => ({
      runId: admission.runId,
      caseId: admission.caseId,
      corpusDigest: admission.corpusDigest,
      configurationDigest: admission.configurationDigest,
      headDigest: admission.headDigest,
      receiptId,
      publishedAtMs,
      verified: true as const,
    });

    // mainV1: 3 admitted (2 published, 1 pending), 1 missing admission.
    const mainV1Admissions = [
      admit(mainV1Receipt, mainV1Receipt.results[0]!, 100),
      admit(mainV1Receipt, mainV1Receipt.results[1]!, 100),
      admit(mainV1Receipt, mainV1Receipt.results[2]!, 100),
    ];
    // mainV2: all 4 admitted and published with distinct durations.
    const mainV2Admissions = mainV2Receipt.results.map((item) => admit(mainV2Receipt, item, 200));

    const admissions = [...mainV1Admissions, ...mainV2Admissions];
    const publications = [
      publish(mainV1Admissions[0]!, 'pub-v1-0', 150),
      publish(mainV1Admissions[1]!, 'pub-v1-1', 260),
      publish(mainV2Admissions[0]!, 'pub-v2-0', 220),
      publish(mainV2Admissions[1]!, 'pub-v2-1', 240),
      publish(mainV2Admissions[2]!, 'pub-v2-2', 260),
      publish(mainV2Admissions[3]!, 'pub-v2-3', 280),
    ];

    const grouped = groupedReceiptReport(evaluations);
    const combinedEmpty = combinedPresetMetricsReport({
      evaluations,
      mappings: [],
      observations: [],
      admissions: [],
      publications: [],
      asOfMs: 500,
      deadlineMs: 100,
    });
    const combined = combinedPresetMetricsReport({
      evaluations,
      mappings,
      observations,
      admissions,
      publications,
      asOfMs: 500,
      deadlineMs: 100,
    });

    const findGroup = <T extends { corpusDigest: string; configuration: RecordedConfiguration }>(
      groups: readonly T[],
      corpus: LoadedEvaluationCorpus,
      configuration: RecordedConfiguration,
    ): T => {
      const digest = evaluationDocumentDigest(corpus.provenance);
      const match = groups.find(
        (group) =>
          group.corpusDigest === digest &&
          group.configuration.modelVersion === configuration.modelVersion,
      );
      expect(match).toBeDefined();
      return match!;
    };

    expect(grouped.groups).toHaveLength(5);
    expect(combined.groups).toHaveLength(5);
    expect(combinedEmpty.groups).toHaveLength(5);

    // Adding cost or latency evidence must not alter any quality field.
    for (const [index, group] of grouped.groups.entries()) {
      expect(combinedEmpty.groups[index]!.metrics).toEqual(group.metrics);
      expect(combined.groups[index]!.metrics).toEqual(group.metrics);
      expect(combined.groups[index]!.completedRuns).toBe(group.completedRuns);
      expect(combined.groups[index]!.completedCases).toBe(group.completedCases);
      expect(combined.groups[index]!.incompleteRuns).toEqual(group.incompleteRuns);
    }

    // Hand-calculated 4-case metrics (shared by modelVersion 1 and modelVersion 2):
    // TP = 1 (caught-blocker), FP = 2 (clean-advisory + false-block), FN = 1 (missed-defect)
    // precision = 1/3, recall = 1/2, blockingTP = 1, blockingFP = 1, blockingPrecision = 1/2
    // cleanCases = 2, falseBlocks = 1, falseBlockRate = 1/2, inlineCommentsPerPr = 2/4 = 0.5
    const expectedMainMetrics = {
      truePositives: 1,
      falsePositives: 2,
      falseNegatives: 1,
      precision: 1 / 3,
      recall: 1 / 2,
      blockingTruePositives: 1,
      blockingFalsePositives: 1,
      blockingPrecision: 1 / 2,
      cleanCases: 2,
      falseBlocks: 1,
      falseBlockRate: 1 / 2,
      inlineCommentsPerPr: 2 / 4,
    };

    const mainV1Group = findGroup(combined.groups, mainCorpus, configV1);
    expect(mainV1Group).toMatchObject({
      completedRuns: 1,
      completedCases: 4,
      incompleteRuns: [{ runId: runIds.mainV1Failed, status: 'failed' }],
      metrics: expectedMainMetrics,
      costCoverage: { completedCases: 4, mappedCases: 4, observedCases: 4, complete: true },
      costPerPr: { totalActualMicros: 3500 },
      costPerPrStatus: 'measured',
      missingAdmissionCount: 1,
      firstReview: { sampleCount: 3, pending: 1, failed: 0, late: 2, durationsMs: [50, 160] },
    });

    const mainV2Group = findGroup(combined.groups, mainCorpus, configV2);
    expect(mainV2Group.configurationDigests).not.toEqual(mainV1Group.configurationDigests);
    expect(mainV2Group).toMatchObject({
      configuration: { modelVersion: '2' },
      completedRuns: 1,
      completedCases: 4,
      incompleteRuns: [],
      metrics: expectedMainMetrics,
      costCoverage: { completedCases: 4, mappedCases: 4, observedCases: 4, complete: true },
      costPerPr: { totalActualMicros: 0 },
      costPerPrStatus: 'measured',
      missingAdmissionCount: 0,
      firstReview: {
        sampleCount: 4,
        pending: 0,
        failed: 0,
        late: 0,
        durationsMs: [20, 40, 60, 80],
      },
    });

    // 1-case missed-only corpus: precision, blockingPrecision, and falseBlockRate are null.
    const missedGroup = findGroup(combined.groups, missedOnlyCorpus, configV1);
    expect(missedGroup).toMatchObject({
      completedRuns: 1,
      completedCases: 1,
      incompleteRuns: [],
      metrics: {
        truePositives: 0,
        falsePositives: 0,
        falseNegatives: 1,
        precision: null,
        recall: 0,
        blockingTruePositives: 0,
        blockingFalsePositives: 0,
        blockingPrecision: null,
        cleanCases: 0,
        falseBlocks: 0,
        falseBlockRate: null,
        inlineCommentsPerPr: 0,
      },
      costCoverage: { completedCases: 1, mappedCases: 0, observedCases: 0, complete: false },
      costPerPr: null,
      costPerPrStatus: 'not_measured',
      missingAdmissionCount: 1,
      firstReview: { sampleCount: 0, pending: 0, failed: 0, late: 0, durationsMs: [] },
    });

    // 2-case clean-only corpus: precision, recall, and blockingPrecision are null; falseBlockRate is 0.
    const cleanGroup = findGroup(combined.groups, cleanOnlyCorpus, configV1);
    expect(cleanGroup).toMatchObject({
      completedRuns: 1,
      completedCases: 2,
      incompleteRuns: [],
      metrics: {
        truePositives: 0,
        falsePositives: 0,
        falseNegatives: 0,
        precision: null,
        recall: null,
        blockingTruePositives: 0,
        blockingFalsePositives: 0,
        blockingPrecision: null,
        cleanCases: 2,
        falseBlocks: 0,
        falseBlockRate: 0,
        inlineCommentsPerPr: 0,
      },
      costCoverage: { completedCases: 2, mappedCases: 2, observedCases: 2, complete: true },
      costPerPr: { totalActualMicros: 1200 },
      costPerPrStatus: 'measured',
      missingAdmissionCount: 2,
      firstReview: { sampleCount: 0, pending: 0, failed: 0, late: 0, durationsMs: [] },
    });

    // Incomplete-only group has metrics: null and zero completed runs/cases.
    const incompleteGroup = findGroup(combined.groups, cleanOnlyCorpus, incompleteOnlyConfig);
    expect(incompleteGroup).toMatchObject({
      completedRuns: 0,
      completedCases: 0,
      incompleteRuns: [{ runId: runIds.incompleteOnlyV1, status: 'cancelled' }],
      metrics: null,
      costCoverage: { completedCases: 0, mappedCases: 0, observedCases: 0, complete: false },
      costPerPr: null,
      costPerPrStatus: 'not_measured',
      missingAdmissionCount: 0,
      firstReview: { sampleCount: 0, pending: 0, failed: 0, late: 0, durationsMs: [] },
    });

    // Shuffling every input row set must produce identical grouped and combined reports.
    const shuffledEvaluations = rotate(evaluations.toReversed(), 2);
    const shuffledCombined = combinedPresetMetricsReport({
      evaluations: shuffledEvaluations,
      mappings: rotate(mappings.toReversed(), 3),
      observations: rotate(observations.toReversed(), 5),
      admissions: rotate(admissions.toReversed(), 2),
      publications: rotate(publications.toReversed(), 4),
      asOfMs: 500,
      deadlineMs: 100,
    });
    expect(groupedReceiptReport(shuffledEvaluations)).toEqual(grouped);
    expect(shuffledCombined).toEqual(combined);
  });
});
