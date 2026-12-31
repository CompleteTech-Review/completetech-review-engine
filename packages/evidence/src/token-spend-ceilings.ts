import {
  estimateTokenCosts,
  type TOKEN_COST_ESTIMATOR_VERSION,
  type TokenCostProvenance,
  type TokenProjection,
  type TokenRate,
} from './token-cost-estimate.js';
import {
  estimateTokenTotals,
  TOKEN_ESTIMATE_TOTALS_MAX_DIGITS,
  TOKEN_ESTIMATE_TOTALS_MAX_ITEMS,
  type ExactFraction,
  type TOKEN_ESTIMATE_TOTALS_VERSION,
  type TokenEstimateDiagnostic,
} from './token-estimate-totals.js';

/** Offline comparison of absolute before/after token projections against explicit currency spend ceilings. */
export const TOKEN_SPEND_CEILINGS_VERSION = '1.0.0';
export const TOKEN_SPEND_CEILINGS_MAX_ITEMS = TOKEN_ESTIMATE_TOTALS_MAX_ITEMS;
export const TOKEN_SPEND_CEILINGS_MAX_DIGITS = TOKEN_ESTIMATE_TOTALS_MAX_DIGITS;

export interface CurrencySpendCeiling {
  readonly currency: string;
  /** Positive integer denominator for maxMinorNumerator (fractional minor units supported). */
  readonly denominator: string;
  /** Nonnegative integer minor-unit ceiling numerator. */
  readonly maxMinorNumerator: string;
}

export type SpendCeilingStatus =
  'within-ceiling' | 'new-overage' | 'existing-overage' | 'uncertain' | 'no-ceiling';

export interface CurrencySpendCeilingComparison {
  readonly currency: string;
  readonly estimateCount: number;
  readonly coverage: 'complete' | 'partial';
  readonly before: ExactFraction;
  readonly after: ExactFraction;
  readonly ceiling: ExactFraction | null;
  readonly beforeExceeded: boolean | null;
  readonly afterExceeded: boolean | null;
  readonly beforeOverage: ExactFraction | null;
  readonly afterOverage: ExactFraction | null;
  readonly changed: 'increased' | 'decreased' | 'unchanged';
  readonly status: SpendCeilingStatus;
}

export interface TokenSpendCeilingsReport {
  readonly kind: 'token-spend-ceilings';
  readonly ceilingsVersion: typeof TOKEN_SPEND_CEILINGS_VERSION;
  readonly totalsVersion: typeof TOKEN_ESTIMATE_TOTALS_VERSION;
  readonly estimatorVersion: typeof TOKEN_COST_ESTIMATOR_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly coverage: 'complete' | 'partial';
  readonly partial: boolean;
  readonly estimateCount: number;
  readonly missingPriceCount: number;
  readonly newOverageCount: number;
  readonly existingOverageCount: number;
  readonly uncertainCount: number;
  readonly currencies: readonly CurrencySpendCeilingComparison[];
  readonly diagnostics: readonly TokenEstimateDiagnostic[];
}

export interface TokenSpendCeilingsResult {
  readonly provenance: TokenCostProvenance;
  readonly report: TokenSpendCeilingsReport;
}

interface Fraction {
  readonly numerator: bigint;
  readonly denominator: bigint;
}

const ZERO: Fraction = { numerator: 0n, denominator: 1n };
const MAX_VALUE = 10n ** BigInt(TOKEN_SPEND_CEILINGS_MAX_DIGITS) - 1n;

const invalid = (): never => {
  throw new Error('invalid normalized input');
};

const arithmeticLimitExceeded = (): never => {
  throw new Error('arithmetic limit exceeded');
};

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function integer(value: unknown): value is string {
  return typeof value === 'string' && /^(?:0|[1-9][0-9]{0,29})$/.test(value);
}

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
    invalid();
  }
  if (numerator === 0n) {
    return ZERO;
  }
  const factor = gcd(numerator, denominator);
  return { numerator: numerator / factor, denominator: denominator / factor };
}

function parseFraction(fraction: ExactFraction): Fraction {
  return reduceFraction(BigInt(fraction.numerator), BigInt(fraction.denominator));
}

function serializeFraction(fraction: Fraction): ExactFraction {
  return {
    numerator: fraction.numerator.toString(),
    denominator: fraction.denominator.toString(),
  };
}

