import {
  estimateTokenCosts,
  type TOKEN_COST_ESTIMATOR_VERSION,
  type TokenCostProvenance,
  type TokenProjection,
  type TokenRate,
} from './token-cost-estimate.js';

/** Offline exact per-currency totals over estimateTokenCosts results. */
export const TOKEN_ESTIMATE_TOTALS_VERSION = '1.0.0';
export const TOKEN_ESTIMATE_TOTALS_MAX_ITEMS = 1000;
export const TOKEN_ESTIMATE_TOTALS_MAX_DIGITS = 512;

export interface ExactFraction {
  readonly numerator: string;
  readonly denominator: string;
}

export interface CurrencyTokenEstimateTotal {
  readonly currency: string;
  readonly estimateCount: number;
  readonly added: ExactFraction;
  readonly reduced: ExactFraction;
}

export interface TokenEstimateDiagnostic {
  readonly code: 'missing-price';
  readonly model: string;
  readonly revision: string;
}

export interface TokenEstimateTotalsReport {
  readonly kind: 'token-estimate-totals';
  readonly totalsVersion: typeof TOKEN_ESTIMATE_TOTALS_VERSION;
  readonly estimatorVersion: typeof TOKEN_COST_ESTIMATOR_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly coverage: 'complete' | 'partial';
  readonly partial: boolean;
  readonly estimateCount: number;
  readonly missingPriceCount: number;
  readonly totals: readonly CurrencyTokenEstimateTotal[];
  readonly diagnostics: readonly TokenEstimateDiagnostic[];
}

export interface TokenEstimateTotalsResult {
  readonly provenance: TokenCostProvenance;
  readonly report: TokenEstimateTotalsReport;
}

interface Fraction {
  readonly numerator: bigint;
  readonly denominator: bigint;
}

interface CurrencyAccumulator {
  estimateCount: number;
  added: Fraction;
  reduced: Fraction;
}

const ZERO: Fraction = { numerator: 0n, denominator: 1n };
const MAX_VALUE = 10n ** BigInt(TOKEN_ESTIMATE_TOTALS_MAX_DIGITS) - 1n;

const arithmeticLimitExceeded = (): never => {
  throw new Error('arithmetic limit exceeded');
};

function assertBounded(value: bigint): void {
  if (value < 0n || value > MAX_VALUE) {
    arithmeticLimitExceeded();
  }
}

function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const remainder = x % y;
    x = y;
    y = remainder;
  }
  return x;
}

function reduceFraction(numerator: bigint, denominator: bigint): Fraction {
  assertBounded(numerator);
  assertBounded(denominator);
  if (denominator === 0n) {
    throw new Error('invalid normalized input');
  }
  if (numerator === 0n) {
    return ZERO;
  }
  const factor = gcd(numerator, denominator);
  return { numerator: numerator / factor, denominator: denominator / factor };
}

function addFractions(left: Fraction, right: Fraction): Fraction {
  if (right.numerator === 0n) {
    return left;
  }
  const normalizedRight = reduceFraction(right.numerator, right.denominator);
  if (left.numerator === 0n) {
    return normalizedRight;
  }

  const common = gcd(left.denominator, normalizedRight.denominator);
  const leftScale = normalizedRight.denominator / common;
  const rightScale = left.denominator / common;

  if (left.denominator > MAX_VALUE / leftScale) {
    arithmeticLimitExceeded();
  }
  const denominator = left.denominator * leftScale;

  if (left.numerator > MAX_VALUE / leftScale) {
    arithmeticLimitExceeded();
  }
  const scaledLeft = left.numerator * leftScale;

  if (normalizedRight.numerator > MAX_VALUE / rightScale) {
    arithmeticLimitExceeded();
  }
  const scaledRight = normalizedRight.numerator * rightScale;

  if (scaledLeft > MAX_VALUE - scaledRight) {
    arithmeticLimitExceeded();
  }
  const numerator = scaledLeft + scaledRight;

  return reduceFraction(numerator, denominator);
}

function serializeFraction(fraction: Fraction): ExactFraction {
  return {
    numerator: fraction.numerator.toString(),
    denominator: fraction.denominator.toString(),
  };
}

/**
 * Aggregates estimateTokenCosts output per currency using exact bounded integer fractions.
 * Keeps added and reduced minor-unit amounts separate and preserves missing-price diagnostics.
 */
export function estimateTokenTotals(
  input: { readonly rates: readonly TokenRate[]; readonly projections: readonly TokenProjection[] },
  provenance: TokenCostProvenance,
): TokenEstimateTotalsResult {
  const estimated = estimateTokenCosts(input, provenance);
  const byCurrency = new Map<string, CurrencyAccumulator>();

  for (const estimate of estimated.report.estimates) {
    const denominator = BigInt(estimate.denominator);
    const addedNumerator = BigInt(estimate.added.minorNumerator);
    const reducedNumerator = BigInt(estimate.reduced.minorNumerator);
    const current = byCurrency.get(estimate.currency) ?? {
      estimateCount: 0,
      added: ZERO,
      reduced: ZERO,
    };

    current.estimateCount += 1;
    current.added = addFractions(current.added, { numerator: addedNumerator, denominator });
    current.reduced = addFractions(current.reduced, { numerator: reducedNumerator, denominator });
    byCurrency.set(estimate.currency, current);
  }

  const totals: CurrencyTokenEstimateTotal[] = [...byCurrency.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([currency, accumulator]) => ({
      currency,
      estimateCount: accumulator.estimateCount,
      added: serializeFraction(accumulator.added),
      reduced: serializeFraction(accumulator.reduced),
    }));

  const diagnostics: TokenEstimateDiagnostic[] = estimated.report.diagnostics.map((d) => ({
    code: d.code,
    model: d.model,
    revision: d.revision,
  }));
  const partial = diagnostics.length > 0;

  return {
    provenance: {
      repository: estimated.provenance.repository,
      revision: estimated.provenance.revision,
    },
    report: {
      kind: 'token-estimate-totals',
      totalsVersion: TOKEN_ESTIMATE_TOTALS_VERSION,
      estimatorVersion: estimated.report.estimatorVersion,
      evidenceLevel: estimated.report.evidenceLevel,
      coverage: partial ? 'partial' : 'complete',
      partial,
      estimateCount: estimated.report.estimates.length,
      missingPriceCount: diagnostics.length,
      totals,
      diagnostics,
    },
  };
}
