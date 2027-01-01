import {
  estimateTokenCosts,
  type TokenCostProvenance,
  type TokenRate,
} from './token-cost-estimate.js';

/** Offline comparison of uncached and explicitly designated cache-read input. */
export const TOKEN_CACHE_RATE_IMPACT_VERSION = '1.0.0';
export const TOKEN_CACHE_RATE_IMPACT_MAX_DIGITS = 512;

export interface TokenCacheRate extends TokenRate {
  /** Optional cache-read minor units per tokensPerRate. */
  readonly cacheReadMinor?: string;
}
export interface TokenCacheRateProjection {
  readonly id: string;
  readonly model: string;
  readonly revision: string;
  readonly before: {
    readonly input: string;
    readonly cachedInput: string;
    readonly output: string;
  };
  readonly after: { readonly input: string; readonly cachedInput: string; readonly output: string };
}
export interface TokenCacheRateFraction {
  readonly numerator: string;
  readonly denominator: string;
}
export interface TokenCacheRateEstimate {
  readonly id: string;
  readonly model: string;
  readonly revision: string;
  readonly currency: string;
  readonly denominator: string;
  readonly uncachedInput: TokenCacheRateFraction;
  readonly cachedInput: TokenCacheRateFraction;
  readonly output: TokenCacheRateFraction;
  readonly combined: TokenCacheRateFraction;
}
export interface TokenCacheRateImpactResult {
  readonly provenance: TokenCostProvenance;
  readonly report: {
    readonly kind: 'token-cache-rate-impact';
    readonly version: typeof TOKEN_CACHE_RATE_IMPACT_VERSION;
    readonly evidenceLevel: 'static_tool';
    readonly comparisons: readonly TokenCacheRateEstimate[];
    readonly diagnostics: readonly {
      readonly code: 'missing-price' | 'missing-cache-price' | 'revision-mismatch';
      readonly id: string;
    }[];
  };
}

type Fraction = { readonly n: bigint; readonly d: bigint };
const ZERO: Fraction = { n: 0n, d: 1n };
const MAX = 10n ** BigInt(TOKEN_CACHE_RATE_IMPACT_MAX_DIGITS) - 1n;
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const overflow = (): never => {
  throw new Error('arithmetic limit exceeded');
};
const object = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const id = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(v);
const integer = (v: unknown): v is string =>
  typeof v === 'string' && /^(?:0|[1-9][0-9]{0,29})$/.test(v);
function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y) [x, y] = [y, x % y];
  return x;
}
function fraction(n: bigint, d: bigint): Fraction {
  if (n < -MAX || n > MAX || d < 1n || d > MAX) overflow();
  if (!n) return ZERO;
  const g = gcd(n, d);
  return { n: n / g, d: d / g };
}
function add(a: Fraction, b: Fraction): Fraction {
  const g = gcd(a.d, b.d),
    as = b.d / g,
    bs = a.d / g;
  if (a.d > MAX / as || a.n * as < -MAX || a.n * as > MAX || b.n * bs < -MAX || b.n * bs > MAX)
    overflow();
  return fraction(a.n * as + b.n * bs, a.d * as);
}
function serialize(f: Fraction): TokenCacheRateFraction {
  return { numerator: f.n.toString(), denominator: f.d.toString() };
}
function delta(before: bigint, after: bigint, rate: bigint, denominator: bigint): Fraction {
  return fraction((after - before) * rate, denominator);
}

