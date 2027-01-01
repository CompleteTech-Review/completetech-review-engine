import {
  type TokenCostProvenance,
  type TokenProjection,
  type TokenRate,
} from './token-cost-estimate.js';
import {
  estimateTokenTotals,
  type ExactFraction,
  type TokenEstimateTotalsReport,
} from './token-estimate-totals.js';

export const TOKEN_ESTIMATE_BREAKDOWN_VERSION = '1.0.0';
export const TOKEN_ESTIMATE_BREAKDOWN_MAX_ITEMS = 1000;
const MAX_DIGITS = 512;
const MAX_VALUE = 10n ** BigInt(MAX_DIGITS) - 1n;

export interface TokenStageObservation {
  readonly stage: string;
  readonly observationId: string;
  readonly projection: TokenProjection;
}

export interface TokenEstimateStageSummary {
  readonly stage: string;
  readonly report: TokenEstimateTotalsReport;
}

export interface TokenEstimateGrossTotal {
  readonly currency: string;
  readonly added: ExactFraction;
  readonly reduced: ExactFraction;
}

export interface TokenEstimateBreakdownResult {
  readonly provenance: TokenCostProvenance;
  readonly report: {
    readonly kind: 'token-estimate-breakdown';
    readonly breakdownVersion: typeof TOKEN_ESTIMATE_BREAKDOWN_VERSION;
    readonly evidenceLevel: 'static_tool';
    readonly stages: readonly TokenEstimateStageSummary[];
    readonly grossByCurrency: readonly TokenEstimateGrossTotal[];
  };
}

interface Fraction {
  readonly numerator: bigint;
  readonly denominator: bigint;
}

const ZERO: Fraction = { numerator: 0n, denominator: 1n };
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const arithmeticLimitExceeded = (): never => {
  throw new Error('arithmetic limit exceeded');
};
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}
function canonicalCount(value: unknown): value is string {
  return typeof value === 'string' && /^(?:0|[1-9][0-9]{0,29})$/.test(value);
}
function gcd(a: bigint, b: bigint): bigint {
  let x = a;
  let y = b;
  while (y !== 0n) [x, y] = [y, x % y];
  return x;
}
function add(left: Fraction, right: Fraction): Fraction {
  const common = gcd(left.denominator, right.denominator);
  const leftScale = right.denominator / common;
  const rightScale = left.denominator / common;
  if (left.denominator > MAX_VALUE / leftScale) arithmeticLimitExceeded();
  if (left.numerator > MAX_VALUE / leftScale) arithmeticLimitExceeded();
  if (right.numerator > MAX_VALUE / rightScale) arithmeticLimitExceeded();
  const denominator = left.denominator * leftScale;
  const scaledLeft = left.numerator * leftScale;
  const scaledRight = right.numerator * rightScale;
  if (scaledLeft > MAX_VALUE - scaledRight) arithmeticLimitExceeded();
  const numerator = scaledLeft + scaledRight;
  const factor = gcd(numerator, denominator);
  return factor === 0n
    ? ZERO
    : { numerator: numerator / factor, denominator: denominator / factor };
}
function parseFraction(value: ExactFraction): Fraction {
  return { numerator: BigInt(value.numerator), denominator: BigInt(value.denominator) };
}
function serialize(value: Fraction): ExactFraction {
  return { numerator: value.numerator.toString(), denominator: value.denominator.toString() };
}
function projectionKey(projection: TokenProjection): string {
  return JSON.stringify([projection.model, projection.revision]);
}

/** Attributes offline token projections to stages and reconciles gross totals before netting. */
export function estimateTokenBreakdown(
  input: {
    readonly rates: readonly TokenRate[];
    readonly observations: readonly TokenStageObservation[];
  },
  provenance: TokenCostProvenance,
): TokenEstimateBreakdownResult {
  if (
    !object(input) ||
    !Array.isArray(input.rates) ||
    !Array.isArray(input.observations) ||
    input.observations.length > TOKEN_ESTIMATE_BREAKDOWN_MAX_ITEMS
  )
    invalid();

  // Validate rates and provenance even when there are no observations.
  estimateTokenTotals({ rates: input.rates, projections: [] }, provenance);

  const observationIds = new Set<string>();
  const byStage = new Map<string, Map<string, TokenProjection>>();
  for (const raw of input.observations) {
    if (
      !object(raw) ||
      !identifier(raw.stage) ||
      !identifier(raw.observationId) ||
      !object(raw.projection)
    )
      invalid();
    const candidate = raw.projection;
    if (
      !identifier(candidate.model) ||
      !identifier(candidate.revision) ||
      !object(candidate.before) ||
      !object(candidate.after) ||
      !canonicalCount(candidate.before.input) ||
      !canonicalCount(candidate.before.output) ||
      !canonicalCount(candidate.after.input) ||
      !canonicalCount(candidate.after.output)
    )
      invalid();
    if (observationIds.has(raw.observationId)) invalid();
    observationIds.add(raw.observationId);
    const projection = raw.projection as unknown as TokenProjection;
    const stage = byStage.get(raw.stage) ?? new Map<string, TokenProjection>();
    const key = projectionKey(projection);
    const previous = stage.get(key);
    if (!previous) {
      stage.set(key, projection);
    } else {
      const values = [
        BigInt(previous.before.input) + BigInt(projection.before.input),
        BigInt(previous.before.output) + BigInt(projection.before.output),
        BigInt(previous.after.input) + BigInt(projection.after.input),
        BigInt(previous.after.output) + BigInt(projection.after.output),
      ];
      if (values.some((value) => value > 10n ** 30n - 1n)) invalid();
      stage.set(key, {
        model: previous.model,
        revision: previous.revision,
        before: { input: values[0]!.toString(), output: values[1]!.toString() },
        after: { input: values[2]!.toString(), output: values[3]!.toString() },
      });
    }
    byStage.set(raw.stage, stage);
  }

  const stages: TokenEstimateStageSummary[] = [...byStage.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([stage, projections]) => ({
      stage,
      report: estimateTokenTotals(
        { rates: input.rates, projections: [...projections.values()] },
        provenance,
      ).report,
    }));

  const gross = new Map<string, { added: Fraction; reduced: Fraction }>();
  for (const { report } of stages) {
    for (const total of report.totals) {
      const current = gross.get(total.currency) ?? { added: ZERO, reduced: ZERO };
      current.added = add(current.added, parseFraction(total.added));
      current.reduced = add(current.reduced, parseFraction(total.reduced));
      gross.set(total.currency, current);
    }
  }
  const grossByCurrency = [...gross.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([currency, total]) => ({
      currency,
      added: serialize(total.added),
      reduced: serialize(total.reduced),
    }));

  return {
    provenance: { repository: provenance.repository, revision: provenance.revision },
    report: {
      kind: 'token-estimate-breakdown',
      breakdownVersion: TOKEN_ESTIMATE_BREAKDOWN_VERSION,
      evidenceLevel: 'static_tool',
      stages,
      grossByCurrency,
    },
  };
}
