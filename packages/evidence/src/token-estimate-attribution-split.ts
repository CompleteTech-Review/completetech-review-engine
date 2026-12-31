import {
  estimateTokenCosts,
  TOKEN_COST_ESTIMATOR_VERSION,
  type TokenCostProvenance,
  type TokenRate,
} from './token-cost-estimate.js';

/** Exact offline split of a token estimate delta into volume and rate effects. */
export const TOKEN_ESTIMATE_ATTRIBUTION_SPLIT_VERSION = '1.0.0';
export const TOKEN_ESTIMATE_ATTRIBUTION_SPLIT_MAX_DIGITS = 512;
export const TOKEN_ESTIMATE_ATTRIBUTION_SPLIT_MAX_ITEMS = 1000;

export interface TokenEstimateAttributionBinding {
  readonly model: string;
  readonly revision: string;
}

export interface TokenEstimateAttributionPair {
  readonly id: string;
  readonly old: TokenEstimateAttributionBinding;
  readonly new: TokenEstimateAttributionBinding;
  readonly before: { readonly input: string; readonly output: string };
  readonly after: { readonly input: string; readonly output: string };
}

export interface TokenEstimateAttributionFraction {
  readonly numerator: string;
  readonly denominator: string;
}

export interface TokenEstimateAttributionSide {
  readonly volume: TokenEstimateAttributionFraction;
  readonly rate: TokenEstimateAttributionFraction;
  readonly total: TokenEstimateAttributionFraction;
}

export interface TokenEstimateAttributionComparison {
  readonly id: string;
  readonly old: TokenEstimateAttributionBinding & {
    readonly currency: string;
    readonly denominator: string;
  };
  readonly new: TokenEstimateAttributionBinding & {
    readonly currency: string;
    readonly denominator: string;
  };
  readonly input: TokenEstimateAttributionSide;
  readonly output: TokenEstimateAttributionSide;
  readonly combined: TokenEstimateAttributionFraction;
}

export interface TokenEstimateAttributionSplitResult {
  readonly provenance: TokenCostProvenance;
  readonly report: {
    readonly kind: 'token-estimate-attribution-split';
    readonly version: typeof TOKEN_ESTIMATE_ATTRIBUTION_SPLIT_VERSION;
    readonly estimatorVersion: typeof TOKEN_COST_ESTIMATOR_VERSION;
    readonly evidenceLevel: 'static_tool';
    readonly comparisons: readonly TokenEstimateAttributionComparison[];
    readonly diagnostics: readonly {
      readonly code: 'missing-price' | 'incompatible-currency';
      readonly id: string;
    }[];
  };
}

interface Fraction {
  readonly numerator: bigint;
  readonly denominator: bigint;
}
interface Valuation {
  readonly input: Fraction;
  readonly output: Fraction;
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const arithmeticLimitExceeded = (): never => {
  throw new Error('arithmetic limit exceeded');
};
const maxValue = 10n ** BigInt(TOKEN_ESTIMATE_ATTRIBUTION_SPLIT_MAX_DIGITS) - 1n;
const ZERO: Fraction = { numerator: 0n, denominator: 1n };

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}
function integer(value: unknown): value is string {
  return typeof value === 'string' && /^(?:0|[1-9][0-9]{0,29})$/.test(value);
}
function binding(value: unknown): value is TokenEstimateAttributionBinding {
  return object(value) && identifier(value.model) && identifier(value.revision);
}
function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function gcd(a: bigint, b: bigint): bigint {
  let left = a < 0n ? -a : a;
  let right = b;
  while (right !== 0n) {
    const rest = left % right;
    left = right;
    right = rest;
  }
  return left;
}
function fraction(numerator: bigint, denominator: bigint): Fraction {
  if (numerator > maxValue || numerator < -maxValue || denominator < 1n || denominator > maxValue)
    arithmeticLimitExceeded();
  if (numerator === 0n) return ZERO;
  const factor = gcd(numerator, denominator);
  return { numerator: numerator / factor, denominator: denominator / factor };
}
function add(left: Fraction, right: Fraction): Fraction {
  const common = gcd(left.denominator, right.denominator);
  const leftScale = right.denominator / common;
  const rightScale = left.denominator / common;
  if (left.denominator > maxValue / leftScale) arithmeticLimitExceeded();
  const denominator = left.denominator * leftScale;
  const leftNumerator = left.numerator * leftScale;
  const rightNumerator = right.numerator * rightScale;
  if (
    leftNumerator > maxValue ||
    leftNumerator < -maxValue ||
    rightNumerator > maxValue ||
    rightNumerator < -maxValue
  )
    arithmeticLimitExceeded();
  return fraction(leftNumerator + rightNumerator, denominator);
}
function subtract(left: Fraction, right: Fraction): Fraction {
  return add(left, { numerator: -right.numerator, denominator: right.denominator });
}
function serialize(value: Fraction): TokenEstimateAttributionFraction {
  return { numerator: value.numerator.toString(), denominator: value.denominator.toString() };
}

