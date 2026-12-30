import type { RetryPolicyRecord, RetrySource } from './retry-policy-validation.js';

/** Offline check over an explicitly supplied chain of nested retry policies. */
export const NESTED_RETRY_AMPLIFICATION_VERSION = '1.0.0';
const LIMIT = 1000;

export interface NestedRetryLayer {
  readonly policy: RetryPolicyRecord;
  /** True only when the caller confirmed this layer retries the whole next operation. */
  readonly retriesWholeNextOperation?: boolean;
}

export type NestedRetryDiagnosticCode =
  'unknown' | 'mixed-identity' | 'invalid-attempt-limit' | 'unbounded-retry' | 'budget-exceeded';

export type NestedRetryStatus = 'within-budget' | 'potential-excess' | 'indeterminate';

export interface NestedRetryDiagnostic {
  readonly code: NestedRetryDiagnosticCode;
  readonly layerIndex?: number;
  readonly sources: readonly RetrySource[];
  readonly maxPossibleAttempts?: string;
  readonly totalAttemptBudget?: string;
  readonly message: string;
  readonly evidenceLevel: 'static_tool';
  readonly checkerVersion: typeof NESTED_RETRY_AMPLIFICATION_VERSION;
}

export interface NestedRetryAmplificationInput {
  readonly totalAttemptBudget: number;
  readonly layers: readonly NestedRetryLayer[];
}

export interface NestedRetryAmplificationResult {
  readonly checkerVersion: typeof NESTED_RETRY_AMPLIFICATION_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly status: NestedRetryStatus;
  readonly totalAttemptBudget: string;
  /** Exact decimal string for a fully bound finite chain; null otherwise. */
  readonly maxPossibleAttempts: string | null;
  /** Zero-based index of the first layer exceeding the budget, or null. */
  readonly firstExceedingLayerIndex: number | null;
  readonly diagnostics: readonly NestedRetryDiagnostic[];
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function validSource(value: unknown): value is RetrySource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as RetrySource;
  return (
    identifier(source.repository) &&
    identifier(source.revision) &&
    typeof source.path === 'string' &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0
  );
}

function sanitizeSource(source: RetrySource): RetrySource {
  return {
    repository: source.repository,
    revision: source.revision,
    path: source.path,
    line: source.line,
  };
}

function sameIdentity(a: RetrySource, b: RetrySource): boolean {
  return a.repository === b.repository && a.revision === b.revision;
}

