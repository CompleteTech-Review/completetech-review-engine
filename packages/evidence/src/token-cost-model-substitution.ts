import {
  estimateTokenCosts,
  TOKEN_COST_ESTIMATOR_VERSION,
  type TokenCostProvenance,
  type TokenRate,
} from './token-cost-estimate.js';

/** Offline cost decomposition for replacing one model revision with another on a workload. */
export const TOKEN_COST_MODEL_SUBSTITUTION_VERSION = '1.0.0';
export const TOKEN_COST_MODEL_SUBSTITUTION_MAX_ITEMS = 1000;
export const TOKEN_COST_MODEL_SUBSTITUTION_MAX_DIGITS = 512;

export interface TokenCostModelSubstitutionTokens {
  readonly input: string;
  readonly output: string;
}

export interface TokenCostModelSubstitutionSide {
  readonly model: string;
  readonly revision: string;
  readonly tokens: TokenCostModelSubstitutionTokens;
}

export interface TokenCostModelSubstitutionPair {
  readonly id: string;
  readonly old: TokenCostModelSubstitutionSide;
  readonly new: TokenCostModelSubstitutionSide;
}

export interface TokenCostModelSubstitutionFraction {
  readonly numerator: string;
  readonly denominator: string;
}

export interface TokenCostModelSubstitutionSideSummary {
  readonly model: string;
  readonly revision: string;
  readonly denominator: string;
  readonly tokens: TokenCostModelSubstitutionTokens;
}

export interface TokenCostModelSubstitutionComparison {
  readonly id: string;
  readonly currency: string;
  readonly old: TokenCostModelSubstitutionSideSummary;
  readonly new: TokenCostModelSubstitutionSideSummary;
  readonly oldCost: TokenCostModelSubstitutionFraction;
  readonly newCost: TokenCostModelSubstitutionFraction;
  /** Exact change from switching rates at the old volume: (new rate - old rate) * old volume. */
  readonly rateEffect: TokenCostModelSubstitutionFraction;
  /** Exact change from shifting volume at the new rate: new rate * (new volume - old volume). */
  readonly volumeEffect: TokenCostModelSubstitutionFraction;
  /** Exact total change: newCost - oldCost = rateEffect + volumeEffect. */
  readonly totalChange: TokenCostModelSubstitutionFraction;
}

export interface TokenCostModelSubstitutionCurrencyTotal {
  readonly currency: string;
  readonly pairCount: number;
  readonly oldCost: TokenCostModelSubstitutionFraction;
  readonly newCost: TokenCostModelSubstitutionFraction;
  readonly rateEffect: TokenCostModelSubstitutionFraction;
  readonly volumeEffect: TokenCostModelSubstitutionFraction;
  readonly totalChange: TokenCostModelSubstitutionFraction;
}

export type TokenCostModelSubstitutionDiagnostic =
  | {
      readonly code: 'missing-price';
      readonly id: string;
      readonly missing: readonly ('old' | 'new')[];
    }
  | {
      readonly code: 'incompatible-currency';
      readonly id: string;
      readonly oldCurrency: string;
      readonly newCurrency: string;
    };

export interface TokenCostModelSubstitutionResult {
  readonly provenance: TokenCostProvenance;
  readonly report: {
    readonly kind: 'token-cost-model-substitution';
    readonly version: typeof TOKEN_COST_MODEL_SUBSTITUTION_VERSION;
    readonly estimatorVersion: typeof TOKEN_COST_ESTIMATOR_VERSION;
    readonly evidenceLevel: 'static_tool';
    readonly coverage: 'complete' | 'partial';
    readonly partial: boolean;
    readonly pairCount: number;
    readonly completePairCount: number;
    readonly incompletePairCount: number;
    readonly comparisons: readonly TokenCostModelSubstitutionComparison[];
    readonly totals: readonly TokenCostModelSubstitutionCurrencyTotal[];
    readonly diagnostics: readonly TokenCostModelSubstitutionDiagnostic[];
  };
}

interface Fraction {
  readonly numerator: bigint;
  readonly denominator: bigint;
}

