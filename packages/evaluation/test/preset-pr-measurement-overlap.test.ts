import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { presetPrMeasurementOverlap } from '../src/preset-pr-measurement-overlap.js';

const hash = (value: string) => evaluationDocumentDigest(value);
const configuration = {
  mode: 'recorded-reference-v1' as const,
  agent: 'reviewer',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '3',
  model: 'model',
  modelVersion: '2',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};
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
  elapsedMs: 1,
  inputTokens: 0,
  outputTokens: 0,
});
function receipt(id: number, ids: string[]): EvaluationReceipt {
  const results = ids.map(result);
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(results) };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash('corpus'),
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
    evidenceDigest: evaluationDocumentDigest({ outcome, results }),
    replayed: false,
  };
}
const evaluation = (r: EvaluationReceipt, c: typeof configuration = configuration) => ({
  receipt: r,
  configuration: c,
});
const mapping = (
  r: EvaluationReceipt,
  caseId: string,
  repository: string,
  pullRequestNumber: number,
) => ({
  evaluationRunId: r.runId,
  caseId,
  repository,
  pullRequestNumber,
  preset: configuration.preset,
});
const admission = (r: EvaluationReceipt, caseId: string) => ({
  runId: r.runId,
  caseId,
  corpusDigest: r.corpusDigest,
  configurationDigest: r.configurationDigest,
  headDigest: r.results.find((item) => item.caseId === caseId)!.headDigest,
  admittedAtMs: 100,
  failedAtMs: null,
});
const publication = (a: ReturnType<typeof admission>, publishedAtMs: number) => ({
  runId: a.runId,
  caseId: a.caseId,
  corpusDigest: a.corpusDigest,
  configurationDigest: a.configurationDigest,
  headDigest: a.headDigest,
  receiptId: `publication-${a.caseId}`,
  publishedAtMs,
  verified: true as const,
});

