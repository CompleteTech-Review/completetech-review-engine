import { describe, expect, it } from 'vitest';
import { presetPairedQualityShift } from '../src/preset-paired-quality-shift.js';
import { presetPrFindingRatesReport } from '../src/preset-pr-finding-rates.js';
import {
  evaluationDocumentDigest,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const hash = (value: string) => evaluationDocumentDigest(value);
const config = (model: string): Config => ({
  mode: 'recorded-reference-v1',
  agent: 'reviewer',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '1',
  model,
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
});
const makeReceipt = (id: number, model: string, head = 'head'): EvaluationReceipt => {
  const c = config(model);
  const rows = [
    {
      caseId: 'case-a',
      caseDigest: hash('case-a'),
      headDigest: hash(head),
      resultDigest: hash(`${model}-${head}`),
      status: 'completed' as const,
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 1,
      blockingTruePositives: 1,
      blockingFalsePositives: 0,
      expectedFindings: 2,
      actualFindings: 1,
      clean: false,
      falseBlock: false,
      inlineComments: 1,
      elapsedMs: 1,
      inputTokens: 0,
      outputTokens: 0,
    },
  ];
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(rows) };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash('corpus'),
    configurationDigest: evaluationDocumentDigest(c),
    configuration: c,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: hash('runner'),
    },
    baselineRunId: null,
    epoch: '1',
    outcome,
    results: rows,
    evidenceDigest: evaluationDocumentDigest({ outcome, results: rows }),
    replayed: false,
  };
};
const evaluation = (receipt: EvaluationReceipt) => ({
  receipt,
  configuration: receipt.configuration as Config,
});
const mapping = (receipt: EvaluationReceipt) => ({
  evaluationRunId: receipt.runId,
  caseId: 'case-a',
  repository: 'org/repo',
  pullRequestNumber: 7,
  preset: 'standard',
});
const selector = (model: string) => ({
  corpusDigest: hash('corpus'),
  configuration: config(model),
});
const paired = (
  evaluations: ReturnType<typeof evaluation>[],
  mappings: ReturnType<typeof mapping>[],
) =>
  presetPairedQualityShift({
    evaluations,
    mappings,
    left: selector('model-a'),
    right: selector('model-b'),
  });

describe('paired quality input consistency', () => {
  it('uses one captured mapping collection across rate grouping and paired case selection', () => {
    const left = makeReceipt(1, 'model-a');
    const right = makeReceipt(2, 'model-b');
    const maps = [mapping(left), mapping(right)];
    let iterations = 0;
    const rows = [evaluation(left), evaluation(right)];
    let evaluationIterations = 0;
    Object.defineProperty(maps, Symbol.iterator, {
      value() {
        iterations++;
        return (iterations === 1 ? [mapping(left), mapping(right)] : []).values();
      },
    });
    Object.defineProperty(rows, Symbol.iterator, {
      value() {
        evaluationIterations++;
        const changedHead = makeReceipt(11, 'model-a', 'replaced-head');
        return [evaluation(changedHead), evaluation(right)].values();
      },
    });
    const report = paired(rows, maps);
    expect(report.pairedPullRequests).toHaveLength(1);
    expect(iterations).toBe(0);
    expect(evaluationIterations).toBe(0);
  });

  it('retains captured heads and selectors after caller edits, and rejects conflicting mappings', () => {
    const left = makeReceipt(3, 'model-a', 'same');
    const right = makeReceipt(4, 'model-b', 'same');
    const evaluations = [evaluation(left), evaluation(right)];
    const mappings = [mapping(left), mapping(right)];
    const leftSelector = selector('model-a');
    const rightSelector = selector('model-b');
    const report = presetPairedQualityShift({
      evaluations,
      mappings,
      left: leftSelector,
      right: rightSelector,
    });
    (left.results[0] as { headDigest: string }).headDigest = hash('changed');
    mappings[0]!.repository = 'elsewhere/repo';
    (leftSelector.configuration as { model: string }).model = 'changed';
    expect(report.pairedPullRequests).toHaveLength(1);
    expect(report.left.configuration.model).toBe('model-a');
    const duplicateLeft = makeReceipt(9, 'model-a');
    const duplicateRight = makeReceipt(10, 'model-b');
    expect(() =>
      paired(
        [evaluation(duplicateLeft), evaluation(duplicateRight)],
        [mapping(duplicateRight), mapping(duplicateRight), mapping(duplicateLeft)],
      ),
    ).toThrow('Invalid evaluation case pull-request mapping');
  });

  it('keeps shuffled inputs and the existing finding-rate projection equivalent', () => {
    const left = makeReceipt(5, 'model-a');
    const right = makeReceipt(6, 'model-b');
    const evaluations = [evaluation(left), evaluation(right)];
    const mappings = [mapping(left), mapping(right)];
    expect(paired([...evaluations].reverse(), [...mappings].reverse())).toEqual(
      paired(evaluations, mappings),
    );
    expect(presetPrFindingRatesReport({ evaluations, mappings }).groups).toHaveLength(2);
  });

  it('excludes a case when captured left and right heads differ', () => {
    const left = makeReceipt(7, 'model-a', 'head-left');
    const right = makeReceipt(8, 'model-b', 'head-right');
    const report = paired([evaluation(left), evaluation(right)], [mapping(left), mapping(right)]);
    expect(report.pairedPullRequests).toEqual([]);
    expect(report.excludedPullRequests.left[0]?.reason).toBe('case_coverage_mismatch');
    expect(report.excludedPullRequests.right[0]?.reason).toBe('case_coverage_mismatch');
  });
});
