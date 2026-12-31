import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { presetLatencyCostPairs } from '../src/preset-latency-cost-pairs.js';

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
const evaluation = (r: EvaluationReceipt) => ({ receipt: r, configuration });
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
const publication = (
  a: ReturnType<typeof admission>,
  publishedAtMs: number,
  receiptId = `publication-${a.caseId}`,
) => ({
  runId: a.runId,
  caseId: a.caseId,
  corpusDigest: a.corpusDigest,
  configurationDigest: a.configurationDigest,
  headDigest: a.headDigest,
  receiptId,
  publishedAtMs,
  verified: true as const,
});
const observation = (r: EvaluationReceipt, caseId: string, actualMicros: number) => ({
  evaluationRunId: r.runId,
  caseId,
  reviewRunId: `cost-${r.runId}-${caseId}`,
  completedAt: '2026-01-01T00:00:00Z',
  actualMicros,
});

describe('preset latency cost pairs', () => {
  it('sums each observed mapped case once and pairs it with earliest verified latency by repository and PR', () => {
    const a = receipt(1, ['a', 'b']);
    const b = receipt(2, ['c', 'd']);
    const ads = [admission(a, 'a'), admission(a, 'b'), admission(b, 'c'), admission(b, 'd')];
    const input = {
      evaluations: [evaluation(a), evaluation(b)],
      mappings: [
        mapping(a, 'a', 'org/one', 9),
        mapping(a, 'b', 'org/one', 9),
        mapping(b, 'c', 'org/one', 9),
        mapping(b, 'd', 'org/two', 9),
      ],
      observations: [
        observation(a, 'a', 0),
        observation(a, 'b', 7),
        observation(b, 'c', 13),
        observation(b, 'd', 15),
      ],
      admissions: ads,
      publications: [
        publication(ads[0]!, 180, 'z'),
        publication(ads[0]!, 180, 'a'),
        publication(ads[1]!, 250),
        publication(ads[2]!, 230),
        publication(ads[3]!, 150),
      ],
      asOfMs: 500,
      deadlineMs: 100,
    };
    const report = presetLatencyCostPairs(input);
    expect(report.groups[0]?.pairs).toEqual([
      {
        repository: 'org/one',
        pullRequestNumber: 9,
        actualMicros: 20,
        durationMs: 80,
        late: false,
      },
      {
        repository: 'org/two',
        pullRequestNumber: 9,
        actualMicros: 15,
        durationMs: 50,
        late: false,
      },
    ]);
    expect(report.groups[0]?.pullRequests).toEqual({
      both: 2,
      costOnly: 0,
      latencyOnly: 0,
      neither: 0,
    });
    expect(
      presetLatencyCostPairs({
        ...input,
        mappings: [...input.mappings].reverse(),
        observations: [...input.observations].reverse(),
        publications: [...input.publications].reverse(),
      }),
    ).toEqual(report);
  });

  it('omits partially costed PRs and PRs without verified latency while retaining overlap counts', () => {
    const a = receipt(3, ['a', 'b', 'c']);
    const ads = [admission(a, 'a')];
    const report = presetLatencyCostPairs({
      evaluations: [evaluation(a)],
      mappings: [
        mapping(a, 'a', 'org/repo', 1),
        mapping(a, 'b', 'org/repo', 1),
        mapping(a, 'c', 'org/repo', 2),
      ],
      observations: [observation(a, 'a', 0), observation(a, 'c', 5)],
      admissions: ads,
      publications: [publication(ads[0]!, 150)],
      asOfMs: 500,
      deadlineMs: 100,
    });
    expect(report.groups[0]?.pairs).toEqual([]);
    expect(report.groups[0]?.pullRequests).toEqual({
      both: 0,
      costOnly: 1,
      latencyOnly: 1,
      neither: 0,
    });
  });

  it('rejects unsafe summed integer cost', () => {
    const a = receipt(4, ['a', 'b']);
    const ads = [admission(a, 'a'), admission(a, 'b')];
    expect(() =>
      presetLatencyCostPairs({
        evaluations: [evaluation(a)],
        mappings: [mapping(a, 'a', 'org/repo', 1), mapping(a, 'b', 'org/repo', 1)],
        observations: [observation(a, 'a', Number.MAX_SAFE_INTEGER), observation(a, 'b', 1)],
        admissions: ads,
        publications: [publication(ads[0]!, 150), publication(ads[1]!, 150)],
        asOfMs: 500,
        deadlineMs: 100,
      }),
    ).toThrow('safe integer range');
  });
});