const ZERO: Fraction = { numerator: 0n, denominator: 1n };
const ZERO_TOKENS: TokenCostModelSubstitutionTokens = { input: '0', output: '0' };
const MAX_VALUE = 10n ** BigInt(TOKEN_COST_MODEL_SUBSTITUTION_MAX_DIGITS) - 1n;

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const arithmeticLimitExceeded = (): never => {
  throw new Error('arithmetic limit exceeded');
};
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
const integer = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:0|[1-9][0-9]{0,29})$/.test(value);
const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function gcd(a: bigint, b: bigint): bigint {
  let left = a < 0n ? -a : a;
  let right = b < 0n ? -b : b;
  while (right !== 0n) {
    const rest = left % right;
    left = right;
    right = rest;
  }
  return left;
}

function bounded(value: bigint): void {
  if (value > MAX_VALUE || value < -MAX_VALUE) {
    arithmeticLimitExceeded();
  }
}

function fraction(numerator: bigint, denominator: bigint): Fraction {
  bounded(numerator);
  if (denominator < 1n || denominator > MAX_VALUE) {
    arithmeticLimitExceeded();
  }
  if (numerator === 0n) return ZERO;
  const factor = gcd(numerator, denominator);
  return { numerator: numerator / factor, denominator: denominator / factor };
}

function add(left: Fraction, right: Fraction): Fraction {
  const common = gcd(left.denominator, right.denominator);
  const leftScale = right.denominator / common;
  const rightScale = left.denominator / common;
  if (left.denominator > MAX_VALUE / leftScale) {
    arithmeticLimitExceeded();
  }
  const leftScaled = left.numerator * leftScale;
  const rightScaled = right.numerator * rightScale;
  bounded(leftScaled);
  bounded(rightScaled);
  return fraction(leftScaled + rightScaled, left.denominator * leftScale);
}

function subtract(left: Fraction, right: Fraction): Fraction {
  return add(left, { numerator: -right.numerator, denominator: right.denominator });
}

function serialize(value: Fraction): TokenCostModelSubstitutionFraction {
  return { numerator: value.numerator.toString(), denominator: value.denominator.toString() };
}

function snapshotSide(value: unknown): TokenCostModelSubstitutionSide {
  if (
    !object(value) ||
    !identifier(value.model) ||
    !identifier(value.revision) ||
    !object(value.tokens) ||
    !integer(value.tokens.input) ||
    !integer(value.tokens.output)
  ) {
    invalid();
  }
  const side = value as unknown as TokenCostModelSubstitutionSide;
  return {
    model: side.model,
    revision: side.revision,
    tokens: { input: side.tokens.input, output: side.tokens.output },
  };
}

/**
 * Compares estimated token cost when substituting one model revision for another
 * on the same logical workload, decomposing total change into rate effect at old
 * volume and volume effect at new rates using exact reduced fractions.
 *
 * Caller-supplied provenance and rates are not authenticated or live billing data.
 */
