import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { pairedDetectionDirection } from '../src/paired-detection-direction.js';
import { presetPairedQualityShift } from '../src/preset-paired-quality-shift.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const hash = (value: string) => evaluationDocumentDigest(value);
const baseConfig: Config = {
  mode: 'recorded-reference-v1',
  agent: 'reviewer',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '1',
  model: 'model-a',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};
const result = (
  caseId: string,
  head: string,
  tp: number,
  fp: number,
  fn: number,
): EvaluationCaseResult => ({
  caseId,
  caseDigest: hash(caseId),
  headDigest: hash(head),
  resultDigest: hash(`${caseId}-${head}-${tp}-${fp}-${fn}`),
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
  elapsedMs: 1,
  inputTokens: 0,
  outputTokens: 0,
});
function receipt(
  id: number,
  rows: EvaluationCaseResult[],
  configuration: Config = baseConfig,
): EvaluationReceipt {
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(rows) };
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
    results: rows,
    evidenceDigest: evaluationDocumentDigest({
      outcome,
      results: [...rows].sort((a, b) => a.caseId.localeCompare(b.caseId)),
    }),
    replayed: false,
  };
}
const entry = (r: EvaluationReceipt) => ({ receipt: r, configuration: r.configuration as Config });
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
  preset: (r.configuration as Config).preset,
});
const selector = (configuration: Config) => ({ corpusDigest: hash('corpus'), configuration });

function paired(
  leftRows: EvaluationCaseResult[],
  rightRows: EvaluationCaseResult[],
  identities: Array<[string, number]>,
) {
  const left = receipt(1, leftRows);
  const rightConfig = { ...baseConfig, model: 'model-b' };
  const right = receipt(2, rightRows, rightConfig);
  return presetPairedQualityShift({
    evaluations: [entry(left), entry(right)],
    mappings: identities.flatMap(([repo, number], i) => [
      mapping(left, leftRows[i]!.caseId, repo, number),
      mapping(right, rightRows[i]!.caseId, repo, number),
    ]),
    left: selector(baseConfig),
    right: selector(rightConfig),
  });
}

describe('paired detection direction', () => {
  it('classifies each metric independently with exact ratios and preserves repository identities', () => {
    const report = paired(
      [result('a', 'ha', 1, 1, 1), result('b', 'hb', 1, 1, 1), result('c', 'hc', 1, 1, 2)],
      [result('a', 'ha', 2, 1, 3), result('b', 'hb', 1, 1, 1), result('c', 'hc', 1, 2, 1)],
      [
        ['org/one', 7],
        ['org/two', 7],
        ['org/one', 8],
      ],
    );
    const directions = pairedDetectionDirection(report);
    expect(directions.precision.improved.pullRequests).toEqual([
      { repository: 'org/one', pullRequestNumber: 7 },
    ]);
    expect(directions.precision.tied.pullRequests).toEqual([
      { repository: 'org/two', pullRequestNumber: 7 },
    ]);
    expect(directions.precision.declined.pullRequests).toEqual([
      { repository: 'org/one', pullRequestNumber: 8 },
    ]);
    expect(directions.recall.declined.pullRequests).toEqual([
      { repository: 'org/one', pullRequestNumber: 7 },
    ]);
    expect(directions.recall.tied.pullRequests).toEqual([
      { repository: 'org/two', pullRequestNumber: 7 },
    ]);
    expect(directions.recall.improved.pullRequests).toEqual([
      { repository: 'org/one', pullRequestNumber: 8 },
    ]);
    expect(directions.precision.improved.count).toBe(1);
  });

  it('keeps undefined denominators in their own bucket and preserves excluded and unmapped totals', () => {
    const leftRows = [
      result('clean', 'hc', 0, 0, 0),
      result('head', 'old', 1, 0, 0),
      result('amb1', 'h1', 1, 0, 0),
      result('amb2', 'h2', 1, 0, 0),
    ];
    const rightRows = [
      result('clean', 'hc', 0, 0, 0),
      result('head', 'new', 1, 0, 0),
      result('amb3', 'h3', 1, 0, 0),
    ];
    const left = receipt(3, leftRows);
    const rightConfig = { ...baseConfig, model: 'model-b' };
    const right = receipt(4, rightRows, rightConfig);
    const report = presetPairedQualityShift({
      evaluations: [entry(left), entry(right)],
      mappings: [
        mapping(left, 'clean', 'org/r', 1),
        mapping(right, 'clean', 'org/r', 1),
        mapping(left, 'head', 'org/r', 2),
        mapping(right, 'head', 'org/r', 2),
        mapping(left, 'amb1', 'org/r', 3),
        mapping(left, 'amb2', 'ORG/R', 3),
        mapping(right, 'amb3', 'org/r', 3),
      ],
      left: selector(baseConfig),
      right: selector(rightConfig),
    });
    const directions = pairedDetectionDirection(report);
    expect(directions.precision.undefined.pullRequests).toEqual([
      { repository: 'org/r', pullRequestNumber: 1 },
    ]);
    expect(directions.recall.undefined.pullRequests).toEqual([
      { repository: 'org/r', pullRequestNumber: 1 },
    ]);
    expect(directions.excludedPullRequests).toEqual(report.excludedPullRequests);
    expect(directions.unmapped).toEqual(report.unmapped);
    expect(directions.excludedPullRequests.left).toHaveLength(2);
  });

  it('reverses improve and decline when selectors are swapped', () => {
    const left = receipt(5, [result('a', 'ha', 1, 1, 1)]);
    const rightConfig = { ...baseConfig, model: 'model-b' };
    const right = receipt(6, [result('a', 'ha', 2, 1, 1)], rightConfig);
    const mappings = [mapping(left, 'a', 'org/r', 9), mapping(right, 'a', 'org/r', 9)];
    const forward = presetPairedQualityShift({
      evaluations: [entry(left), entry(right)],
      mappings,
      left: selector(baseConfig),
      right: selector(rightConfig),
    });
    const reverse = presetPairedQualityShift({
      evaluations: [entry(left), entry(right)],
      mappings,
      left: selector(rightConfig),
      right: selector(baseConfig),
    });
    expect(pairedDetectionDirection(forward).precision.improved.count).toBe(1);
    expect(pairedDetectionDirection(reverse).precision.declined.count).toBe(1);
    expect(pairedDetectionDirection(reverse).recall.declined.count).toBe(1);
  });
});
