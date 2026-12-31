import {
  estimateTokenCosts,
  TOKEN_COST_ESTIMATOR_VERSION,
  type TokenCostProvenance,
  type TokenProjection,
  type TokenRate,
} from './token-cost-estimate.js';

/** Offline exact cost bounds for caller-supplied workload call ranges. */
export const TOKEN_COST_VOLUME_ENVELOPE_VERSION = '1.0.0';
export const TOKEN_COST_VOLUME_ENVELOPE_MAX_ITEMS = 1000;
export const TOKEN_COST_VOLUME_ENVELOPE_MAX_DIGITS = 512;

export interface TokenCostVolumeItem extends TokenProjection {
  readonly itemId: string;
  readonly calls: { readonly min: string; readonly max: string };
}
export interface TokenCostVolumeFraction {
  readonly numerator: string;
  readonly denominator: string;
}
export interface TokenCostVolumeBound {
  readonly added: TokenCostVolumeFraction;
  readonly reduced: TokenCostVolumeFraction;
  /** Signed added minus reduced amount in minor currency units. */
  readonly net: TokenCostVolumeFraction;
}
export interface TokenCostVolumeCurrencyEnvelope {
  readonly currency: string;
  readonly itemCount: number;
  readonly lower: TokenCostVolumeBound;
  readonly upper: TokenCostVolumeBound;
}

type Fraction = { n: bigint; d: bigint };
const ZERO: Fraction = { n: 0n, d: 1n };
const MAX = 10n ** BigInt(TOKEN_COST_VOLUME_ENVELOPE_MAX_DIGITS) - 1n;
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
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y) [x, y] = [y, x % y];
  return x;
}
function bounded(n: bigint): void {
  if (n < -MAX || n > MAX) overflow();
}
function fraction(n: bigint, d: bigint): Fraction {
  bounded(n);
  bounded(d);
  if (d <= 0n) overflow();
  if (n === 0n) return ZERO;
  const g = gcd(n, d);
  return { n: n / g, d: d / g };
}
function add(a: Fraction, b: Fraction): Fraction {
  const g = gcd(a.d, b.d),
    as = b.d / g,
    bs = a.d / g;
  bounded(a.d * as);
  bounded(a.n * as);
  bounded(b.n * bs);
  return fraction(a.n * as + b.n * bs, a.d * as);
}
function serialize(f: Fraction): TokenCostVolumeFraction {
  return { numerator: f.n.toString(), denominator: f.d.toString() };
}
function scaled(n: bigint, calls: bigint, denominator: bigint): Fraction {
  bounded(n * calls);
  return fraction(n * calls, denominator);
}

/** Computes exact lower/upper per-currency deltas, keeping each item's sign independent. */
export function estimateTokenCostVolumeEnvelope(
  input: { readonly rates: readonly TokenRate[]; readonly items: readonly TokenCostVolumeItem[] },
  provenance: TokenCostProvenance,
) {
  if (
    !object(input) ||
    !Array.isArray(input.rates) ||
    !Array.isArray(input.items) ||
    input.items.length > TOKEN_COST_VOLUME_ENVELOPE_MAX_ITEMS ||
    input.rates.length > TOKEN_COST_VOLUME_ENVELOPE_MAX_ITEMS ||
    !object(provenance) ||
    !id(provenance.repository) ||
    !id(provenance.revision)
  )
    invalid();
  const seen = new Set<string>();
  for (let i = 0; i < input.items.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(input.items, i)) invalid();
    const item: unknown = input.items[i];
    if (
      !object(item) ||
      !id(item.itemId) ||
      seen.has(item.itemId) ||
      !object(item.calls) ||
      !integer(item.calls.min) ||
      !integer(item.calls.max) ||
      BigInt(item.calls.min) > BigInt(item.calls.max)
    )
      invalid();
    seen.add((item as TokenCostVolumeItem).itemId);
  }
  const baseline = estimateTokenCosts({ rates: input.rates, projections: [] }, provenance);
  const accum = new Map<
    string,
    { count: number; loA: Fraction; loR: Fraction; hiA: Fraction; hiR: Fraction }
  >();
  for (const item of [...input.items].sort((a, b) => cmp(a.itemId, b.itemId))) {
    const estimated = estimateTokenCosts({ rates: input.rates, projections: [item] }, provenance);
    const e = estimated.report.estimates[0];
    if (!e) continue;
    const minimum = BigInt(item.calls.min),
      maximum = BigInt(item.calls.max);
    const addedPer = BigInt(e.added.minorNumerator),
      reducedPer = BigInt(e.reduced.minorNumerator);
    const delta = addedPer - reducedPer;
    const lowCalls = delta < 0n ? maximum : minimum;
    const highCalls = delta < 0n ? minimum : maximum;
    const row = accum.get(e.currency) ?? { count: 0, loA: ZERO, loR: ZERO, hiA: ZERO, hiR: ZERO };
    row.count++;
    row.loA = add(row.loA, scaled(addedPer, lowCalls, BigInt(e.denominator)));
    row.loR = add(row.loR, scaled(reducedPer, lowCalls, BigInt(e.denominator)));
    row.hiA = add(row.hiA, scaled(addedPer, highCalls, BigInt(e.denominator)));
    row.hiR = add(row.hiR, scaled(reducedPer, highCalls, BigInt(e.denominator)));
    accum.set(e.currency, row);
  }
  const bound = (a: Fraction, r: Fraction): TokenCostVolumeBound => ({
    added: serialize(a),
    reduced: serialize(r),
    net: serialize(add(a, { n: -r.n, d: r.d })),
  });
  const envelopes: TokenCostVolumeCurrencyEnvelope[] = [...accum]
    .sort(([a], [b]) => cmp(a, b))
    .map(([currency, v]) => ({
      currency,
      itemCount: v.count,
      lower: bound(v.loA, v.loR),
      upper: bound(v.hiA, v.hiR),
    }));
  const diagnostics = [...input.items]
    .sort((a, b) => cmp(a.itemId, b.itemId))
    .flatMap((item) =>
      estimateTokenCosts(
        { rates: input.rates, projections: [item] },
        provenance,
      ).report.diagnostics.map((d) => ({ code: d.code, model: d.model, revision: d.revision })),
    );
  return {
    provenance: baseline.provenance,
    report: {
      kind: 'token-cost-volume-envelope' as const,
      version: TOKEN_COST_VOLUME_ENVELOPE_VERSION,
      estimatorVersion: TOKEN_COST_ESTIMATOR_VERSION,
      evidenceLevel: 'static_tool' as const,
      coverage: diagnostics.length ? ('partial' as const) : ('complete' as const),
      partial: diagnostics.length > 0,
      itemCount: input.items.length,
      pricedItemCount: [...accum.values()].reduce((sum, row) => sum + row.count, 0),
      diagnostics,
      currencies: envelopes,
    },
  };
}