export function compareTokenCostModelSubstitution(
  input: {
    readonly rates: readonly TokenRate[];
    readonly pairs: readonly TokenCostModelSubstitutionPair[];
  },
  provenance: TokenCostProvenance,
): TokenCostModelSubstitutionResult {
  if (
    !object(input) ||
    !Array.isArray(input.rates) ||
    !Array.isArray(input.pairs) ||
    input.rates.length > TOKEN_COST_MODEL_SUBSTITUTION_MAX_ITEMS ||
    input.pairs.length > TOKEN_COST_MODEL_SUBSTITUTION_MAX_ITEMS
  ) {
    invalid();
  }

  const seenIds = new Set<string>();
  const pairs: TokenCostModelSubstitutionPair[] = [];
  for (let index = 0; index < input.pairs.length; index++) {
    if (!Object.prototype.hasOwnProperty.call(input.pairs, index)) invalid();
    const item: unknown = input.pairs[index];
    if (!object(item) || !identifier(item.id) || seenIds.has(item.id)) return invalid();
    const id = item.id;
    seenIds.add(id);
    pairs.push({
      id,
      old: snapshotSide(item.old),
      new: snapshotSide(item.new),
    });
  }
  pairs.sort((a, b) => compareStrings(a.id, b.id));

  const baseline = estimateTokenCosts({ rates: input.rates, projections: [] }, provenance);

  const estimateSide = (
    model: string,
    revision: string,
    tokens: TokenCostModelSubstitutionTokens,
  ) =>
    estimateTokenCosts(
      {
        rates: input.rates,
        projections: [{ model, revision, before: ZERO_TOKENS, after: tokens }],
      },
      baseline.provenance,
    ).report.estimates[0];

  const comparisons: TokenCostModelSubstitutionComparison[] = [];
  const diagnostics: TokenCostModelSubstitutionDiagnostic[] = [];
  const totalsByCurrency = new Map<
    string,
    {
      pairCount: number;
      oldCost: Fraction;
      newCost: Fraction;
      rateEffect: Fraction;
      volumeEffect: Fraction;
      totalChange: Fraction;
    }
  >();

  for (const pair of pairs) {
    const oldEstimate = estimateSide(pair.old.model, pair.old.revision, pair.old.tokens);
    const newEstimate = estimateSide(pair.new.model, pair.new.revision, pair.new.tokens);

    if (!oldEstimate || !newEstimate) {
      const missing: ('old' | 'new')[] = [];
      if (!oldEstimate) missing.push('old');
      if (!newEstimate) missing.push('new');
      diagnostics.push({ code: 'missing-price', id: pair.id, missing });
      continue;
    }

    if (oldEstimate.currency !== newEstimate.currency) {
      diagnostics.push({
        code: 'incompatible-currency',
        id: pair.id,
        oldCurrency: oldEstimate.currency,
        newCurrency: newEstimate.currency,
      });
      continue;
    }

    const oldVolumeAtNewRateEstimate = estimateSide(
      pair.new.model,
      pair.new.revision,
      pair.old.tokens,
    );
    if (!oldVolumeAtNewRateEstimate) return invalid();

    const oldCost = fraction(
      BigInt(oldEstimate.added.minorNumerator),
      BigInt(oldEstimate.denominator),
    );
    const newCost = fraction(
      BigInt(newEstimate.added.minorNumerator),
      BigInt(newEstimate.denominator),
    );
    const oldVolumeAtNewRate = fraction(
      BigInt(oldVolumeAtNewRateEstimate.added.minorNumerator),
      BigInt(oldVolumeAtNewRateEstimate.denominator),
    );
    const rateEffect = subtract(oldVolumeAtNewRate, oldCost);
    const volumeEffect = subtract(newCost, oldVolumeAtNewRate);
    const totalChange = subtract(newCost, oldCost);

    comparisons.push({
      id: pair.id,
      currency: oldEstimate.currency,
      old: {
        model: pair.old.model,
        revision: pair.old.revision,
        denominator: oldEstimate.denominator,
        tokens: pair.old.tokens,
      },
      new: {
        model: pair.new.model,
        revision: pair.new.revision,
        denominator: newEstimate.denominator,
        tokens: pair.new.tokens,
      },
      oldCost: serialize(oldCost),
      newCost: serialize(newCost),
      rateEffect: serialize(rateEffect),
      volumeEffect: serialize(volumeEffect),
      totalChange: serialize(totalChange),
    });

    const currency = oldEstimate.currency;
    const total = totalsByCurrency.get(currency) ?? {
      pairCount: 0,
      oldCost: ZERO,
      newCost: ZERO,
      rateEffect: ZERO,
      volumeEffect: ZERO,
      totalChange: ZERO,
    };
    total.pairCount += 1;
    total.oldCost = add(total.oldCost, oldCost);
    total.newCost = add(total.newCost, newCost);
    total.rateEffect = add(total.rateEffect, rateEffect);
    total.volumeEffect = add(total.volumeEffect, volumeEffect);
    total.totalChange = add(total.totalChange, totalChange);
    totalsByCurrency.set(currency, total);
  }

  const totals: TokenCostModelSubstitutionCurrencyTotal[] = [...totalsByCurrency]
    .sort(([left], [right]) => compareStrings(left, right))
    .map(([currency, row]) => ({
      currency,
      pairCount: row.pairCount,
      oldCost: serialize(row.oldCost),
      newCost: serialize(row.newCost),
      rateEffect: serialize(row.rateEffect),
      volumeEffect: serialize(row.volumeEffect),
      totalChange: serialize(row.totalChange),
    }));

  return {
    provenance: baseline.provenance,
    report: {
      kind: 'token-cost-model-substitution',
      version: TOKEN_COST_MODEL_SUBSTITUTION_VERSION,
      estimatorVersion: TOKEN_COST_ESTIMATOR_VERSION,
      evidenceLevel: 'static_tool',
      coverage: diagnostics.length > 0 ? 'partial' : 'complete',
      partial: diagnostics.length > 0,
      pairCount: pairs.length,
      completePairCount: comparisons.length,
      incompletePairCount: diagnostics.length,
      comparisons,
      totals,
      diagnostics,
    },
  };
}
