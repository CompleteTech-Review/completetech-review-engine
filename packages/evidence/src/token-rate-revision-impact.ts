import {
  estimateTokenCosts,
  type TokenCostProvenance,
  type TokenRate,
} from './token-cost-estimate.js';

/** Offline comparison of two explicitly bound token rate revisions. */
export const TOKEN_RATE_REVISION_IMPACT_VERSION = '1.0.0';
export const TOKEN_RATE_REVISION_IMPACT_MAX_DIGITS = 512;

export interface TokenRateRevisionBinding {
  readonly model: string;
  readonly revision: string;
}

export interface TokenRateRevisionImpactPair {
  readonly id: string;
  readonly old: TokenRateRevisionBinding;
  readonly new: TokenRateRevisionBinding;
  readonly tokens: { readonly input: string; readonly output: string };
}

export interface TokenRateRevisionImpactFraction {
  readonly numerator: string;
  readonly denominator: string;
}

export interface TokenRateRevisionImpactEstimate {
  readonly id: string;
  readonly old: TokenRateRevisionBinding & {
    readonly currency: string;
    readonly denominator: string;
  };
  readonly new: TokenRateRevisionBinding & {
    readonly currency: string;
    readonly denominator: string;
  };
  readonly input: { readonly change: TokenRateRevisionImpactFraction };
  readonly output: { readonly change: TokenRateRevisionImpactFraction };
  readonly combined: TokenRateRevisionImpactFraction;
}

