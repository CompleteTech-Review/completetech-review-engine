import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { groupedReceiptReport, type GroupedReceiptInput } from '../src/grouped-receipt-report.js';
import {
  presetPrFindingRatesReport,
  type PresetPrFindingRatesInput,
  type PresetPrFindingRatesReport,
} from '../src/preset-pr-finding-rates.js';
import { aggregateEvaluationScores } from '../src/scoring.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const hash = (value: string) => evaluationDocumentDigest(value);
const baseConfig: Config = {
  mode: 'recorded-reference-v1',
  agent: 'reviewer',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '1',
  model: 'model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};

function makeResult(
  caseId: string,
  tp: number,
  fp: number,
  fn: number,
  overrides: Partial<EvaluationCaseResult> = {},
): EvaluationCaseResult {
  return {
    caseId,
    caseDigest: hash(`case:${caseId}`),
    headDigest: hash(`head:${caseId}`),
    resultDigest: hash(`result:${caseId}:${tp}:${fp}:${fn}`),
    status: 'completed',
    truePositives: tp,
    falsePositives: fp,
    falseNegatives: fn,
    blockingTruePositives: tp,
    blockingFalsePositives: fp,
    expectedFindings: tp + fn,
    actualFindings: tp + fp,
    clean: tp + fn === 0,
    falseBlock: tp + fn === 0 && fp > 0,
    inlineComments: tp + fp,
    elapsedMs: 10,
    inputTokens: 2,
    outputTokens: 1,
    ...overrides,
  };
}

function makeReceipt(
  id: number,
  results: EvaluationCaseResult[],
  options: { config?: Config; status?: 'completed' | 'failed'; corpus?: string } = {},
): EvaluationReceipt {
  const configuration = options.config ?? baseConfig;
  const status = options.status ?? 'completed';
  const outcome = {
    status,
    metrics: status === 'completed' ? aggregateEvaluationScores(results) : null,
  };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash(options.corpus ?? 'corpus'),
    configurationDigest: evaluationDocumentDigest(configuration),
    configuration,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: hash('runner'),
    },
    baselineRunId: null,
    epoch: '1',
    outcome,
    results,
    evidenceDigest: evaluationDocumentDigest({
      outcome,
      results: [...results].sort((a, b) =>
        a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0,
      ),
    }),
    replayed: false,
  };
}

const entry = (r: EvaluationReceipt): GroupedReceiptInput => ({
  receipt: r,
  configuration: r.configuration as Config,
});

const mapping = (
  r: EvaluationReceipt,
  caseId: string,
  repository: string,
  pullRequestNumber: number,
  preset = (r.configuration as Config).preset,
) => ({
  evaluationRunId: r.runId,
  caseId,
  repository,
  pullRequestNumber,
  preset,
});

function assertReconcilesWithGroupedReport(
  report: PresetPrFindingRatesReport,
  evaluations: readonly GroupedReceiptInput[],
) {
  const grouped = groupedReceiptReport(evaluations);
  expect(report.groups).toHaveLength(grouped.groups.length);
  for (let index = 0; index < grouped.groups.length; index++) {
    const expected = grouped.groups[index]!;
    const actual = report.groups[index]!;
    expect(actual.corpusDigest).toBe(expected.corpusDigest);
    expect(actual.configuration).toEqual(expected.configuration);
    expect(actual.configurationDigests).toEqual(expected.configurationDigests);
    expect(actual.completedRuns).toBe(expected.completedRuns);
    expect(actual.completedCases).toBe(expected.completedCases);
    expect(actual.incompleteRuns).toEqual(expected.incompleteRuns);
    expect(actual.metrics).toEqual(expected.metrics);

    const mappedCases = actual.pullRequests.reduce((sum, pr) => sum + pr.completedCases, 0);
    const mappedTp = actual.pullRequests.reduce((sum, pr) => sum + pr.truePositives, 0);
    const mappedFp = actual.pullRequests.reduce((sum, pr) => sum + pr.falsePositives, 0);
    const mappedFn = actual.pullRequests.reduce((sum, pr) => sum + pr.falseNegatives, 0);

    expect(mappedCases + actual.unmapped.completedCases).toBe(expected.completedCases);
    expect(mappedTp + actual.unmapped.truePositives).toBe(expected.metrics?.truePositives ?? 0);
    expect(mappedFp + actual.unmapped.falsePositives).toBe(expected.metrics?.falsePositives ?? 0);
    expect(mappedFn + actual.unmapped.falseNegatives).toBe(expected.metrics?.falseNegatives ?? 0);
  }
}

