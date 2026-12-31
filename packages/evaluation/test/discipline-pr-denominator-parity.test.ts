import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import type {
  EvaluationCaseCostObservation,
  EvaluationCasePullRequestMapping,
} from '../src/baseline-cost-evidence.js';
import { disciplineCostByPr } from '../src/discipline-cost-by-pr.js';
import { disciplineFirstReview } from '../src/discipline-first-review.js';
import type { DisciplineCaseAssignment } from '../src/discipline-corpus-metrics.js';
import type { GroupedReceiptInput } from '../src/grouped-receipt-report.js';
import { aggregateEvaluationScores } from '../src/scoring.js';

type Configuration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const hash = (value: string) => evaluationDocumentDigest(value);
const corpus = { id: 'parity-corpus', revision: '1', digest: hash('parity-corpus') };
const configuration = (presetVersion: string): Configuration => ({
  mode: 'recorded-reference-v1',
  agent: 'reviewer',
  agentVersion: '1',
  preset: 'review',
  presetVersion,
  model: 'model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
});
const result = (caseId: string): EvaluationCaseResult => ({
  caseId,
  caseDigest: hash(`case:${caseId}`),
  headDigest: hash(`head:${caseId}`),
  resultDigest: hash(`result:${caseId}`),
  status: 'completed',
  truePositives: 0,
  falsePositives: 0,
  falseNegatives: 0,
  blockingTruePositives: 0,
  blockingFalsePositives: 0,
  expectedFindings: 0,
  actualFindings: 0,
  clean: true,
  falseBlock: false,
  inlineComments: 0,
  elapsedMs: 90000,
  inputTokens: 0,
  outputTokens: 0,
});
function receipt(id: number, config: Configuration, caseIds: string[]): EvaluationReceipt {
  const results = caseIds.map(result);
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(results) };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: corpus.digest,
    configurationDigest: evaluationDocumentDigest(config),
    configuration: config,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: hash('runner'),
    },
    baselineRunId: null,
    epoch: '1',
    outcome,
    results,
    evidenceDigest: evaluationDocumentDigest({ outcome, results }),
    replayed: false,
  };
}
const mapping = (
  run: EvaluationReceipt,
  caseId: string,
  repository: string,
  pullRequestNumber: number,
): EvaluationCasePullRequestMapping => ({
  evaluationRunId: run.runId,
  caseId,
  repository,
  pullRequestNumber,
  preset: run.configuration.preset,
});
const observation = (
  run: EvaluationReceipt,
  caseId: string,
  actualMicros: number,
): EvaluationCaseCostObservation => ({
  evaluationRunId: run.runId,
  caseId,
  reviewRunId: `review-${run.runId}-${caseId}`,
  completedAt: '2026-02-03T04:05:06Z',
  actualMicros,
});
const assignment = (caseId: string, discipline: string): DisciplineCaseAssignment => ({
  caseId,
  discipline,
});
const admission = (run: EvaluationReceipt, caseId: string, admittedAtMs: number) => ({
  runId: run.runId,
  caseId,
  corpusDigest: run.corpusDigest,
  configurationDigest: run.configurationDigest,
  headDigest: run.results.find((item) => item.caseId === caseId)!.headDigest,
  admittedAtMs,
  failedAtMs: null,
});
const publication = (item: ReturnType<typeof admission>, publishedAtMs: number) => ({
  ...item,
  receiptId: `publication-${item.caseId}`,
  publishedAtMs,
  verified: true as const,
});