export interface TokenRateRevisionImpactResult {
  readonly provenance: TokenCostProvenance;
  readonly report: {
    readonly kind: 'token-rate-revision-impact';
    readonly version: typeof TOKEN_RATE_REVISION_IMPACT_VERSION;
    readonly evidenceLevel: 'static_tool';
    readonly comparisons: readonly TokenRateRevisionImpactEstimate[];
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

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const arithmeticLimitExceeded = (): never => {
  throw new Error('arithmetic limit exceeded');
};
const maxValue = 10n ** BigInt(TOKEN_RATE_REVISION_IMPACT_MAX_DIGITS) - 1n;
const ZERO: Fraction = { numerator: 0n, denominator: 1n };

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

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

function fraction(numerator: bigint, denominator: bigint): Fraction {
  if (numerator > maxValue || numerator < -maxValue || denominator < 1n || denominator > maxValue) {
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
  if (
    left.denominator > maxValue / leftScale ||
    left.numerator * leftScale > maxValue ||
    left.numerator * leftScale < -maxValue ||
    right.numerator * rightScale > maxValue ||
    right.numerator * rightScale < -maxValue
  ) {
    arithmeticLimitExceeded();
  }
  const denominator = left.denominator * leftScale;
  const numerator = left.numerator * leftScale + right.numerator * rightScale;
  return fraction(numerator, denominator);
}

function subtract(left: Fraction, right: Fraction): Fraction {
  return add(left, { numerator: -right.numerator, denominator: right.denominator });
}

function serialize(value: Fraction): TokenRateRevisionImpactFraction {
  return { numerator: value.numerator.toString(), denominator: value.denominator.toString() };
}

function binding(value: unknown): value is TokenRateRevisionBinding {
  return object(value) && identifier(value.model) && identifier(value.revision);
}

/** Compares synthetic caller supplied rates for the same token volume, with exact fractions. */
export function compareTokenRateRevisionImpact(
  input: {
    readonly rates: readonly TokenRate[];
    readonly pairs: readonly TokenRateRevisionImpactPair[];
  },
  provenance: TokenCostProvenance,
): TokenRateRevisionImpactResult {
  if (
    !object(input) ||
    !Array.isArray(input.rates) ||
    !Array.isArray(input.pairs) ||
    input.rates.length > 1000 ||
    input.pairs.length > 1000
  )
    invalid();
  const seen = new Set<string>();
  const pairs: TokenRateRevisionImpactPair[] = [];
  for (let index = 0; index < input.pairs.length; index++) {
    if (!Object.prototype.hasOwnProperty.call(input.pairs, index)) invalid();
    const item: unknown = input.pairs[index];
    if (
      !object(item) ||
      !identifier(item.id) ||
      !binding(item.old) ||
      !binding(item.new) ||
      !object(item.tokens) ||
      typeof item.tokens.input !== 'string' ||
      !/^(?:0|[1-9][0-9]{0,29})$/.test(item.tokens.input) ||
      typeof item.tokens.output !== 'string' ||
      !/^(?:0|[1-9][0-9]{0,29})$/.test(item.tokens.output)
    )
      invalid();
    const record = item as unknown as TokenRateRevisionImpactPair;
    if (seen.has(record.id)) invalid();
    seen.add(record.id);
    pairs.push({
      id: record.id,
      old: { model: record.old.model, revision: record.old.revision },
      new: { model: record.new.model, revision: record.new.revision },
      tokens: { input: record.tokens.input, output: record.tokens.output },
    });
  }
  pairs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const base = estimateTokenCosts({ rates: input.rates, projections: [] }, provenance);
  const comparisons: TokenRateRevisionImpactEstimate[] = [];
  const diagnostics: TokenRateRevisionImpactResult['report']['diagnostics'][number][] = [];

  for (const pair of pairs) {
    const projections = [pair.old, pair.new].map((revision) => ({
      model: revision.model,
      revision: revision.revision,
      before: { input: '0', output: '0' },
      after: pair.tokens,
    }));
    const priced = estimateTokenCosts({ rates: input.rates, projections }, provenance).report;
    const byIdentity = new Map(
      priced.estimates.map((estimate) => [
        JSON.stringify([estimate.model, estimate.revision]),
        estimate,
      ]),
    );
    const oldEstimate = byIdentity.get(JSON.stringify([pair.old.model, pair.old.revision]));
    const newEstimate = byIdentity.get(JSON.stringify([pair.new.model, pair.new.revision]));
    if (!oldEstimate || !newEstimate) {
      diagnostics.push({ code: 'missing-price', id: pair.id });
      continue;
    }
    if (oldEstimate.currency !== newEstimate.currency) {
      diagnostics.push({ code: 'incompatible-currency', id: pair.id });
      continue;
    }
    const sideEstimates = (tokens: { input: string; output: string }) => {
      const sideProjections = [pair.old, pair.new].map((revision) => ({
        model: revision.model,
        revision: revision.revision,
        before: { input: '0', output: '0' },
        after: tokens,
      }));
      return estimateTokenCosts({ rates: input.rates, projections: sideProjections }, provenance)
        .report.estimates;
    };
    const inputPrices = sideEstimates({ input: pair.tokens.input, output: '0' });
    const outputPrices = sideEstimates({ input: '0', output: pair.tokens.output });
    const oldInput = inputPrices.find(
      (estimate) => estimate.model === pair.old.model && estimate.revision === pair.old.revision,
    );
    const newInput = inputPrices.find(
      (estimate) => estimate.model === pair.new.model && estimate.revision === pair.new.revision,
    );
    const oldOutput = outputPrices.find(
      (estimate) => estimate.model === pair.old.model && estimate.revision === pair.old.revision,
    );
    const newOutput = outputPrices.find(
      (estimate) => estimate.model === pair.new.model && estimate.revision === pair.new.revision,
    );
    if (!oldInput || !newInput || !oldOutput || !newOutput) return invalid();
    const inputChange = subtract(
      fraction(BigInt(newInput.added.minorNumerator), BigInt(newInput.denominator)),
      fraction(BigInt(oldInput.added.minorNumerator), BigInt(oldInput.denominator)),
    );
    const outputChange = subtract(
      fraction(BigInt(newOutput.added.minorNumerator), BigInt(newOutput.denominator)),
      fraction(BigInt(oldOutput.added.minorNumerator), BigInt(oldOutput.denominator)),
    );
    comparisons.push({
      id: pair.id,
      old: { ...pair.old, currency: oldEstimate.currency, denominator: oldEstimate.denominator },
      new: { ...pair.new, currency: newEstimate.currency, denominator: newEstimate.denominator },
      input: { change: serialize(inputChange) },
      output: { change: serialize(outputChange) },
      combined: serialize(add(inputChange, outputChange)),
    });
  }
  return {
    provenance: { repository: base.provenance.repository, revision: base.provenance.revision },
    report: {
      kind: 'token-rate-revision-impact',
      version: TOKEN_RATE_REVISION_IMPACT_VERSION,
      evidenceLevel: 'static_tool',
      comparisons,
      diagnostics,
    },
  };
}
