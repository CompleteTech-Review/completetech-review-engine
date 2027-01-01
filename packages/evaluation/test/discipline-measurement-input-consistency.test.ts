import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import {
  baselineCostEvidenceReport,
  type EvaluationCaseCostObservation,
  type EvaluationCasePullRequestMapping,
} from '../src/baseline-cost-evidence.js';
import type { DisciplineCaseAssignment } from '../src/discipline-corpus-metrics.js';
import { disciplineCostByPr, type DisciplineCostByPrInput } from '../src/discipline-cost-by-pr.js';
import {
  disciplineFirstReview,
  type DisciplineFirstReviewInput,
} from '../src/discipline-first-review.js';
import type { GroupedReceiptInput } from '../src/grouped-receipt-report.js';
import { reviewLatencyByPullRequest } from '../src/review-latency-by-pull-request.js';
import { aggregateEvaluationScores } from '../src/scoring.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

const hash = (value: string) => evaluationDocumentDigest(value);

const baseConfig: RecordedConfiguration = {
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

const corpus = { id: 'synthetic-corpus', revision: '1', digest: hash('synthetic-corpus') };

function makeCaseResult(caseId: string, head = `head-${caseId}`): EvaluationCaseResult {
  return {
    caseId,
    caseDigest: hash(`case:${caseId}`),
    headDigest: hash(head),
    resultDigest: hash(`result:${caseId}:${head}`),
    status: 'completed',
    truePositives: 1,
    falsePositives: 0,
    falseNegatives: 0,
    blockingTruePositives: 1,
    blockingFalsePositives: 0,
    expectedFindings: 1,
    actualFindings: 1,
    clean: false,
    falseBlock: false,
    inlineComments: 1,
    elapsedMs: 10,
    inputTokens: 2,
    outputTokens: 1,
  };
}

function makeReceipt(
  id: number,
  results: EvaluationCaseResult[],
  options: {
    status?: 'completed' | 'failed';
    replayed?: boolean;
    configuration?: RecordedConfiguration;
  } = {},
): EvaluationReceipt {
  const configuration = options.configuration ?? baseConfig;
  const status = options.status ?? 'completed';
  const outcome =
    status === 'completed'
      ? { status, metrics: aggregateEvaluationScores(results) }
      : { status, metrics: null };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: corpus.digest,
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
      results: [...results].sort((a, b) => a.caseId.localeCompare(b.caseId)),
    }),
    replayed: options.replayed ?? false,
  };
}

const makeRun = (
  receipt: EvaluationReceipt,
  configuration: RecordedConfiguration = baseConfig,
): GroupedReceiptInput => ({ receipt, configuration });

const makeAssignment = (caseId: string, discipline: string): DisciplineCaseAssignment => ({
  caseId,
  discipline,
});

const makeMapping = (
  evaluationRunId: string,
  caseId: string,
  repository: string,
  pullRequestNumber: number,
  preset = baseConfig.preset,
): EvaluationCasePullRequestMapping => ({
  evaluationRunId,
  caseId,
  repository,
  pullRequestNumber,
  preset,
});

const makeObservation = (
  evaluationRunId: string,
  caseId: string,
  reviewRunId: string,
  actualMicros: number,
  extras: { committedMicros?: number; reservedMicros?: number } = {},
): EvaluationCaseCostObservation => ({
  evaluationRunId,
  caseId,
  reviewRunId,
  completedAt: '2026-02-03T04:05:06Z',
  actualMicros,
  ...extras,
});

const makeAdmission = (
  receipt: EvaluationReceipt,
  item: EvaluationCaseResult,
  admittedAtMs: number,
  failedAtMs: number | null = null,
) => ({
  runId: receipt.runId,
  caseId: item.caseId,
  corpusDigest: receipt.corpusDigest,
  configurationDigest: receipt.configurationDigest,
  headDigest: item.headDigest,
  admittedAtMs,
  failedAtMs,
});

const makePublication = (
  admission: ReturnType<typeof makeAdmission>,
  receiptId: string,
  publishedAtMs: number,
) => ({
  ...admission,
  receiptId,
  publishedAtMs,
  verified: true as const,
});

function makeSwappingIterator<T>(first: readonly T[], second: readonly T[]): readonly T[] {
  const arr = [...first];
  let iteration = 0;
  Object.defineProperty(arr, Symbol.iterator, {
    configurable: true,
    value() {
      iteration += 1;
      return (iteration === 1 ? first : second)[Symbol.iterator]();
    },
  });
  return arr;
}

