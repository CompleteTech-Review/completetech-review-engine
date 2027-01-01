import {
  evaluationDocumentDigest,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { groupedReceiptReport, type GroupedReceiptInput } from './grouped-receipt-report.js';
import {
  comparePrecision,
  type PrecisionComparison,
  type RegressionPolicy,
} from './regression-policy.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

export interface ReceiptRegressionSide {
  /** Receipt from the trusted store, scoped to the caller's single tenant. */
  readonly receipt: EvaluationReceipt;
  /** Independently trusted recorded-reference configuration. */
  readonly configuration: RecordedConfiguration;
}

export interface ReceiptRegressionPair {
  /** Stable identity supplied by the caller, such as a case or cohort key. */
  readonly identity: string;
  readonly baseline?: ReceiptRegressionSide;
  readonly candidate?: ReceiptRegressionSide;
}

export interface ReceiptRegressionComparison {
  readonly identity: string;
  readonly status: PrecisionComparison['status'];
  readonly baselineRunId: string | null;
  readonly candidateRunId: string | null;
  readonly policy: RegressionPolicy;
}

export interface ReceiptRegressionReport {
  readonly version: 1;
  readonly policy: RegressionPolicy;
  readonly status: 'passed' | 'regressed' | 'not_comparable';
  readonly comparisons: ReceiptRegressionComparison[];
}

function validatePolicy(policy: RegressionPolicy): RegressionPolicy {
  evaluationDocumentDigest(policy);
  const copy = JSON.parse(JSON.stringify(policy)) as RegressionPolicy;
  if (
    Object.keys(copy).sort().join(',') !== 'maxPrecisionDecline,version' ||
    copy.version !== 1 ||
    typeof copy.maxPrecisionDecline !== 'number' ||
    !Number.isFinite(copy.maxPrecisionDecline) ||
    copy.maxPrecisionDecline < 0 ||
    copy.maxPrecisionDecline > 1
  )
    throw new Error('Invalid regression policy');
  return Object.freeze(copy);
}

const SHA256 = /^[0-9a-f]{64}$/;

type CaseResult = EvaluationReceipt['results'][number];

function isDigest(value: unknown): value is string {
  return typeof value === 'string' && SHA256.test(value);
}

/**
 * Checks whether baseline and candidate receipts refer to distinct runs over
 * the exact same case IDs, digests, expected finding counts, and clean flags.
 * Indexes candidate results by case ID once so matching runs in O(n) time.
 */
export function hasCaseParity(
  baseline: Pick<EvaluationReceipt, 'runId' | 'results'>,
  candidate: Pick<EvaluationReceipt, 'runId' | 'results'>,
): boolean {
  if (baseline.runId === candidate.runId || baseline.results.length !== candidate.results.length) {
    return false;
  }
  const candidateByCaseId = new Map<string, CaseResult>();
  for (const candidateCase of candidate.results) {
    if (candidateByCaseId.has(candidateCase.caseId)) {
      return false;
    }
    candidateByCaseId.set(candidateCase.caseId, candidateCase);
  }
  for (const baselineCase of baseline.results) {
    const candidateCase = candidateByCaseId.get(baselineCase.caseId);
    if (
      candidateCase === undefined ||
      !isDigest(baselineCase.caseDigest) ||
      !isDigest(baselineCase.headDigest) ||
      candidateCase.caseDigest !== baselineCase.caseDigest ||
      candidateCase.headDigest !== baselineCase.headDigest ||
      candidateCase.expectedFindings !== baselineCase.expectedFindings ||
      candidateCase.clean !== baselineCase.clean
    ) {
      return false;
    }
    candidateByCaseId.delete(baselineCase.caseId);
  }
  return candidateByCaseId.size === 0;
}

/** Offline per-identity comparison of trusted recorded receipts; no inference is run. */
export function receiptRegressionReport(
  roster: readonly ReceiptRegressionPair[],
  policy: RegressionPolicy,
): ReceiptRegressionReport {
  if (!Array.isArray(roster) || roster.length > 10000) throw new Error('Invalid regression roster');
  const applied = validatePolicy(policy);
  const seen = new Set<string>();
  const allInputs: GroupedReceiptInput[] = [];
  for (const item of roster) {
    evaluationDocumentDigest(item);
    if (
      typeof item.identity !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9_./:-]{0,127}$/.test(item.identity) ||
      seen.has(item.identity) ||
      (item.baseline === undefined && item.candidate === undefined) ||
      Object.keys(item).some((key) => !['identity', 'baseline', 'candidate'].includes(key))
    )
      throw new Error('Invalid regression roster identity');
    seen.add(item.identity);
    for (const side of [item.baseline, item.candidate]) {
      if (side !== undefined) allInputs.push(side);
    }
  }

  // This validates each supplied receipt's trusted configuration binding, evidence,
  // completed metric counts, and duplicate run identity before any pair is compared.
  groupedReceiptReport(allInputs);
  const comparisons = [...roster]
    .sort((a, b) => (a.identity < b.identity ? -1 : a.identity > b.identity ? 1 : 0))
    .map((item): ReceiptRegressionComparison => {
      const baseline: EvaluationReceipt | undefined = item.baseline?.receipt;
      const candidate: EvaluationReceipt | undefined = item.candidate?.receipt;
      const caseParity =
        baseline !== undefined && candidate !== undefined && hasCaseParity(baseline, candidate);
      const comparison =
        baseline && candidate && caseParity
          ? comparePrecision(candidate, baseline, applied)
          : { status: 'not_comparable' as const, policy: applied };
      return {
        identity: item.identity,
        status: comparison.status,
        baselineRunId: baseline?.runId ?? null,
        candidateRunId: candidate?.runId ?? null,
        policy: comparison.policy,
      };
    });
  const status =
    comparisons.length === 0
      ? 'not_comparable'
      : comparisons.some((entry) => entry.status === 'regressed')
        ? 'regressed'
        : comparisons.some((entry) => entry.status === 'not_comparable')
          ? 'not_comparable'
          : 'passed';
  return { version: 1, policy: applied, status, comparisons };
}