function scaledPair(
  left: Fraction,
  right: Fraction,
): {
  readonly denominator: bigint;
  readonly scaledLeft: bigint;
  readonly scaledRight: bigint;
} {
  const normalizedLeft = reduceFraction(left.numerator, left.denominator);
  const normalizedRight = reduceFraction(right.numerator, right.denominator);
  const common = gcd(normalizedLeft.denominator, normalizedRight.denominator);
  const leftScale = normalizedRight.denominator / common;
  const rightScale = normalizedLeft.denominator / common;

  if (normalizedLeft.denominator > MAX_VALUE / leftScale) {
    arithmeticLimitExceeded();
  }
  const denominator = normalizedLeft.denominator * leftScale;

  if (normalizedLeft.numerator > MAX_VALUE / leftScale) {
    arithmeticLimitExceeded();
  }
  const scaledLeft = normalizedLeft.numerator * leftScale;

  if (normalizedRight.numerator > MAX_VALUE / rightScale) {
    arithmeticLimitExceeded();
  }
  const scaledRight = normalizedRight.numerator * rightScale;

  return { denominator, scaledLeft, scaledRight };
}

function compareFractions(left: Fraction, right: Fraction): -1 | 0 | 1 {
  if (left.numerator === 0n && right.numerator === 0n) {
    return 0;
  }
  if (left.numerator === 0n) {
    return -1;
  }
  if (right.numerator === 0n) {
    return 1;
  }
  const { scaledLeft, scaledRight } = scaledPair(left, right);
  if (scaledLeft < scaledRight) return -1;
  if (scaledLeft > scaledRight) return 1;
  return 0;
}

function subtractIfGreater(left: Fraction, right: Fraction): Fraction {
  if (left.numerator === 0n) {
    return ZERO;
  }
  const { denominator, scaledLeft, scaledRight } = scaledPair(left, right);
  if (scaledLeft <= scaledRight) {
    return ZERO;
  }
  return reduceFraction(scaledLeft - scaledRight, denominator);
}

function parseCeilings(ceilings: unknown): Map<string, Fraction> {
  if (!Array.isArray(ceilings) || ceilings.length > TOKEN_SPEND_CEILINGS_MAX_ITEMS) {
    throw new Error('invalid normalized input');
  }
  const result = new Map<string, Fraction>();
  for (const ceiling of ceilings) {
    if (
      !object(ceiling) ||
      typeof ceiling.currency !== 'string' ||
      !/^[A-Z]{3}$/.test(ceiling.currency) ||
      !integer(ceiling.denominator) ||
      ceiling.denominator === '0' ||
      !integer(ceiling.maxMinorNumerator)
    ) {
      invalid();
    }
    if (result.has(ceiling.currency)) {
      invalid();
    }
    result.set(
      ceiling.currency,
      reduceFraction(BigInt(ceiling.maxMinorNumerator), BigInt(ceiling.denominator)),
    );
  }
  return result;
}

/**
 * Compares absolute before and after token projections to explicit caller-supplied per-currency
 * spending limits using revision-specific TokenRate lookup and exact rational arithmetic from
 * token-cost-estimate and token-estimate-totals.
 */
