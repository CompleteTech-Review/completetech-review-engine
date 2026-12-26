import { evaluationDocumentDigest, type EvaluationReceipt } from '@ctr/db';

/** Version 1 measures an absolute decline in the precision ratio, from 0 to 1. */
export interface RegressionPolicy {
  readonly version: 1;
  readonly maxPrecisionDecline: number;
}

export interface PrecisionComparison {
  readonly status: 'passed' | 'regressed' | 'not_comparable';
  readonly policy: RegressionPolicy;
}

// Interpret the policy's shortest decimal representation exactly, including exponents.
function decimalRatio(value: number): [bigint, bigint] {
  const [mantissa, exponent = '0'] = value.toString().split('e');
  const [whole, fraction = ''] = mantissa!.split('.');
  const digits = BigInt(whole! + fraction);
  const scale = fraction.length - Number(exponent);
  return scale >= 0 ? [digits, 10n ** BigInt(scale)] : [digits * 10n ** BigInt(-scale), 1n];
}

function precisionCounts(
  metrics: EvaluationReceipt['outcome']['metrics'],
): [bigint, bigint] | null {
  if (!metrics) return null;
  const { truePositives: tp, falsePositives: fp, precision } = metrics;
  if (!Number.isSafeInteger(tp) || !Number.isSafeInteger(fp) || tp < 0 || fp < 0) return null;
  const total = BigInt(tp) + BigInt(fp);
  if (total === 0n || precision !== tp / (tp + fp)) return null;
  return [BigInt(tp), total];
}

/** Compare trusted, tenant-scoped receipts offline. This does not authenticate their origin. */
export function comparePrecision(
  current: EvaluationReceipt,
  baseline: EvaluationReceipt,
  policy: RegressionPolicy = { version: 1, maxPrecisionDecline: 0 },
): PrecisionComparison {
  // Canonical encoding rejects accessors, non-JSON values and mutable aliases.
  evaluationDocumentDigest(policy);
  const snapshot = JSON.parse(JSON.stringify(policy)) as RegressionPolicy;
  if (
    Object.keys(snapshot).sort().join(',') !== 'maxPrecisionDecline,version' ||
    snapshot.version !== 1 ||
    typeof snapshot.maxPrecisionDecline !== 'number' ||
    !Number.isFinite(snapshot.maxPrecisionDecline) ||
    snapshot.maxPrecisionDecline < 0 ||
    snapshot.maxPrecisionDecline > 1
  )
    throw new Error('Invalid regression policy');
  const applied = Object.freeze(snapshot);
  const result = (status: PrecisionComparison['status']): PrecisionComparison => ({
    status,
    policy: applied,
  });
  try {
    if (
      current.corpusDigest !== baseline.corpusDigest ||
      current.configurationDigest !== baseline.configurationDigest ||
      current.configurationDigest !== evaluationDocumentDigest(current.configuration) ||
      baseline.configurationDigest !== evaluationDocumentDigest(baseline.configuration) ||
      current.runtimeProvenance.runnerVersion !== baseline.runtimeProvenance.runnerVersion ||
      current.outcome.status !== 'completed' ||
      baseline.outcome.status !== 'completed'
    )
      return result('not_comparable');
    const a = precisionCounts(current.outcome.metrics);
    const b = precisionCounts(baseline.outcome.metrics);
    if (!a || !b) return result('not_comparable');
    const [numerator, denominator] = decimalRatio(applied.maxPrecisionDecline);
    const decline = b[0] * a[1] - a[0] * b[1];
    return result(decline * denominator > numerator * a[1] * b[1] ? 'regressed' : 'passed');
  } catch {
    return result('not_comparable');
  }
}