describe('disciplineCostByPr input consistency', () => {
  it('rejects swapping iterators and proxies that move a costly case between disciplines on second read', () => {
    const r = makeReceipt(1, [makeCaseResult('cheap'), makeCaseResult('costly')]);
    const firstAssignments = [makeAssignment('cheap', 'api'), makeAssignment('costly', 'web')];
    const swappedAssignments = [makeAssignment('cheap', 'web'), makeAssignment('costly', 'api')];
    const mappings = [
      makeMapping(r.runId, 'cheap', 'org/repo', 1),
      makeMapping(r.runId, 'costly', 'org/repo', 2),
    ];
    const observations = [
      makeObservation(r.runId, 'cheap', 'rev-cheap', 10),
      makeObservation(r.runId, 'costly', 'rev-costly', 9000),
    ];

    expect(() =>
      disciplineCostByPr({
        corpus,
        assignments: makeSwappingIterator(firstAssignments, swappedAssignments),
        runs: [makeRun(r)],
        mappings,
        observations,
      }),
    ).toThrow('Invalid discipline receipt input');

    let reads = 0;
    const proxiedAssignments = new Proxy(firstAssignments, {
      get(target, prop, receiver) {
        if (prop === '1') {
          reads += 1;
          return reads === 1 ? target[1] : swappedAssignments[1];
        }
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });
    expect(() =>
      disciplineCostByPr({
        corpus,
        assignments: proxiedAssignments,
        runs: [makeRun(r)],
        mappings,
        observations,
      }),
    ).toThrow('Invalid discipline receipt input');
    expect(reads).toBe(0);

    expect(() =>
      disciplineCostByPr({
        corpus,
        assignments: firstAssignments,
        runs: new Proxy([makeRun(r)], {}),
        mappings,
        observations,
      }),
    ).toThrow('Invalid discipline receipt input');

    expect(() =>
      disciplineCostByPr({
        corpus,
        assignments: firstAssignments,
        runs: [makeRun(r)],
        mappings: new Proxy(mappings, {}),
        observations,
      }),
    ).toThrow('Invalid baseline cost evidence rows');

    expect(() =>
      disciplineCostByPr({
        corpus,
        assignments: firstAssignments,
        runs: [makeRun(r)],
        mappings,
        observations: new Proxy(observations, {}),
      }),
    ).toThrow('Invalid baseline cost evidence rows');

    expect(() =>
      disciplineCostByPr(
        new Proxy(
          {
            corpus,
            assignments: firstAssignments,
            runs: [makeRun(r)],
            mappings,
            observations,
          },
          {},
        ),
      ),
    ).toThrow('Invalid discipline receipt input');
  });

  it('rejects sparse arrays and accessor properties without invoking getters', () => {
    const r = makeReceipt(2, [makeCaseResult('a')]);
    const assignments = [makeAssignment('a', 'api')];
    const mappings = [makeMapping(r.runId, 'a', 'org/repo', 1)];
    const observations = [makeObservation(r.runId, 'a', 'rev-a', 50)];

    const sparseMappings = new Array<EvaluationCasePullRequestMapping>(2);
    sparseMappings[0] = mappings[0]!;
    expect(() =>
      disciplineCostByPr({
        corpus,
        assignments,
        runs: [makeRun(r)],
        mappings: sparseMappings,
        observations,
      }),
    ).toThrow('Invalid baseline cost evidence rows');

    let getterCalls = 0;
    const accessorInput = {
      corpus,
      runs: [makeRun(r)],
      mappings,
      observations,
    } as unknown as DisciplineCostByPrInput;
    Object.defineProperty(accessorInput, 'assignments', {
      enumerable: true,
      get() {
        getterCalls += 1;
        return assignments;
      },
    });
    expect(() => disciplineCostByPr(accessorInput)).toThrow('Invalid discipline receipt input');
    expect(getterCalls).toBe(0);

    const accessorObservations: EvaluationCaseCostObservation[] = [];
    Object.defineProperty(accessorObservations, '0', {
      enumerable: true,
      get() {
        getterCalls += 1;
        return observations[0]!;
      },
    });
    expect(() =>
      disciplineCostByPr({
        corpus,
        assignments,
        runs: [makeRun(r)],
        mappings,
        observations: accessorObservations,
      }),
    ).toThrow('Invalid baseline cost evidence rows');
    expect(getterCalls).toBe(0);
  });

  it('rejects conflicting mappings and enforces assignment length bounds', () => {
    const r = makeReceipt(3, [makeCaseResult('a')]);
    const assignments = [makeAssignment('a', 'api')];
    const observations = [makeObservation(r.runId, 'a', 'rev-a', 25)];

    expect(() =>
      disciplineCostByPr({
        corpus,
        assignments,
        runs: [makeRun(r)],
        mappings: [
          makeMapping(r.runId, 'a', 'org/repo', 1),
          makeMapping(r.runId, 'a', 'org/repo', 2),
        ],
        observations,
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');

    expect(() =>
      disciplineCostByPr({
        corpus,
        assignments: [],
        runs: [makeRun(r)],
        mappings: [],
        observations: [],
      }),
    ).toThrow('Invalid discipline receipt input');

    const tooMany = Array.from({ length: 33 }, (_, i) => makeAssignment(`c-${i}`, 'api'));
    expect(() =>
      disciplineCostByPr({
        corpus,
        assignments: tooMany,
        runs: [makeRun(r)],
        mappings: [],
        observations: [],
      }),
    ).toThrow('Invalid discipline receipt input');
  });

  it('handles optional cost fields, absent measurements, replayed receipts, shared PRs, and reconciles with baselineCostEvidenceReport', () => {
    const r = makeReceipt(4, [
      makeCaseResult('shared-1'),
      makeCaseResult('shared-2'),
      makeCaseResult('other-zero'),
      makeCaseResult('unobserved'),
    ]);
    const assignments = [
      makeAssignment('shared-1', 'api'),
      makeAssignment('shared-2', 'api'),
      makeAssignment('other-zero', 'web'),
      makeAssignment('unobserved', 'docs'),
    ];
    const mappings = [
      makeMapping(r.runId, 'shared-1', 'org/repo', 10),
      makeMapping(r.runId, 'shared-2', 'org/repo', 10),
      makeMapping(r.runId, 'other-zero', 'org/repo', 10),
      makeMapping(r.runId, 'unobserved', 'org/repo', 11),
    ];
    const observations = [
      makeObservation(r.runId, 'shared-1', 'rev-1', 100, {
        committedMicros: 120,
        reservedMicros: 150,
      }),
      makeObservation(r.runId, 'shared-2', 'rev-2', 200),
      makeObservation(r.runId, 'other-zero', 'rev-3', 0, { committedMicros: 0 }),
    ];

    const replayed = { ...r, replayed: true };
    const report = disciplineCostByPr({
      corpus,
      assignments,
      runs: [makeRun(r), makeRun(replayed)],
      mappings,
      observations,
    });

    const api = report.groups.find((g) => g.discipline === 'api')!;
    const web = report.groups.find((g) => g.discipline === 'web')!;
    const docs = report.groups.find((g) => g.discipline === 'docs')!;

    expect(api).toMatchObject({
      completedRuns: 1,
      costCoverage: { completedCases: 2, mappedCases: 2, observedCases: 2, complete: true },
      costPerPr: {
        runs: 2,
        pullRequests: 1,
        totalActualMicros: 300,
        averageActualMicros: 300,
        totalCommittedMicros: 120,
        totalReservedMicros: 150,
      },
      costPerPrStatus: 'measured',
    });
    expect(web).toMatchObject({
      costCoverage: { completedCases: 1, mappedCases: 1, observedCases: 1, complete: true },
      costPerPr: { totalActualMicros: 0, averageActualMicros: 0, totalCommittedMicros: 0 },
      costPerPrStatus: 'measured',
    });
    expect(docs).toMatchObject({
      costCoverage: { completedCases: 1, mappedCases: 1, observedCases: 0, complete: false },
      costPerPr: null,
      costPerPrStatus: 'not_measured',
    });

    // Reconcile single-discipline measured subset with baselineCostEvidenceReport.
    const singleRun = makeReceipt(5, [makeCaseResult('s1'), makeCaseResult('s2')]);
    const singleMappings = [
      makeMapping(singleRun.runId, 's1', 'org/repo', 42),
      makeMapping(singleRun.runId, 's2', 'org/repo', 42),
    ];
    const singleObservations = [
      makeObservation(singleRun.runId, 's1', 'sr-1', 40, { committedMicros: 50 }),
      makeObservation(singleRun.runId, 's2', 'sr-2', 60),
    ];
    const baseline = baselineCostEvidenceReport({
      evaluations: [makeRun(singleRun)],
      mappings: singleMappings,
      observations: singleObservations,
    }).groups[0]!;
    const discipline = disciplineCostByPr({
      corpus,
      assignments: [makeAssignment('s1', 'api'), makeAssignment('s2', 'api')],
      runs: [makeRun(singleRun)],
      mappings: singleMappings,
      observations: singleObservations,
    }).groups[0]!;
    expect(discipline.costCoverage).toEqual(baseline.costCoverage);
    expect(discipline.costPerPr).toEqual(baseline.costPerPr);
    expect(discipline.costPerPrStatus).toEqual(baseline.costPerPrStatus);
  });
});

describe('disciplineFirstReview input consistency', () => {
  it('rejects swapping iterators and proxies that move a slow case between disciplines on second read', () => {
    const r = makeReceipt(10, [makeCaseResult('fast'), makeCaseResult('slow')]);
    const [fast, slow] = r.results;
    const firstAssignments = [makeAssignment('fast', 'api'), makeAssignment('slow', 'web')];
    const swappedAssignments = [makeAssignment('fast', 'web'), makeAssignment('slow', 'api')];
    const mappings = [
      makeMapping(r.runId, 'fast', 'org/repo', 1),
      makeMapping(r.runId, 'slow', 'org/repo', 2),
    ];
    const aFast = makeAdmission(r, fast!, 100);
    const aSlow = makeAdmission(r, slow!, 100);
    const publications = [
      makePublication(aFast, 'pub-fast', 120),
      makePublication(aSlow, 'pub-slow', 900),
    ];

    expect(() =>
      disciplineFirstReview({
        receipts: [makeRun(r)],
        assignments: makeSwappingIterator(firstAssignments, swappedAssignments),
        mappings,
        admissions: [aFast, aSlow],
        publications,
        asOfMs: 1000,
        deadlineMs: 200,
      }),
    ).toThrow('Invalid discipline first-review assignments');

    let reads = 0;
    const proxiedAssignments = new Proxy(firstAssignments, {
      get(target, prop, receiver) {
        if (prop === '1') {
          reads += 1;
          return reads === 1 ? target[1] : swappedAssignments[1];
        }
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });
    expect(() =>
      disciplineFirstReview({
        receipts: [makeRun(r)],
        assignments: proxiedAssignments,
        mappings,
        admissions: [aFast, aSlow],
        publications,
        asOfMs: 1000,
        deadlineMs: 200,
      }),
    ).toThrow('Invalid discipline first-review assignments');
    expect(reads).toBe(0);

    expect(() =>
      disciplineFirstReview({
        receipts: new Proxy([makeRun(r)], {}),
        assignments: firstAssignments,
        mappings,
        admissions: [aFast, aSlow],
        publications,
        asOfMs: 1000,
        deadlineMs: 200,
      }),
    ).toThrow('Invalid review latency by pull-request input');

    expect(() =>
      disciplineFirstReview({
        receipts: [makeRun(r)],
        assignments: firstAssignments,
        mappings: new Proxy(mappings, {}),
        admissions: [aFast, aSlow],
        publications,
        asOfMs: 1000,
        deadlineMs: 200,
      }),
    ).toThrow('Invalid review latency by pull-request input');

    expect(() =>
      disciplineFirstReview({
        receipts: [makeRun(r)],
        assignments: firstAssignments,
        mappings,
        admissions: new Proxy([aFast, aSlow], {}),
        publications,
        asOfMs: 1000,
        deadlineMs: 200,
      }),
    ).toThrow('Invalid review latency by pull-request input');

    expect(() =>
      disciplineFirstReview({
        receipts: [makeRun(r)],
        assignments: firstAssignments,
        mappings,
        admissions: [aFast, aSlow],
        publications: new Proxy(publications, {}),
        asOfMs: 1000,
        deadlineMs: 200,
      }),
    ).toThrow('Invalid review latency by pull-request input');
  });

  it('rejects accessor properties on input and sparse entries without invoking getters', () => {
    const r = makeReceipt(11, [makeCaseResult('a')]);
    const a = makeAdmission(r, r.results[0]!, 100);
    const p = makePublication(a, 'pub-a', 150);
    let getterCalls = 0;

    const accessorInput = {
      receipts: [makeRun(r)],
      assignments: [makeAssignment('a', 'api')],
      mappings: [makeMapping(r.runId, 'a', 'org/repo', 1)],
      admissions: [a],
      publications: [p],
      deadlineMs: 200,
    } as unknown as DisciplineFirstReviewInput;
    Object.defineProperty(accessorInput, 'asOfMs', {
      enumerable: true,
      get() {
        getterCalls += 1;
        return 1000;
      },
    });
    expect(() => disciplineFirstReview(accessorInput)).toThrow(
      'Invalid review latency by pull-request input',
    );
    expect(getterCalls).toBe(0);

    const sparseMappings = new Array<EvaluationCasePullRequestMapping>(2);
    sparseMappings[0] = makeMapping(r.runId, 'a', 'org/repo', 1);
    expect(() =>
      disciplineFirstReview({
        receipts: [makeRun(r)],
        assignments: [makeAssignment('a', 'api')],
        mappings: sparseMappings,
        admissions: [a],
        publications: [p],
        asOfMs: 1000,
        deadlineMs: 200,
      }),
    ).toThrow('Invalid review latency by pull-request input');
  });

  it('rejects conflicting mappings and enforces assignment length bounds', () => {
    const r = makeReceipt(12, [makeCaseResult('a')]);
    expect(() =>
      disciplineFirstReview({
        receipts: [makeRun(r)],
        assignments: [makeAssignment('a', 'api')],
        mappings: [
          makeMapping(r.runId, 'a', 'org/repo', 1),
          makeMapping(r.runId, 'a', 'org/repo', 2),
        ],
        admissions: [],
        publications: [],
        asOfMs: 1000,
        deadlineMs: 200,
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');

    expect(
      disciplineFirstReview({
        receipts: [makeRun(r)],
        assignments: [],
        mappings: [],
        admissions: [],
        publications: [],
        asOfMs: 1000,
        deadlineMs: 200,
      }),
    ).toEqual({ version: 1, groups: [] });

    const tooMany = Array.from({ length: 10_001 }, (_, i) => makeAssignment(`c-${i}`, 'api'));
    expect(() =>
      disciplineFirstReview({
        receipts: [makeRun(r)],
        assignments: tooMany,
        mappings: [],
        admissions: [],
        publications: [],
        asOfMs: 1000,
        deadlineMs: 200,
      }),
    ).toThrow('Invalid discipline first-review assignments');
  });

  it('deduplicates replayed receipts, preserves absent measurements and shared PRs, and reconciles with reviewLatencyByPullRequest', () => {
    const r = makeReceipt(13, [
      makeCaseResult('shared-a', 'head-a'),
      makeCaseResult('shared-b', 'head-b'),
      makeCaseResult('unadmitted', 'head-c'),
    ]);
    const [caseA, caseB] = r.results;
    const admA = makeAdmission(r, caseA!, 100);
    const admB = makeAdmission(r, caseB!, 200);
    const pubA = makePublication(admA, 'pub-a', 150);
    const pubB = makePublication(admB, 'pub-b', 600);
    const mappings = [
      makeMapping(r.runId, 'shared-a', 'org/repo', 50),
      makeMapping(r.runId, 'shared-b', 'org/repo', 50),
      makeMapping(r.runId, 'unadmitted', 'org/repo', 50),
    ];
    const replayed = { ...r, replayed: true };

    const canonical = reviewLatencyByPullRequest({
      receipts: [makeRun(r), makeRun(replayed)],
      admissions: [admA, admB],
      publications: [pubA, pubB],
      asOfMs: 1000,
      deadlineMs: 200,
      mappings,
    }).groups[0]!;

    const report = disciplineFirstReview({
      receipts: [makeRun(r), makeRun(replayed)],
      assignments: [
        makeAssignment('shared-a', 'api'),
        makeAssignment('shared-b', 'api'),
        makeAssignment('unadmitted', 'api'),
      ],
      mappings,
      admissions: [admA, admB],
      publications: [pubA, pubB],
      asOfMs: 1000,
      deadlineMs: 200,
    }).groups[0]!;

    expect(report.caseCount).toBe(3);
    expect(report.missingMappingCount).toBe(0);
    expect(report.pullRequestLatency).toEqual(canonical.pullRequestLatency);
    expect(report.unresolvedMappingCount).toBe(canonical.unresolvedMappingCount);
    expect(report.unresolvedMappings).toEqual(canonical.unresolvedMappings);
    expect(report.pullRequestLatency[0]).toMatchObject({
      caseCount: 2,
      observedCases: 2,
      late: 1,
      missingAdmissionCount: 1,
    });
  });
});
