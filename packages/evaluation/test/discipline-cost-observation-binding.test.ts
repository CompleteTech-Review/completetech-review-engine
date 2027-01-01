import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { baselineCostEvidenceReport } from '../src/baseline-cost-evidence.js';
import { disciplineCostByPr, type DisciplineCostByPrInput } from '../src/discipline-cost-by-pr.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const hash = (value: string) => evaluationDocumentDigest(value);
const config = (modelVersion: string): Config => ({
  mode: 'recorded-reference-v1',
  agent: 'agent',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '2',
  model: 'model',
  modelVersion,
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
});
const corpus = { id: 'corpus', revision: '1', digest: hash('corpus') };
const result = (caseId: string): EvaluationCaseResult => ({
  caseId,
  caseDigest: hash(caseId),
  headDigest: hash('head'),
  resultDigest: hash(caseId),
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
  elapsedMs: 1,
  inputTokens: 1,
  outputTokens: 1,
});
function receipt(
  id: number,
  configuration: Config,
  results: EvaluationCaseResult[],
  failed = false,
) {
  const outcome = {
    status: failed ? ('failed' as const) : ('completed' as const),
    metrics: failed ? null : aggregateEvaluationScores(results),
  };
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
    replayed: false,
  } satisfies EvaluationReceipt;
}
const mapping = (runId: string, caseId: string, pr: number) => ({
  evaluationRunId: runId,
  caseId,
  repository: 'org/repo',
  pullRequestNumber: pr,
  preset: 'standard',
});
const observation = (runId: string, caseId: string, reviewRunId: string, actualMicros: number) => ({
  evaluationRunId: runId,
  caseId,
  reviewRunId,
  completedAt: '2026-02-03T04:05:06Z',
  actualMicros,
});

describe('discipline cost observation binding', () => {
  it('matches canonical baseline totals for isolated disciplines and keeps model versions separate', () => {
    const c1 = config('1');
    const c2 = config('2');
    const cases = [result('shared'), result('web-only'), result('missing-cost')];
    const apiRun1 = receipt(1, c1, cases);
    const apiRun2 = receipt(2, c2, cases);
    const incomplete = receipt(4, c1, cases, true);
    const runs = [apiRun1, apiRun2, incomplete].map((r) => ({
      receipt: r,
      configuration: r.configuration,
    }));
    const assignments = [
      { caseId: 'shared', discipline: 'api' },
      { caseId: 'web-only', discipline: 'web' },
      { caseId: 'missing-cost', discipline: 'missing' },
    ];
    const mappings = [
      mapping(apiRun1.runId, 'shared', 11),
      mapping(apiRun1.runId, 'web-only', 12),
      mapping(apiRun1.runId, 'missing-cost', 13),
      mapping(apiRun2.runId, 'shared', 21),
      mapping(apiRun2.runId, 'web-only', 22),
      mapping(apiRun2.runId, 'missing-cost', 23),
    ];
    const observations = [
      observation(apiRun1.runId, 'shared', 'review-a', 10),
      observation(apiRun1.runId, 'web-only', 'review-b', 20),
      observation(apiRun2.runId, 'shared', 'review-c', 30),
      observation(apiRun2.runId, 'web-only', 'review-d', 40),
    ];
    const input: DisciplineCostByPrInput = { corpus, assignments, runs, mappings, observations };
    const report = disciplineCostByPr(input);

    for (const [discipline, selectedRuns, expected] of [
      ['api', [runs[0]!, runs[1]!], 40],
      ['web', [runs[0]!, runs[1]!], 60],
    ] as const) {
      const selectedCases = new Set(
        assignments
          .filter((assignment) => assignment.discipline === discipline)
          .map((a) => a.caseId),
      );
      const selectedIds = new Set(selectedRuns.map(({ receipt: r }) => r.runId));
      const isolatedRuns = selectedRuns.map(({ receipt: r, configuration }) => ({
        receipt: receipt(
          Number(r.runId.slice(-12)),
          configuration,
          r.results.filter((item) => selectedCases.has(item.caseId)),
        ),
        configuration,
      }));
      const baseline = baselineCostEvidenceReport({
        evaluations: isolatedRuns,
        mappings: mappings.filter(
          (row) => selectedIds.has(row.evaluationRunId) && selectedCases.has(row.caseId),
        ),
        observations: observations.filter(
          (row) => selectedIds.has(row.evaluationRunId) && selectedCases.has(row.caseId),
        ),
      });
      const baselineTotal = baseline.groups.reduce(
        (sum, group) => sum + (group.costPerPr?.totalActualMicros ?? 0),
        0,
      );
      const actual = report.groups
        .filter((group) => group.discipline === discipline)
        .reduce((sum, group) => sum + (group.costPerPr?.totalActualMicros ?? 0), 0);
      expect(actual).toBe(expected);
      expect(actual).toBe(baselineTotal);
    }

    expect(
      report.groups
        .filter(({ discipline }) => discipline === 'api')
        .map(({ group }) => group.modelVersion)
        .sort(),
    ).toEqual(['1', '2']);
    expect(
      report.groups
        .filter(({ discipline }) => discipline === 'web')
        .map(({ group }) => group.modelVersion)
        .sort(),
    ).toEqual(['1', '2']);
    expect(report.groups.find(({ discipline }) => discipline === 'missing')).toMatchObject({
      costCoverage: { completedCases: 1, mappedCases: 1, observedCases: 0, complete: false },
      costPerPr: null,
    });
    expect(
      report.groups.find(({ incompleteRuns }) => incompleteRuns.length > 0)?.incompleteRuns,
    ).toEqual([{ runId: incomplete.runId, status: 'failed' }]);
  });

  it('uses one captured observation array for validation and PR attribution', () => {
    const c = config('1');
    const r = receipt(8, c, [result('a'), result('b')]);
    const originalObservations = [
      observation(r.runId, 'a', 'review-a', 15),
      observation(r.runId, 'b', 'review-b', 25),
    ];
    let reads = 0;
    let mappingReads = 0;
    const input = {
      corpus,
      assignments: [
        { caseId: 'a', discipline: 'api' },
        { caseId: 'b', discipline: 'api' },
      ],
      runs: [{ receipt: r, configuration: c }],
      get mappings() {
        mappingReads += 1;
        return mappingReads === 1
          ? [mapping(r.runId, 'a', 31), mapping(r.runId, 'b', 32)]
          : [mapping(r.runId, 'a', 99), mapping(r.runId, 'b', 99)];
      },
      get observations() {
        reads += 1;
        return reads === 1
          ? originalObservations
          : [
              observation(r.runId, 'a', 'changed-a', 900),
              observation(r.runId, 'b', 'changed-b', 900),
            ];
      },
    } as DisciplineCostByPrInput;

    expect(disciplineCostByPr(input).groups[0]?.costPerPr).toMatchObject({
      totalActualMicros: 40,
      pullRequests: 2,
    });
    expect(reads).toBe(1);
    expect(mappingReads).toBe(1);
  });
});
