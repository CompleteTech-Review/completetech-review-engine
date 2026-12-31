import type { EvaluationCaseResult } from '@ctr/db';
import {
  receiptRegressionReport,
  type ReceiptRegressionPair,
  type ReceiptRegressionReport,
} from './receipt-regression-report.js';
import type { RegressionPolicy } from './regression-policy.js';

export interface RegressionCaseCounts {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly falseNegatives: number;
}

export interface RegressionCaseContribution {
  readonly caseId: string;
  readonly baseline: RegressionCaseCounts;
  readonly candidate: RegressionCaseCounts;
  readonly change: RegressionCaseCounts;
}

export interface RegressionCaseTotals {
  readonly baseline: RegressionCaseCounts;
  readonly candidate: RegressionCaseCounts;
  readonly change: RegressionCaseCounts;
}

export interface RegressionCaseComparison {
  readonly identity: string;
  readonly status: ReceiptRegressionReport['comparisons'][number]['status'];
  /** Null when the authoritative receipt comparison has insufficient comparable evidence. */
  readonly caseContributions: {
    readonly totals: RegressionCaseTotals;
    readonly cases: RegressionCaseContribution[];
  } | null;
}

export interface ReceiptRegressionCaseContributions {
  /** The existing report is authoritative for policy and overall verdicts. */
  readonly report: ReceiptRegressionReport;
  readonly comparisons: RegressionCaseComparison[];
}

type CountKey = keyof RegressionCaseCounts;
const countKeys: readonly CountKey[] = ['truePositives', 'falsePositives', 'falseNegatives'];
const zeroCounts = (): RegressionCaseCounts => ({
  truePositives: 0,
  falsePositives: 0,
  falseNegatives: 0,
});

function counts(result: EvaluationCaseResult): RegressionCaseCounts {
  return {
    truePositives: result.truePositives,
    falsePositives: result.falsePositives,
    falseNegatives: result.falseNegatives,
  };
}

function sum(results: readonly EvaluationCaseResult[]): RegressionCaseCounts {
  return results.reduce(
    (total, result) => ({
      truePositives: total.truePositives + result.truePositives,
      falsePositives: total.falsePositives + result.falsePositives,
      falseNegatives: total.falseNegatives + result.falseNegatives,
    }),
    zeroCounts(),
  );
}

function delta(
  baseline: RegressionCaseCounts,
  candidate: RegressionCaseCounts,
): RegressionCaseCounts {
  return {
    truePositives: candidate.truePositives - baseline.truePositives,
    falsePositives: candidate.falsePositives - baseline.falsePositives,
    falseNegatives: candidate.falseNegatives - baseline.falseNegatives,
  };
}

/** Explain trusted receipt precision comparisons with deterministic per-case count changes. */
export function receiptRegressionCaseContributions(
  roster: readonly ReceiptRegressionPair[],
  policy: RegressionPolicy,
): ReceiptRegressionCaseContributions {
  const report = receiptRegressionReport(roster, policy);
  const byIdentity = new Map(roster.map((pair) => [pair.identity, pair]));
  const comparisons = report.comparisons.map((comparison): RegressionCaseComparison => {
    const pair = byIdentity.get(comparison.identity);
    const baseline = pair?.baseline?.receipt;
    const candidate = pair?.candidate?.receipt;
    if (comparison.status === 'not_comparable' || !baseline || !candidate)
      return { identity: comparison.identity, status: comparison.status, caseContributions: null };

    const baselineById = new Map(baseline.results.map((result) => [result.caseId, result]));
    const candidateById = new Map(candidate.results.map((result) => [result.caseId, result]));
    const cases = [...baselineById.keys()]
      .sort()
      .map((caseId): RegressionCaseContribution => {
        const before = counts(baselineById.get(caseId)!);
        const after = counts(candidateById.get(caseId)!);
        return { caseId, baseline: before, candidate: after, change: delta(before, after) };
      })
      .filter((item) => countKeys.some((key) => item.change[key] !== 0));
    const baselineTotals = sum(baseline.results);
    const candidateTotals = sum(candidate.results);
    return {
      identity: comparison.identity,
      status: comparison.status,
      caseContributions: {
        totals: {
          baseline: baselineTotals,
          candidate: candidateTotals,
          change: delta(baselineTotals, candidateTotals),
        },
        cases,
      },
    };
  });
  return { report, comparisons };
}
