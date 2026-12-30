import {
  checkNestedRetryAmplification,
  type NestedRetryAmplificationInput,
  type NestedRetryAmplificationResult,
  type NestedRetryLayer,
} from './nested-retry-amplification.js';

/** Offline comparison of nested retry amplification across revisions. */
export const RETRY_NESTED_REGRESSIONS_VERSION = '1.0.0';
const PAIR_LIMIT = 1000;
const IDENTIFIER = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;

export interface NestedRetryOperationChain extends NestedRetryAmplificationInput {
  readonly operationId: string;
}

export interface NestedRetryOperationPair {
  readonly operationId: string;
  readonly base: NestedRetryOperationChain;
  readonly head: NestedRetryOperationChain;
}

export interface RetryNestedRegressionsInput {
  readonly pairs: readonly NestedRetryOperationPair[];
}

export type NestedRetryRegressionClassification =
  | 'newly-excessive'
  | 'persistent-excess'
  | 'recovered'
  | 'transition-to-unknown'
  | 'indeterminate'
  | 'within-budget';

export type NestedRetryIndeterminateReason =
  'operation-mismatch' | 'budget-mismatch' | 'unconfirmed-base';

export type AttemptProductComparison = 'increased' | 'decreased' | 'unchanged' | 'unknown';

export interface NestedRetryOperationComparison {
  readonly operationId: string;
  readonly classification: NestedRetryRegressionClassification;
  readonly reason?: NestedRetryIndeterminateReason;
  readonly totalAttemptBudget: string | null;
  readonly attemptProductComparison: AttemptProductComparison;
  /** Exact signed decimal delta (`head - base`) when both finite products are known; null otherwise. */
  readonly attemptProductDelta: string | null;
  readonly base: NestedRetryAmplificationResult | null;
  readonly head: NestedRetryAmplificationResult | null;
  readonly evidenceLevel: 'static_tool';
  readonly checkerVersion: typeof RETRY_NESTED_REGRESSIONS_VERSION;
}

export interface RetryNestedRegressionsSummary {
  readonly total: number;
  readonly newlyExcessive: number;
  readonly persistentExcess: number;
  readonly recovered: number;
  readonly transitionedToUnknown: number;
  readonly indeterminate: number;
  readonly withinBudget: number;
}

export interface RetryNestedRegressionsResult {
  readonly checkerVersion: typeof RETRY_NESTED_REGRESSIONS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly summary: RetryNestedRegressionsSummary;
  readonly comparisons: readonly NestedRetryOperationComparison[];
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}

function validBudget(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function sanitizeLayer(value: unknown): NestedRetryLayer {
  if (!isRecord(value) || !isRecord(value.policy)) return invalid();
  const policy = value.policy;
  const rawSource = policy.source;
  const sanitizedPolicy: {
    source?: { repository: string; revision: string; path: string; line: number };
    maxAttempts?: number | null;
  } = {};

  if (rawSource !== undefined) {
    if (!isRecord(rawSource)) return invalid();
    sanitizedPolicy.source = {
      repository: rawSource.repository as string,
      revision: rawSource.revision as string,
      path: rawSource.path as string,
      line: rawSource.line as number,
    };
  }
  if (policy.maxAttempts !== undefined) {
    sanitizedPolicy.maxAttempts = policy.maxAttempts as number | null;
  }

  return {
    policy: sanitizedPolicy,
    ...(value.retriesWholeNextOperation !== undefined
      ? { retriesWholeNextOperation: value.retriesWholeNextOperation as boolean }
      : {}),
  };
}

function sanitizeChain(value: unknown): NestedRetryOperationChain {
  if (!isRecord(value) || !validId(value.operationId) || !validBudget(value.totalAttemptBudget)) {
    return invalid();
  }
  if (!Array.isArray(value.layers) || value.layers.length > PAIR_LIMIT) return invalid();
  const layers: NestedRetryLayer[] = [];
  for (let i = 0; i < value.layers.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(value.layers, i)) return invalid();
    layers.push(sanitizeLayer(value.layers[i]));
  }
  return {
    operationId: value.operationId,
    totalAttemptBudget: value.totalAttemptBudget,
    layers,
  };
}

function compareExactProducts(
  baseMaxAttempts: string | null,
  headMaxAttempts: string | null,
): { comparison: AttemptProductComparison; delta: string | null } {
  if (baseMaxAttempts === null || headMaxAttempts === null) {
    return { comparison: 'unknown', delta: null };
  }
  const base = BigInt(baseMaxAttempts);
  const head = BigInt(headMaxAttempts);
  const delta = (head - base).toString();
  if (head > base) return { comparison: 'increased', delta };
  if (head < base) return { comparison: 'decreased', delta };
  return { comparison: 'unchanged', delta };
}