/** Uses only caller-provided rates and explicit cached-token counts. */
export function compareTokenCacheRateImpact(
  input: {
    readonly rates: readonly TokenCacheRate[];
    readonly projections: readonly TokenCacheRateProjection[];
  },
  provenance: TokenCostProvenance,
): TokenCacheRateImpactResult {
  if (
    !object(input) ||
    !Array.isArray(input.rates) ||
    !Array.isArray(input.projections) ||
    input.rates.length > 1000 ||
    input.projections.length > 1000 ||
    !object(provenance) ||
    !id(provenance.repository) ||
    !id(provenance.revision)
  )
    invalid();
  const checkedRates = new Map<string, TokenCacheRate>();
  for (const raw of input.rates) {
    if (
      !object(raw) ||
      !id(raw.model) ||
      !id(raw.revision) ||
      typeof raw.currency !== 'string' ||
      !/^[A-Z]{3}$/.test(raw.currency) ||
      !integer(raw.tokensPerRate) ||
      raw.tokensPerRate === '0' ||
      !integer(raw.inputMinor) ||
      !integer(raw.outputMinor) ||
      (raw.cacheReadMinor !== undefined && !integer(raw.cacheReadMinor))
    )
      invalid();
    const key = JSON.stringify([raw.model, raw.revision]);
    if (checkedRates.has(key)) invalid();
    checkedRates.set(key, raw as unknown as TokenCacheRate);
  }
  const seen = new Set<string>();
  const projections: TokenCacheRateProjection[] = [];
  for (let i = 0; i < input.projections.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(input.projections, i)) invalid();
    const raw: unknown = input.projections[i];
    if (!object(raw) || !id(raw.id) || !id(raw.model) || !id(raw.revision) || seen.has(raw.id))
      invalid();
    const record = raw as Record<string, unknown>;
    for (const side of ['before', 'after']) {
      const value = record[side];
      if (
        !object(value) ||
        !integer(value.input) ||
        !integer(value.cachedInput) ||
        !integer(value.output) ||
        BigInt(value.cachedInput) > BigInt(value.input)
      )
        invalid();
    }
    seen.add(record.id as string);
    projections.push(record as unknown as TokenCacheRateProjection);
  }
  projections.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const comparisons: TokenCacheRateEstimate[] = [];
  const diagnostics: TokenCacheRateImpactResult['report']['diagnostics'][number][] = [];
  for (const p of projections) {
    const rate = checkedRates.get(JSON.stringify([p.model, p.revision]));
    if (!rate) {
      diagnostics.push({
        code: [...checkedRates.values()].some((r) => r.model === p.model)
          ? 'revision-mismatch'
          : 'missing-price',
        id: p.id,
      });
      continue;
    }
    if (
      (BigInt(p.before.cachedInput) > 0n || BigInt(p.after.cachedInput) > 0n) &&
      rate.cacheReadMinor === undefined
    ) {
      diagnostics.push({ code: 'missing-cache-price', id: p.id });
      continue;
    }
    const d = BigInt(rate.tokensPerRate);
    const uncachedInput = delta(
      BigInt(p.before.input) - BigInt(p.before.cachedInput),
      BigInt(p.after.input) - BigInt(p.after.cachedInput),
      BigInt(rate.inputMinor),
      d,
    );
    const cachedInput = delta(
      BigInt(p.before.cachedInput),
      BigInt(p.after.cachedInput),
      BigInt(rate.cacheReadMinor ?? rate.inputMinor),
      d,
    );
    const output = delta(
      BigInt(p.before.output),
      BigInt(p.after.output),
      BigInt(rate.outputMinor),
      d,
    );
    comparisons.push({
      id: p.id,
      model: p.model,
      revision: p.revision,
      currency: rate.currency,
      denominator: rate.tokensPerRate,
      uncachedInput: serialize(uncachedInput),
      cachedInput: serialize(cachedInput),
      output: serialize(output),
      combined: serialize(add(add(uncachedInput, cachedInput), output)),
    });
  }
  const base = estimateTokenCosts({ rates: input.rates, projections: [] }, provenance);
  return {
    provenance: base.provenance,
    report: {
      kind: 'token-cache-rate-impact',
      version: TOKEN_CACHE_RATE_IMPACT_VERSION,
      evidenceLevel: 'static_tool',
      comparisons,
      diagnostics,
    },
  };
}
