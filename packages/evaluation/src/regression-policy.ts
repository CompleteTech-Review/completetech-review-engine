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
    const a = current.outcome.metrics?.precision;
    const b = baseline.outcome.metrics?.precision;
    if (
      typeof a !== 'number' ||
      !Number.isFinite(a) ||
      a < 0 ||
      a > 1 ||
      typeof b !== 'number' ||
      !Number.isFinite(b) ||
      b < 0 ||
      b > 1
    )
      return result('not_comparable');
    return result(a < b - applied.maxPrecisionDecline ? 'regressed' : 'passed');
  } catch {
    return result('not_comparable');
  }
}