function classify(
  baseStatus: NestedRetryAmplificationResult['status'],
  headStatus: NestedRetryAmplificationResult['status'],
): {
  classification: NestedRetryRegressionClassification;
  reason?: NestedRetryIndeterminateReason;
} {
  if (baseStatus === 'within-budget' && headStatus === 'potential-excess') {
    return { classification: 'newly-excessive' };
  }
  if (baseStatus === 'potential-excess' && headStatus === 'potential-excess') {
    return { classification: 'persistent-excess' };
  }
  if (baseStatus === 'potential-excess' && headStatus === 'within-budget') {
    return { classification: 'recovered' };
  }
  if (baseStatus === 'within-budget' && headStatus === 'within-budget') {
    return { classification: 'within-budget' };
  }
  if (
    (baseStatus === 'within-budget' || baseStatus === 'potential-excess') &&
    headStatus === 'indeterminate'
  ) {
    return { classification: 'transition-to-unknown' };
  }
  if (baseStatus === 'indeterminate' && headStatus !== 'indeterminate') {
    return { classification: 'indeterminate', reason: 'unconfirmed-base' };
  }
  return { classification: 'indeterminate' };
}

/**
 * Compares nested retry amplification across revisions for explicitly paired
 * operations with identical total attempt budgets.
 *
 * Reuses `checkNestedRetryAmplification` for all single-chain assessment,
 * exact BigInt product arithmetic, and layer provenance. Does not execute
 * external tools, inspect source files, or evaluate elapsed-time envelopes.
 */
export function compareRetryNestedRegressions(
  input: RetryNestedRegressionsInput,
): RetryNestedRegressionsResult {
  if (!isRecord(input) || !Array.isArray(input.pairs) || input.pairs.length > PAIR_LIMIT) {
    return invalid();
  }

  const seen = new Set<string>();
  const comparisons: NestedRetryOperationComparison[] = [];

  for (let i = 0; i < input.pairs.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(input.pairs, i)) return invalid();
    const rawPair = input.pairs[i];
    if (!isRecord(rawPair) || !validId(rawPair.operationId)) return invalid();
    if (seen.has(rawPair.operationId)) return invalid();
    seen.add(rawPair.operationId);

    const baseChain = sanitizeChain(rawPair.base);
    const headChain = sanitizeChain(rawPair.head);
    const operationId = rawPair.operationId;

    if (baseChain.operationId !== operationId || headChain.operationId !== operationId) {
      comparisons.push({
        operationId,
        classification: 'indeterminate',
        reason: 'operation-mismatch',
        totalAttemptBudget: null,
        attemptProductComparison: 'unknown',
        attemptProductDelta: null,
        base: null,
        head: null,
        evidenceLevel: 'static_tool',
        checkerVersion: RETRY_NESTED_REGRESSIONS_VERSION,
      });
      continue;
    }

    if (baseChain.totalAttemptBudget !== headChain.totalAttemptBudget) {
      comparisons.push({
        operationId,
        classification: 'indeterminate',
        reason: 'budget-mismatch',
        totalAttemptBudget: null,
        attemptProductComparison: 'unknown',
        attemptProductDelta: null,
        base: null,
        head: null,
        evidenceLevel: 'static_tool',
        checkerVersion: RETRY_NESTED_REGRESSIONS_VERSION,
      });
      continue;
    }

    const base = checkNestedRetryAmplification({
      totalAttemptBudget: baseChain.totalAttemptBudget,
      layers: baseChain.layers,
    });
    const head = checkNestedRetryAmplification({
      totalAttemptBudget: headChain.totalAttemptBudget,
      layers: headChain.layers,
    });

    const { classification, reason } = classify(base.status, head.status);
    const { comparison, delta } = compareExactProducts(
      base.maxPossibleAttempts,
      head.maxPossibleAttempts,
    );

    comparisons.push({
      operationId,
      classification,
      ...(reason !== undefined ? { reason } : {}),
      totalAttemptBudget: base.totalAttemptBudget,
      attemptProductComparison: comparison,
      attemptProductDelta: delta,
      base,
      head,
      evidenceLevel: 'static_tool',
      checkerVersion: RETRY_NESTED_REGRESSIONS_VERSION,
    });
  }

  comparisons.sort((a, b) =>
    a.operationId < b.operationId ? -1 : a.operationId > b.operationId ? 1 : 0,
  );

  const summary = {
    total: comparisons.length,
    newlyExcessive: 0,
    persistentExcess: 0,
    recovered: 0,
    transitionedToUnknown: 0,
    indeterminate: 0,
    withinBudget: 0,
  };
  for (const item of comparisons) {
    switch (item.classification) {
      case 'newly-excessive':
        summary.newlyExcessive += 1;
        break;
      case 'persistent-excess':
        summary.persistentExcess += 1;
        break;
      case 'recovered':
        summary.recovered += 1;
        break;
      case 'transition-to-unknown':
        summary.transitionedToUnknown += 1;
        break;
      case 'indeterminate':
        summary.indeterminate += 1;
        break;
      case 'within-budget':
        summary.withinBudget += 1;
        break;
    }
  }

  return {
    checkerVersion: RETRY_NESTED_REGRESSIONS_VERSION,
    evidenceLevel: 'static_tool',
    summary,
    comparisons,
  };
}