export function compareTokenSpendToCeilings(
  input: {
    readonly rates: readonly TokenRate[];
    readonly projections: readonly TokenProjection[];
    readonly ceilings: readonly CurrencySpendCeiling[];
  },
  provenance: TokenCostProvenance,
): TokenSpendCeilingsResult {
  if (!object(input)) {
    invalid();
  }

  // Reuse estimateTokenCosts to validate rates, projections, provenance, duplicates, and bounds.
  const baseEstimate = estimateTokenCosts(
    { rates: input.rates, projections: input.projections },
    provenance,
  );
  const ceilingsByCurrency = parseCeilings(input.ceilings);

  const zeroSide = { input: '0', output: '0' } as const;
  const beforeProjections: TokenProjection[] = input.projections.map((p) => ({
    model: p.model,
    revision: p.revision,
    before: zeroSide,
    after: { input: p.before.input, output: p.before.output },
  }));
  const afterProjections: TokenProjection[] = input.projections.map((p) => ({
    model: p.model,
    revision: p.revision,
    before: zeroSide,
    after: { input: p.after.input, output: p.after.output },
  }));

  const beforeTotals = estimateTokenTotals(
    { rates: input.rates, projections: beforeProjections },
    provenance,
  );
  const afterTotals = estimateTokenTotals(
    { rates: input.rates, projections: afterProjections },
    provenance,
  );

  // Combine missing-price diagnostics across before and after absolute projections.
  const diagnosticMap = new Map<string, TokenEstimateDiagnostic>();
  for (const d of [...beforeTotals.report.diagnostics, ...afterTotals.report.diagnostics]) {
    const id = JSON.stringify([d.model, d.revision]);
    if (!diagnosticMap.has(id)) {
      diagnosticMap.set(id, { code: d.code, model: d.model, revision: d.revision });
    }
  }
  const diagnostics = [...diagnosticMap.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, d]) => d);
  const partial = diagnostics.length > 0;

  const beforeByCurrency = new Map(beforeTotals.report.totals.map((t) => [t.currency, t]));
  const afterByCurrency = new Map(afterTotals.report.totals.map((t) => [t.currency, t]));
  const currencyCodes = [
    ...new Set([
      ...beforeByCurrency.keys(),
      ...afterByCurrency.keys(),
      ...ceilingsByCurrency.keys(),
    ]),
  ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  let newOverageCount = 0;
  let existingOverageCount = 0;
  let uncertainCount = 0;

  const currencies: CurrencySpendCeilingComparison[] = currencyCodes.map((currency) => {
    const beforeEntry = beforeByCurrency.get(currency);
    const afterEntry = afterByCurrency.get(currency);
    const before = beforeEntry ? parseFraction(beforeEntry.added) : ZERO;
    const after = afterEntry ? parseFraction(afterEntry.added) : ZERO;
    const estimateCount = Math.max(beforeEntry?.estimateCount ?? 0, afterEntry?.estimateCount ?? 0);
    const deltaComparison = compareFractions(after, before);
    const changed: 'increased' | 'decreased' | 'unchanged' =
      deltaComparison === 0 ? 'unchanged' : deltaComparison > 0 ? 'increased' : 'decreased';

    const ceiling = ceilingsByCurrency.get(currency) ?? null;
    if (!ceiling) {
      return {
        currency,
        estimateCount,
        coverage: partial ? 'partial' : 'complete',
        before: serializeFraction(before),
        after: serializeFraction(after),
        ceiling: null,
        beforeExceeded: null,
        afterExceeded: null,
        beforeOverage: null,
        afterOverage: null,
        changed,
        status: 'no-ceiling',
      };
    }

    const beforeOver = compareFractions(before, ceiling) > 0;
    const afterOver = compareFractions(after, ceiling) > 0;
    const beforeOverage = subtractIfGreater(before, ceiling);
    const afterOverage = subtractIfGreater(after, ceiling);
    const beforeExceeded: boolean | null = beforeOver ? true : partial ? null : false;
    const afterExceeded: boolean | null = afterOver ? true : partial ? null : false;

    let status: SpendCeilingStatus;
    if (beforeExceeded === true && afterExceeded === true) {
      status = 'existing-overage';
      existingOverageCount += 1;
    } else if (beforeExceeded === false && afterExceeded === true) {
      status = 'new-overage';
      newOverageCount += 1;
    } else if (
      (beforeExceeded === false && afterExceeded === false) ||
      (beforeExceeded === true && afterExceeded === false)
    ) {
      status = 'within-ceiling';
    } else {
      status = 'uncertain';
      uncertainCount += 1;
    }

    return {
      currency,
      estimateCount,
      coverage: partial ? 'partial' : 'complete',
      before: serializeFraction(before),
      after: serializeFraction(after),
      ceiling: serializeFraction(ceiling),
      beforeExceeded,
      afterExceeded,
      beforeOverage: serializeFraction(beforeOverage),
      afterOverage: serializeFraction(afterOverage),
      changed,
      status,
    };
  });

  return {
    provenance: {
      repository: baseEstimate.provenance.repository,
      revision: baseEstimate.provenance.revision,
    },
    report: {
      kind: 'token-spend-ceilings',
      ceilingsVersion: TOKEN_SPEND_CEILINGS_VERSION,
      totalsVersion: afterTotals.report.totalsVersion,
      estimatorVersion: baseEstimate.report.estimatorVersion,
      evidenceLevel: baseEstimate.report.evidenceLevel,
      coverage: partial ? 'partial' : 'complete',
      partial,
      estimateCount: afterTotals.report.estimateCount,
      missingPriceCount: diagnostics.length,
      newOverageCount,
      existingOverageCount,
      uncertainCount,
      currencies,
      diagnostics,
    },
  };
}