describe('discipline PR denominator parity replay', () => {
  it('keeps cost and first publication attributed across runs, repositories, disciplines, and preset versions', () => {
    const v1 = configuration('1');
    const v2 = configuration('2');
    const run1 = receipt(1, v1, ['a', 'b', 'c']);
    const run2 = receipt(2, v2, ['a', 'b', 'c']);
    const assignments = [
      assignment('a', 'api'),
      assignment('a', 'web'),
      assignment('b', 'api'),
      assignment('c', 'api'),
    ];
    const costAssignments = [
      assignment('a', 'api'),
      assignment('b', 'api'),
      assignment('c', 'api'),
    ];
    const mappings = [
      mapping(run1, 'a', 'org/alpha', 17),
      mapping(run1, 'b', 'org/alpha', 17),
      mapping(run1, 'c', 'org/beta', 17),
      mapping(run2, 'a', 'org/alpha', 17),
      mapping(run2, 'b', 'org/alpha', 17),
      mapping(run2, 'c', 'org/beta', 17),
    ];
    const observations = [
      observation(run1, 'a', 100),
      observation(run1, 'b', 200),
      observation(run1, 'c', 50),
      observation(run2, 'a', 400),
      observation(run2, 'b', 500),
      observation(run2, 'c', 600),
    ];
    const a = admission(run1, 'a', 100);
    const b = admission(run1, 'b', 200);
    const c = admission(run1, 'c', 300);
    const d = admission(run2, 'a', 400);
    const e = admission(run2, 'b', 500);
    const f = admission(run2, 'c', 600);
    const firstReviewInput = {
      receipts: [
        { receipt: run1, configuration: v1 },
        { receipt: run2, configuration: v2 },
      ] satisfies GroupedReceiptInput[],
      assignments,
      mappings,
      admissions: [a, b, c, d, e, f],
      publications: [
        publication(a, 160),
        publication(b, 280),
        publication(c, 330),
        publication(d, 510),
        publication(e, 620),
        publication(f, 630),
      ],
      asOfMs: 1000,
      deadlineMs: 100,
    };

    const costReport = disciplineCostByPr({
      corpus,
      assignments: costAssignments,
      runs: [
        { receipt: run1, configuration: v1 },
        { receipt: run2, configuration: v2 },
      ],
      mappings,
      observations,
    });
    const costRow = (presetVersion: string, discipline: string) =>
      costReport.groups.find(
        (group) => group.group.presetVersion === presetVersion && group.discipline === discipline,
      )!;
    // Independently hand-summed: api v1 = 100 + 200 + 50 across two PR identities;
    // api v2 = 400 + 500 + 600 across two PR identities. Totals are ledger micros.
    expect(costRow('1', 'api')).toMatchObject({
      costCoverage: { completedCases: 3, mappedCases: 3, observedCases: 3, complete: true },
      costPerPr: { runs: 3, pullRequests: 2, totalActualMicros: 350, averageActualMicros: 175 },
      costPerPrStatus: 'measured',
    });
    expect(costRow('2', 'api')).toMatchObject({
      costCoverage: { completedCases: 3, mappedCases: 3, observedCases: 3, complete: true },
      costPerPr: { runs: 3, pullRequests: 2, totalActualMicros: 1500, averageActualMicros: 750 },
    });

    const latencyReport = disciplineFirstReview(firstReviewInput);
    const latencyRow = (presetVersion: string, discipline: string) =>
      latencyReport.groups.find(
        (group) =>
          group.configuration.presetVersion === presetVersion && group.discipline === discipline,
      )!;
    const apiV1 = latencyRow('1', 'api');
    expect(apiV1.caseCount).toBe(3);
    expect(apiV1.pullRequestLatency).toEqual([
      {
        repository: 'org/alpha',
        pullRequestNumber: 17,
        caseCount: 2,
        observedCases: 2,
        pending: 0,
        failed: 0,
        late: 0,
        missingAdmissionCount: 0,
        earliestVerifiedReview: expect.objectContaining({
          caseId: 'a',
          admittedAtMs: 100,
          publishedAtMs: 160,
          durationMs: 60,
        }),
      },
      {
        repository: 'org/beta',
        pullRequestNumber: 17,
        caseCount: 1,
        observedCases: 1,
        pending: 0,
        failed: 0,
        late: 0,
        missingAdmissionCount: 0,
        earliestVerifiedReview: expect.objectContaining({
          caseId: 'c',
          admittedAtMs: 300,
          publishedAtMs: 330,
          durationMs: 30,
        }),
      },
    ]);
    expect(latencyRow('1', 'web')).toMatchObject({
      caseCount: 1,
      pullRequestLatency: [
        {
          repository: 'org/alpha',
          pullRequestNumber: 17,
          caseCount: 1,
          earliestVerifiedReview: { durationMs: 60 },
        },
      ],
    });
    expect(latencyRow('2', 'api')).toMatchObject({
      caseCount: 3,
      pullRequestLatency: [
        {
          repository: 'org/alpha',
          pullRequestNumber: 17,
          caseCount: 2,
          earliestVerifiedReview: { durationMs: 110 },
        },
        {
          repository: 'org/beta',
          pullRequestNumber: 17,
          caseCount: 1,
          earliestVerifiedReview: { durationMs: 30 },
        },
      ],
    });

    expect(
      disciplineCostByPr({
        corpus,
        assignments: [...costAssignments].reverse(),
        runs: [
          { receipt: run2, configuration: v2 },
          { receipt: run1, configuration: v1 },
        ],
        mappings: [...mappings].reverse(),
        observations: [...observations].reverse(),
      }),
    ).toEqual(costReport);
    expect(
      disciplineFirstReview({
        ...firstReviewInput,
        receipts: [...firstReviewInput.receipts].reverse(),
        assignments: [...assignments].reverse(),
        mappings: [...mappings].reverse(),
        admissions: [f, e, d, c, b, a],
        publications: [...firstReviewInput.publications].reverse(),
      }),
    ).toEqual(latencyReport);

    const withoutMapping = disciplineCostByPr({
      corpus,
      assignments: costAssignments,
      runs: [{ receipt: run1, configuration: v1 }],
      mappings: mappings.filter(
        (item) => item.evaluationRunId === run1.runId && item.caseId !== 'b',
      ),
      observations: observations.filter(
        (item) => item.evaluationRunId === run1.runId && item.caseId !== 'b',
      ),
    });
    expect(
      withoutMapping.groups.find(
        (group) => group.group.presetVersion === '1' && group.discipline === 'api',
      ),
    ).toMatchObject({
      costCoverage: { completedCases: 3, mappedCases: 2, observedCases: 2, complete: false },
      costPerPr: null,
      costPerPrStatus: 'not_measured',
    });
    const firstReviewWithoutMapping = disciplineFirstReview({
      ...firstReviewInput,
      mappings: mappings.filter((item) => item.caseId !== 'b'),
    });
    expect(latencyRowIn(firstReviewWithoutMapping, '1', 'api')).toMatchObject({
      caseCount: 3,
      missingMappingCount: 1,
      unresolvedMappingCount: 1,
    });

    const withoutObservation = disciplineCostByPr({
      corpus,
      assignments: costAssignments,
      runs: [{ receipt: run1, configuration: v1 }],
      mappings: mappings.filter((item) => item.evaluationRunId === run1.runId),
      observations: observations.filter(
        (item) => item.evaluationRunId === run1.runId && item.caseId !== 'b',
      ),
    });
    expect(
      withoutObservation.groups.find(
        (group) => group.group.presetVersion === '1' && group.discipline === 'api',
      ),
    ).toMatchObject({
      costCoverage: { completedCases: 3, mappedCases: 3, observedCases: 2, complete: false },
      costPerPr: null,
      costPerPrStatus: 'not_measured',
    });

    const withoutPublication = disciplineFirstReview({
      ...firstReviewInput,
      publications: firstReviewInput.publications.filter((item) => item.caseId !== 'b'),
    });
    expect(latencyRowIn(withoutPublication, '1', 'api').pullRequestLatency[0]).toMatchObject({
      caseCount: 2,
      observedCases: 1,
      pending: 1,
      earliestVerifiedReview: { caseId: 'a', durationMs: 60 },
    });
  });
});

function latencyRowIn(
  report: ReturnType<typeof disciplineFirstReview>,
  presetVersion: string,
  discipline: string,
) {
  return report.groups.find(
    (group) =>
      group.configuration.presetVersion === presetVersion && group.discipline === discipline,
  )!;
}