describe('preset PR finding rates snapshot', () => {
  it('rejects changing property getters on input collections', () => {
    const first = makeReceipt(1, [makeResult('case-a', 1, 0, 0)]);
    const second = makeReceipt(2, [makeResult('case-a', 0, 2, 1)]);
    const firstMappings = [mapping(first, 'case-a', 'Org/Repo', 1)];
    const secondMappings = [mapping(second, 'case-a', 'Org/Repo', 1)];

    let evalReads = 0;
    let mapReads = 0;
    const inputWithEvalGetter: PresetPrFindingRatesInput = {
      get evaluations() {
        evalReads += 1;
        return evalReads === 1 ? [entry(first)] : [entry(second)];
      },
      mappings: firstMappings,
    };
    expect(() => presetPrFindingRatesReport(inputWithEvalGetter)).toThrow();

    const inputWithMappingGetter: PresetPrFindingRatesInput = {
      evaluations: [entry(first)],
      get mappings() {
        mapReads += 1;
        return mapReads === 1 ? firstMappings : secondMappings;
      },
    };
    expect(() => presetPrFindingRatesReport(inputWithMappingGetter)).toThrow();
  });

  it('rejects changing index getters and sparse or malformed later entries', () => {
    const valid = makeReceipt(1, [makeResult('case-a', 1, 0, 0)]);
    const swapped = makeReceipt(1, [makeResult('case-a', 0, 5, 0)]);

    const evalsWithIndexGetter: GroupedReceiptInput[] = [];
    let reads = 0;
    Object.defineProperty(evalsWithIndexGetter, 0, {
      enumerable: true,
      get() {
        reads += 1;
        return entry(reads === 1 ? valid : swapped);
      },
    });
    expect(() =>
      presetPrFindingRatesReport({
        evaluations: evalsWithIndexGetter,
        mappings: [mapping(valid, 'case-a', 'org/repo', 1)],
      }),
    ).toThrow();

    expect(() =>
      presetPrFindingRatesReport({
        evaluations: [entry(valid)],
        mappings: [
          mapping(valid, 'case-a', 'org/repo', 1),
          null as unknown as PresetPrFindingRatesInput['mappings'][number],
        ],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');

    expect(() =>
      presetPrFindingRatesReport({
        evaluations: [entry(valid)],
        mappings: [
          mapping(valid, 'case-a', 'org/repo', 1),
          {
            ...mapping(valid, 'case-b', 'org/repo', 2),
            pullRequestNumber: 0,
          },
        ],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');

    const malformedLaterEval = [
      entry(valid),
      entry(makeReceipt(2, [makeResult('case-b', 1, 0, 0)])),
    ];
    malformedLaterEval[1] = {
      ...malformedLaterEval[1]!,
      receipt: {
        ...malformedLaterEval[1]!.receipt,
        evidenceDigest: hash('tampered'),
      },
    };
    expect(() =>
      presetPrFindingRatesReport({
        evaluations: malformedLaterEval,
        mappings: [mapping(valid, 'case-a', 'org/repo', 1)],
      }),
    ).toThrow('Invalid receipt evidence');
  });

  it('deduplicates identical receipt replays and rejects conflicting mappings', () => {
    const run = makeReceipt(1, [makeResult('case-a', 2, 1, 0), makeResult('case-b', 0, 0, 0)]);
    const evaluations = [entry(run), entry({ ...run, replayed: true })];
    const mappings = [mapping(run, 'case-a', '  Org/Repo  ', 9)];

    const report = presetPrFindingRatesReport({ evaluations, mappings });
    assertReconcilesWithGroupedReport(report, evaluations);
    expect(report.groups[0]?.pullRequests).toEqual([
      {
        runId: run.runId,
        repository: 'org/repo',
        pullRequestNumber: 9,
        completedCases: 1,
        truePositives: 2,
        falsePositives: 1,
        falseNegatives: 0,
        precision: 2 / 3,
        recall: 1,
      },
    ]);
    expect(report.groups[0]?.unmapped).toEqual({
      completedCases: 1,
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 0,
    });

    expect(() =>
      presetPrFindingRatesReport({
        evaluations,
        mappings: [mapping(run, 'case-a', 'org/repo', 9), mapping(run, 'case-a', 'org/repo', 10)],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');
  });

  it('isolates independent runs sharing a case ID and reconciles counts under permutation', () => {
    const runOne = makeReceipt(1, [
      makeResult('shared', 2, 1, 0),
      makeResult('clean-zero', 0, 0, 0),
    ]);
    const runTwo = makeReceipt(2, [makeResult('shared', 0, 3, 2), makeResult('extra', 1, 0, 1)]);
    const failed = makeReceipt(3, [makeResult('shared', 4, 4, 4)], { status: 'failed' });

    const evaluationsA = [
      entry(runOne),
      entry({ ...runOne, replayed: true }),
      entry(runTwo),
      entry(failed),
    ];
    const evaluationsB = [
      entry(failed),
      entry(runTwo),
      entry(runOne),
      entry({ ...runOne, replayed: true }),
    ];

    const mappingsA = [
      mapping(runOne, 'shared', 'Org/Repo', 7),
      mapping(runOne, 'clean-zero', 'org/repo', 8),
      mapping(runTwo, 'shared', 'ORG/REPO', 7),
    ];
    const mappingsB = [mappingsA[2]!, mappingsA[0]!, mappingsA[1]!];

    const reportA = presetPrFindingRatesReport({ evaluations: evaluationsA, mappings: mappingsA });
    const reportB = presetPrFindingRatesReport({ evaluations: evaluationsB, mappings: mappingsB });

    expect(reportA).toEqual(reportB);
    assertReconcilesWithGroupedReport(reportA, evaluationsA);
    assertReconcilesWithGroupedReport(reportB, evaluationsB);

    expect(reportA.groups[0]?.pullRequests).toEqual([
      {
        runId: runOne.runId,
        repository: 'org/repo',
        pullRequestNumber: 7,
        completedCases: 1,
        truePositives: 2,
        falsePositives: 1,
        falseNegatives: 0,
        precision: 2 / 3,
        recall: 1,
      },
      {
        runId: runOne.runId,
        repository: 'org/repo',
        pullRequestNumber: 8,
        completedCases: 1,
        truePositives: 0,
        falsePositives: 0,
        falseNegatives: 0,
        precision: null,
        recall: null,
      },
      {
        runId: runTwo.runId,
        repository: 'org/repo',
        pullRequestNumber: 7,
        completedCases: 1,
        truePositives: 0,
        falsePositives: 3,
        falseNegatives: 2,
        precision: 0,
        recall: 0,
      },
    ]);
    expect(reportA.groups[0]?.unmapped).toEqual({
      completedCases: 1,
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 1,
    });
  });
});