describe('preset PR measurement overlap', () => {
  it('separates equal cost and latency counts by repository and PR, including repeat cases and late verified reviews', () => {
    const a = receipt(1, ['a', 'b', 'c', 'd', 'e']);
    const maps = [
      mapping(a, 'a', 'org/one', 10),
      mapping(a, 'b', 'org/one', 10),
      mapping(a, 'c', 'org/one', 12),
      mapping(a, 'd', 'org/one', 11),
      mapping(a, 'e', 'org/two', 10),
    ];
    const ads = ['d', 'e'].map((id) => admission(a, id));
    const report = presetPrMeasurementOverlap({
      evaluations: [evaluation(a)],
      mappings: maps,
      observations: ['a', 'b', 'c'].map((id) => ({
        evaluationRunId: a.runId,
        caseId: id,
        reviewRunId: `cost-${id}`,
        completedAt: '2026-01-01T00:00:00Z',
        actualMicros: id === 'a' ? 0 : 12,
      })),
      admissions: ads,
      publications: ads.map((item) => publication(item, item.caseId === 'c' ? 250 : 150)),
      asOfMs: 500,
      deadlineMs: 100,
    });
    expect(report.groups[0]?.pullRequests).toEqual({
      both: 0,
      costOnly: 2,
      latencyOnly: 2,
      neither: 0,
    });
    expect(report.groups[0]?.pullRequestMeasurements).toEqual([
      { repository: 'org/one', pullRequestNumber: 10, costMeasured: true, latencyMeasured: false },
      { repository: 'org/one', pullRequestNumber: 11, costMeasured: false, latencyMeasured: true },
      { repository: 'org/one', pullRequestNumber: 12, costMeasured: true, latencyMeasured: false },
      { repository: 'org/two', pullRequestNumber: 10, costMeasured: false, latencyMeasured: true },
    ]);
    expect(report.groups[0]?.incompleteCostCoverage).toBe(true);
  });

  it('is stable under shuffled inputs and keeps incomplete group coverage separate from complete PR spend', () => {
    const a = receipt(2, ['a', 'b']);
    const base = {
      evaluations: [evaluation(a)],
      mappings: [mapping(a, 'a', 'org/repo', 7)],
      observations: [
        {
          evaluationRunId: a.runId,
          caseId: 'a',
          reviewRunId: 'zero',
          completedAt: '2026-01-01T00:00:00Z',
          actualMicros: 0,
        },
      ],
      admissions: [admission(a, 'a')],
      publications: [publication(admission(a, 'a'), 150)],
      asOfMs: 500,
      deadlineMs: 100,
    };
    const first = presetPrMeasurementOverlap(base);
    const shuffled = presetPrMeasurementOverlap({
      ...base,
      mappings: [...base.mappings].reverse(),
    });
    expect(shuffled).toEqual(first);
    expect(first.groups[0]?.pullRequests).toEqual({
      both: 1,
      costOnly: 0,
      latencyOnly: 0,
      neither: 0,
    });
    expect(first.groups[0]?.incompleteMappingCount).toBe(1);
    expect(first.groups[0]?.incompleteCostCoverage).toBe(true);
  });

  it('uses case-insensitive repository identity across runs and heads within each preset', () => {
    const firstRun = receipt(3, ['a', 'c', 'd']);
    const secondRun = receipt(4, ['b']);
    const otherPreset = { ...configuration, preset: 'strict' };
    const otherRun = {
      ...receipt(5, ['e']),
      configuration: otherPreset,
      configurationDigest: evaluationDocumentDigest(otherPreset),
    };
    const evaluations = [
      evaluation(firstRun),
      evaluation(secondRun),
      evaluation(otherRun, otherPreset),
    ];
    const mappings = [
      mapping(firstRun, 'a', 'Org/Repo', 5),
      mapping(secondRun, 'b', 'org/repo', 5),
      mapping(firstRun, 'c', 'ORG/REPO', 6),
      mapping(firstRun, 'd', 'Other/Repo', 5),
      { ...mapping(otherRun, 'e', 'ORG/REPO', 5), preset: 'strict' },
    ];
    const admissions = [
      admission(firstRun, 'a'),
      admission(secondRun, 'b'),
      admission(firstRun, 'c'),
      admission(firstRun, 'd'),
    ];
    const publications = [publication(admissions[0]!, 150), publication(admissions[3]!, 150)];
    const observations = [
      {
        evaluationRunId: firstRun.runId,
        caseId: 'a',
        reviewRunId: 'cost-a',
        completedAt: '2026-01-01T00:00:00Z',
        actualMicros: 10,
      },
      {
        evaluationRunId: secondRun.runId,
        caseId: 'b',
        reviewRunId: 'cost-b',
        completedAt: '2026-01-01T00:00:00Z',
        actualMicros: 20,
      },
      {
        evaluationRunId: firstRun.runId,
        caseId: 'd',
        reviewRunId: 'cost-d',
        completedAt: '2026-01-01T00:00:00Z',
        actualMicros: 0,
      },
    ];
    const input = {
      evaluations,
      mappings,
      observations,
      admissions,
      publications,
      asOfMs: 500,
      deadlineMs: 100,
    };
    const report = presetPrMeasurementOverlap(input);
    const standard = report.groups.find((group) => group.configuration.preset === 'standard')!;
    expect(standard.pullRequestMeasurements).toEqual([
      { repository: 'org/repo', pullRequestNumber: 5, costMeasured: true, latencyMeasured: true },
      { repository: 'org/repo', pullRequestNumber: 6, costMeasured: false, latencyMeasured: false },
      { repository: 'other/repo', pullRequestNumber: 5, costMeasured: true, latencyMeasured: true },
    ]);
    expect(standard.pullRequests).toEqual({ both: 2, costOnly: 0, latencyOnly: 0, neither: 1 });
    expect(Object.values(standard.pullRequests).reduce((sum, count) => sum + count, 0)).toBe(
      standard.pullRequestMeasurements.length,
    );
    const strict = report.groups.find((group) => group.configuration.preset === 'strict')!;
    expect(strict.pullRequestMeasurements).toEqual([
      { repository: 'org/repo', pullRequestNumber: 5, costMeasured: false, latencyMeasured: false },
    ]);
    expect(strict.pullRequests).toEqual({ both: 0, costOnly: 0, latencyOnly: 0, neither: 1 });
    expect(() =>
      presetPrMeasurementOverlap({
        ...input,
        mappings: mappings.map((item, index) =>
          index === 0 ? { ...item, repository: ' Org/Repo ' } : item,
        ),
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');

    const reversed = presetPrMeasurementOverlap({
      ...input,
      evaluations: [...evaluations].reverse(),
      mappings: [...mappings].reverse(),
      observations: [...observations].reverse(),
      admissions: [...admissions].reverse(),
      publications: [...publications].reverse(),
    });
    expect(reversed).toEqual(report);
  });
});
