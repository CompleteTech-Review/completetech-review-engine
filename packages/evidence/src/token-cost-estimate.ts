/** Offline arithmetic over caller-supplied projections and revision-specific prices. */
export const TOKEN_COST_ESTIMATOR_VERSION = '1.0.0';

export interface TokenRate {
  readonly model: string;
  readonly revision: string;
  readonly currency: string;
  /** Nonzero token denominator for both minor-unit rate numerators. */
  readonly tokensPerRate: string;
  readonly inputMinor: string;
  readonly outputMinor: string;
}
export interface TokenProjection {
  readonly model: string;
  readonly revision: string;
  readonly before: { readonly input: string; readonly output: string };
  readonly after: { readonly input: string; readonly output: string };
}
export interface TokenCostProvenance {
  readonly repository: string;
  readonly revision: string;
}
interface CostSide {
  readonly inputTokens: string;
  readonly outputTokens: string;
  readonly minorNumerator: string;
}
interface Estimate {
  readonly model: string;
  readonly revision: string;
  readonly currency: string;
  readonly denominator: string;
  readonly added: CostSide;
  readonly reduced: CostSide;
}
interface Diagnostic {
  readonly code: 'missing-price';
  readonly model: string;
  readonly revision: string;
}

const LIMIT = 1000;
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}
function integer(value: unknown): value is string {
  return typeof value === 'string' && /^(?:0|[1-9][0-9]{0,29})$/.test(value);
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function key(model: string, revision: string): string {
  return JSON.stringify([model, revision]);
}

/** Provenance is caller-supplied context, not authentication or a pricing source. */
export function estimateTokenCosts(
  input: { readonly rates: readonly TokenRate[]; readonly projections: readonly TokenProjection[] },
  provenance: TokenCostProvenance,
): {
  readonly provenance: TokenCostProvenance;
  readonly report: {
    readonly kind: 'token-cost-estimate';
    readonly estimatorVersion: typeof TOKEN_COST_ESTIMATOR_VERSION;
    readonly evidenceLevel: 'static_tool';
    readonly estimates: readonly Estimate[];
    readonly diagnostics: readonly Diagnostic[];
  };
} {
  if (
    !object(input) ||
    !Array.isArray(input.rates) ||
    !Array.isArray(input.projections) ||
    input.rates.length > LIMIT ||
    input.projections.length > LIMIT ||
    !object(provenance) ||
    !identifier(provenance.repository) ||
    !identifier(provenance.revision)
  )
    invalid();
  const rates = new Map<string, TokenRate>();
  for (const rate of input.rates) {
    if (
      !object(rate) ||
      !identifier(rate.model) ||
      !identifier(rate.revision) ||
      typeof rate.currency !== 'string' ||
      !/^[A-Z]{3}$/.test(rate.currency) ||
      !integer(rate.tokensPerRate) ||
      rate.tokensPerRate === '0' ||
      !integer(rate.inputMinor) ||
      !integer(rate.outputMinor)
    )
      invalid();
    const id = key(rate.model, rate.revision);
    if (rates.has(id)) invalid();
    rates.set(id, rate as unknown as TokenRate);
  }
  const projections = new Map<string, TokenProjection>();
  for (const projection of input.projections) {
    if (
      !object(projection) ||
      !identifier(projection.model) ||
      !identifier(projection.revision) ||
      !object(projection.before) ||
      !object(projection.after) ||
      !integer(projection.before.input) ||
      !integer(projection.before.output) ||
      !integer(projection.after.input) ||
      !integer(projection.after.output)
    )
      invalid();
    const id = key(projection.model, projection.revision);
    if (projections.has(id)) invalid();
    projections.set(id, projection as unknown as TokenProjection);
  }
  const estimates: Estimate[] = [];
  const diagnostics: Diagnostic[] = [];
  for (const [id, projection] of [...projections].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    const inputDelta = BigInt(projection.after.input) - BigInt(projection.before.input);
    const outputDelta = BigInt(projection.after.output) - BigInt(projection.before.output);
    const rate = rates.get(id);
    if (!rate) {
      if (inputDelta !== 0n || outputDelta !== 0n)
        diagnostics.push({
          code: 'missing-price',
          model: projection.model,
          revision: projection.revision,
        });
      continue;
    }
    const side = (inputTokens: bigint, outputTokens: bigint): CostSide => ({
      inputTokens: inputTokens.toString(),
      outputTokens: outputTokens.toString(),
      minorNumerator: (
        inputTokens * BigInt(rate.inputMinor) +
        outputTokens * BigInt(rate.outputMinor)
      ).toString(),
    });
    estimates.push({
      model: projection.model,
      revision: projection.revision,
      currency: rate.currency,
      denominator: rate.tokensPerRate,
      added: side(inputDelta > 0n ? inputDelta : 0n, outputDelta > 0n ? outputDelta : 0n),
      reduced: side(inputDelta < 0n ? -inputDelta : 0n, outputDelta < 0n ? -outputDelta : 0n),
    });
  }
  return {
    provenance: { repository: provenance.repository, revision: provenance.revision },
    report: {
      kind: 'token-cost-estimate',
      estimatorVersion: TOKEN_COST_ESTIMATOR_VERSION,
      evidenceLevel: 'static_tool',
      estimates,
      diagnostics,
    },
  };
}