/** Uses the estimator for every valuation; pricing and source attribution remain caller supplied. */
export function splitTokenEstimateAttribution(
  input: {
    readonly rates: readonly TokenRate[];
    readonly pairs: readonly TokenEstimateAttributionPair[];
  },
  provenance: TokenCostProvenance,
): TokenEstimateAttributionSplitResult {
  if (
    !object(input) ||
    !Array.isArray(input.rates) ||
    !Array.isArray(input.pairs) ||
    input.rates.length > TOKEN_ESTIMATE_ATTRIBUTION_SPLIT_MAX_ITEMS ||
    input.pairs.length > TOKEN_ESTIMATE_ATTRIBUTION_SPLIT_MAX_ITEMS
  )
    invalid();
  for (let i = 0; i < input.rates.length; i++)
    if (!Object.prototype.hasOwnProperty.call(input.rates, i)) invalid();

  const seen = new Set<string>();
  const pairs: TokenEstimateAttributionPair[] = [];
  for (let i = 0; i < input.pairs.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(input.pairs, i)) invalid();
    const value: unknown = input.pairs[i];
    if (
      !object(value) ||
      !identifier(value.id) ||
      !binding(value.old) ||
      !binding(value.new) ||
      !object(value.before) ||
      !object(value.after) ||
      !integer(value.before.input) ||
      !integer(value.before.output) ||
      !integer(value.after.input) ||
      !integer(value.after.output)
    )
      invalid();
    const pair = value as unknown as TokenEstimateAttributionPair;
    if (seen.has(pair.id)) invalid();
    seen.add(pair.id);
    pairs.push({
      id: pair.id,
      old: { model: pair.old.model, revision: pair.old.revision },
      new: { model: pair.new.model, revision: pair.new.revision },
      before: { input: pair.before.input, output: pair.before.output },
      after: { input: pair.after.input, output: pair.after.output },
    });
  }
  pairs.sort((a, b) => compareStrings(a.id, b.id));
  const validated = estimateTokenCosts({ rates: input.rates, projections: [] }, provenance);
  const comparisons: TokenEstimateAttributionComparison[] = [];
  const diagnostics: TokenEstimateAttributionSplitResult['report']['diagnostics'][number][] = [];

  for (const pair of pairs) {
    const valueAt = (
      bindingValue: TokenEstimateAttributionBinding,
      counts: { input: string; output: string },
    ): Valuation | undefined => {
      const result = estimateTokenCosts(
        {
          rates: input.rates,
          projections: [
            {
              model: bindingValue.model,
              revision: bindingValue.revision,
              before: { input: '0', output: '0' },
              after: counts,
            },
          ],
        },
        provenance,
      ).report;
      const estimate = result.estimates[0];
      if (!estimate) return undefined;
      return {
        input: fraction(
          BigInt(counts.input) *
            BigInt(
              estimate.currency
                ? input.rates.find(
                    (r) => r.model === bindingValue.model && r.revision === bindingValue.revision,
                  )!.inputMinor
                : '0',
            ),
          BigInt(estimate.denominator),
        ),
        output: fraction(
          BigInt(counts.output) *
            BigInt(
              input.rates.find(
                (r) => r.model === bindingValue.model && r.revision === bindingValue.revision,
              )!.outputMinor,
            ),
          BigInt(estimate.denominator),
        ),
      };
    };
    const oldBefore = valueAt(pair.old, pair.before);
    const oldAfter = valueAt(pair.old, pair.after);
    const newAfter = valueAt(pair.new, pair.after);
    if (!oldBefore || !oldAfter || !newAfter) {
      diagnostics.push({ code: 'missing-price', id: pair.id });
      continue;
    }
    const oldRate = input.rates.find(
      (r) => r.model === pair.old.model && r.revision === pair.old.revision,
    )!;
    const newRate = input.rates.find(
      (r) => r.model === pair.new.model && r.revision === pair.new.revision,
    )!;
    if (oldRate.currency !== newRate.currency) {
      diagnostics.push({ code: 'incompatible-currency', id: pair.id });
      continue;
    }
    const side = (
      before: Fraction,
      afterOldRate: Fraction,
      afterNewRate: Fraction,
    ): TokenEstimateAttributionSide => {
      const volume = subtract(afterOldRate, before);
      const rate = subtract(afterNewRate, afterOldRate);
      const total = add(volume, rate);
      return { volume: serialize(volume), rate: serialize(rate), total: serialize(total) };
    };
    const inputSide = side(oldBefore.input, oldAfter.input, newAfter.input);
    const outputSide = side(oldBefore.output, oldAfter.output, newAfter.output);
    const inputTotal = fraction(
      BigInt(inputSide.total.numerator),
      BigInt(inputSide.total.denominator),
    );
    const outputTotal = fraction(
      BigInt(outputSide.total.numerator),
      BigInt(outputSide.total.denominator),
    );
    comparisons.push({
      id: pair.id,
      old: { ...pair.old, currency: oldRate.currency, denominator: oldRate.tokensPerRate },
      new: { ...pair.new, currency: newRate.currency, denominator: newRate.tokensPerRate },
      input: inputSide,
      output: outputSide,
      combined: serialize(add(inputTotal, outputTotal)),
    });
  }
  return {
    provenance: {
      repository: validated.provenance.repository,
      revision: validated.provenance.revision,
    },
    report: {
      kind: 'token-estimate-attribution-split',
      version: TOKEN_ESTIMATE_ATTRIBUTION_SPLIT_VERSION,
      estimatorVersion: TOKEN_COST_ESTIMATOR_VERSION,
      evidenceLevel: 'static_tool',
      comparisons,
      diagnostics,
    },
  };
}
