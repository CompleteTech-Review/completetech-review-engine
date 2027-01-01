import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { presetPairedQualityShiftReport } from '../src/paired-quality-exclusion-impact.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const hash = evaluationDocumentDigest;
const leftConfig: Config = {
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
const rightConfig = { ...leftConfig, model: 'model-b' };
const result = (caseId: string, tp: number, fp: number, fn: number): EvaluationCaseResult => ({
  caseId,
  caseDigest: hash(caseId),
  headDigest: hash(`head-${caseId}`),
  resultDigest: hash(`${caseId}-${tp}-${fp}-${fn}`),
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
  configuration = leftConfig,
): EvaluationReceipt {
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(rows) };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash('corpus'),
    configurationDigest: hash(configuration),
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
    evidenceDigest: hash({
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
  repository = 'org/repo',
  pullRequestNumber = 7,
) => ({
  evaluationRunId: r.runId,
  caseId,
  repository,
  pullRequestNumber,
  preset: (r.configuration as Config).preset,
});
const selector = (configuration: Config) => ({ corpusDigest: hash('corpus'), configuration });

describe('paired quality exclusion impact', () => {
  it('groups excluded counts by reason and reconciles repeated memberships and unmapped evidence', () => {
    const l1 = receipt(1, [result('matched', 1, 2, 3), result('left-only', 0, 4, 1)]);
    const l2 = receipt(2, [result('ambiguous-a', 2, 0, 0)]);
    const l3 = receipt(3, [result('ambiguous-b', 0, 1, 2)]);
    const l4 = receipt(4, [result('other-repo', 3, 0, 1)]);
    const r1 = receipt(5, [result('matched', 2, 1, 0), result('right-only', 0, 2, 4)], rightConfig);
    const r2 = receipt(6, [result('ambiguous-a', 0, 3, 1)], rightConfig);
    const r3 = receipt(7, [result('different-case', 1, 0, 2)], rightConfig);
    const mappings = [
      mapping(l1, 'matched'),
      mapping(l1, 'left-only', 'org/repo', 8),
      mapping(l2, 'ambiguous-a', 'ORG/REPO', 9),
      mapping(l3, 'ambiguous-b', 'org/repo', 9),
      mapping(l4, 'other-repo', 'org/other', 7),
      mapping(r1, 'matched'),
      mapping(r1, 'right-only', 'org/repo', 10),
      mapping(r2, 'ambiguous-a', 'org/repo', 9),
      mapping(r3, 'different-case', 'org/other', 7),
    ];
    // A replay of the same run is deduplicated by the existing report path.
    const report = presetPairedQualityShiftReport({
      evaluations: [l1, l2, l3, l4, { ...l1, replayed: true }, r1, r2, r3].map(entry),
      mappings,
      left: selector(leftConfig),
      right: selector(rightConfig),
    });
    expect(report.left).toMatchObject({
      matched: { completedCases: 1, truePositives: 1, falsePositives: 2, falseNegatives: 3 },
      excludedByReason: {
        no_matching_pull_request: { completedCases: 1, falsePositives: 4, falseNegatives: 1 },
        ambiguous_run_membership: {
          completedCases: 2,
          truePositives: 2,
          falsePositives: 1,
          falseNegatives: 2,
        },
        case_coverage_mismatch: { completedCases: 1, truePositives: 3, falseNegatives: 1 },
      },
      unmapped: { completedCases: 0 },
    });
    expect(report.right.excludedByReason.no_matching_pull_request.completedCases).toBe(1);
    expect(report.right.excludedByReason.ambiguous_run_membership.completedCases).toBe(1);
    expect(report.left.reconciled).toEqual(report.left.fullVersionedGroup);
    expect(report.right.reconciled).toEqual(report.right.fullVersionedGroup);
  });

  it('keeps empty-denominator rates null and swaps side summaries with the selectors', () => {
    const left = receipt(11, [result('a', 0, 0, 0), result('lost', 0, 0, 0)]);
    const right = receipt(12, [result('a', 0, 0, 0)], rightConfig);
    const args = {
      evaluations: [entry(left), entry(right)],
      mappings: [mapping(left, 'a'), mapping(right, 'a')],
      left: selector(leftConfig),
      right: selector(rightConfig),
    };
    const report = presetPairedQualityShiftReport(args);
    expect(report.left.fullVersionedGroup.precision).toBeNull();
    expect(report.left.fullVersionedGroup.recall).toBeNull();
    expect(report.left.unmapped.completedCases).toBe(1);
    expect(report.left.reconciled).toEqual(report.left.fullVersionedGroup);
    const swapped = presetPairedQualityShiftReport({ ...args, left: args.right, right: args.left });
    expect(swapped.left).toEqual(report.right);
    expect(swapped.right).toEqual(report.left);
  });
});