function validAttemptLimit(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

/**
 * Checks an explicitly supplied chain of nested retry policies against a
 * caller-declared total attempt budget using overflow-safe BigInt arithmetic.
 *
 * Does not inspect source files, modify backoff calculations, or claim that
 * excess attempts actually executed at runtime.
 */
export function checkNestedRetryAmplification(
  input: NestedRetryAmplificationInput,
): NestedRetryAmplificationResult {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !validAttemptLimit(input.totalAttemptBudget) ||
    !Array.isArray(input.layers) ||
    input.layers.length > LIMIT
  )
    throw new Error('invalid normalized input');

  for (let i = 0; i < input.layers.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(input.layers, i))
      throw new Error('invalid normalized input');
    const layer = input.layers[i];
    if (
      !layer ||
      typeof layer !== 'object' ||
      Array.isArray(layer) ||
      !layer.policy ||
      typeof layer.policy !== 'object' ||
      Array.isArray(layer.policy) ||
      (layer.policy.source !== undefined && !validSource(layer.policy.source)) ||
      (layer.retriesWholeNextOperation !== undefined &&
        typeof layer.retriesWholeNextOperation !== 'boolean')
    )
      throw new Error('invalid normalized input');
  }

  const budget = BigInt(input.totalAttemptBudget);
  const totalAttemptBudget = budget.toString();
  const diagnostics: NestedRetryDiagnostic[] = [];

  const emit = (
    code: NestedRetryDiagnosticCode,
    sources: readonly RetrySource[],
    message: string,
    extra?: {
      readonly layerIndex?: number;
      readonly maxPossibleAttempts?: string;
      readonly totalAttemptBudget?: string;
    },
  ) => {
    diagnostics.push({
      code,
      ...(extra?.layerIndex !== undefined ? { layerIndex: extra.layerIndex } : {}),
      sources: sources.map(sanitizeSource),
      ...(extra?.maxPossibleAttempts !== undefined
        ? { maxPossibleAttempts: extra.maxPossibleAttempts }
        : {}),
      ...(extra?.totalAttemptBudget !== undefined
        ? { totalAttemptBudget: extra.totalAttemptBudget }
        : {}),
      message,
      evidenceLevel: 'static_tool',
      checkerVersion: NESTED_RETRY_AMPLIFICATION_VERSION,
    });
  };

  if (input.layers.length === 0) {
    emit('unknown', [], 'No retry layers were supplied; budget compliance is unknown.');
    return {
      checkerVersion: NESTED_RETRY_AMPLIFICATION_VERSION,
      evidenceLevel: 'static_tool',
      status: 'indeterminate',
      totalAttemptBudget,
      maxPossibleAttempts: null,
      firstExceedingLayerIndex: null,
      diagnostics,
    };
  }

  let referenceSource: RetrySource | undefined;
  let bound = true;
  let hasUnbounded = false;
  let firstUnboundedIndex: number | null = null;

  for (let i = 0; i < input.layers.length; i++) {
    const layer = input.layers[i]!;
    const source = layer.policy.source;
    const sources = source ? [source] : [];

    if (!source) {
      bound = false;
      emit('unknown', [], 'Layer source is missing; chain identity cannot be verified.', {
        layerIndex: i,
      });
    } else if (!referenceSource) {
      referenceSource = source;
    } else if (!sameIdentity(referenceSource, source)) {
      bound = false;
      emit(
        'mixed-identity',
        [referenceSource, source],
        'Layer repository or revision does not match the chain reference identity.',
        { layerIndex: i },
      );
    }

    if (i < input.layers.length - 1 && layer.retriesWholeNextOperation !== true) {
      bound = false;
      emit(
        'unknown',
        sources,
        'Nesting is unresolved: caller has not confirmed this layer retries the whole next operation.',
        { layerIndex: i },
      );
    }

    const maxAttempts = layer.policy.maxAttempts;
    if (maxAttempts === undefined) {
      bound = false;
      emit('unknown', sources, 'Layer attempt limit is missing.', { layerIndex: i });
    } else if (maxAttempts === null) {
      hasUnbounded = true;
      if (firstUnboundedIndex === null) firstUnboundedIndex = i;
      emit(
        'unbounded-retry',
        sources,
        'Layer has an unbounded retry limit; total attempts may exceed the declared budget.',
        { layerIndex: i, totalAttemptBudget },
      );
    } else if (!validAttemptLimit(maxAttempts)) {
      bound = false;
      emit(
        'invalid-attempt-limit',
        sources,
        'Layer attempt limit must be a positive safe integer.',
        {
          layerIndex: i,
        },
      );
    }
  }

  if (!bound) {
    return {
      checkerVersion: NESTED_RETRY_AMPLIFICATION_VERSION,
      evidenceLevel: 'static_tool',
      status: 'indeterminate',
      totalAttemptBudget,
      maxPossibleAttempts: null,
      firstExceedingLayerIndex: null,
      diagnostics,
    };
  }

  if (hasUnbounded) {
    let finiteProduct = 1n;
    let finiteFirstExceedingLayerIndex: number | null = null;
    let finiteExceedingProduct: bigint | null = null;

    for (let i = 0; i < firstUnboundedIndex!; i++) {
      finiteProduct *= BigInt(input.layers[i]!.policy.maxAttempts!);
      if (finiteFirstExceedingLayerIndex === null && finiteProduct > budget) {
        finiteFirstExceedingLayerIndex = i;
        finiteExceedingProduct = finiteProduct;
      }
    }

    if (finiteFirstExceedingLayerIndex !== null && finiteExceedingProduct !== null) {
      emit(
        'budget-exceeded',
        input.layers
          .slice(0, finiteFirstExceedingLayerIndex + 1)
          .map((layer) => layer.policy.source!),
        'Cumulative retry limit may exceed the declared total attempt budget at this layer.',
        {
          layerIndex: finiteFirstExceedingLayerIndex,
          maxPossibleAttempts: finiteExceedingProduct.toString(),
          totalAttemptBudget,
        },
      );
    }

    return {
      checkerVersion: NESTED_RETRY_AMPLIFICATION_VERSION,
      evidenceLevel: 'static_tool',
      status: 'potential-excess',
      totalAttemptBudget,
      maxPossibleAttempts: null,
      firstExceedingLayerIndex: finiteFirstExceedingLayerIndex ?? firstUnboundedIndex,
      diagnostics,
    };
  }

  let product = 1n;
  let firstExceedingLayerIndex: number | null = null;
  let exceedingProduct: bigint | null = null;

  for (let i = 0; i < input.layers.length; i++) {
    const layer = input.layers[i]!;
    product *= BigInt(layer.policy.maxAttempts!);
    if (firstExceedingLayerIndex === null && product > budget) {
      firstExceedingLayerIndex = i;
      exceedingProduct = product;
    }
  }

  const maxPossibleAttempts = product.toString();

  if (firstExceedingLayerIndex !== null && exceedingProduct !== null) {
    const sources = input.layers
      .slice(0, firstExceedingLayerIndex + 1)
      .map((layer) => layer.policy.source!);
    emit(
      'budget-exceeded',
      sources,
      'Cumulative retry limit may exceed the declared total attempt budget at this layer.',
      {
        layerIndex: firstExceedingLayerIndex,
        maxPossibleAttempts: exceedingProduct.toString(),
        totalAttemptBudget,
      },
    );
    return {
      checkerVersion: NESTED_RETRY_AMPLIFICATION_VERSION,
      evidenceLevel: 'static_tool',
      status: 'potential-excess',
      totalAttemptBudget,
      maxPossibleAttempts,
      firstExceedingLayerIndex,
      diagnostics,
    };
  }

  return {
    checkerVersion: NESTED_RETRY_AMPLIFICATION_VERSION,
    evidenceLevel: 'static_tool',
    status: 'within-budget',
    totalAttemptBudget,
    maxPossibleAttempts,
    firstExceedingLayerIndex: null,
    diagnostics,
  };
}
