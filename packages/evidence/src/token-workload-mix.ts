import {
  estimateTokenCosts,
  TOKEN_COST_ESTIMATOR_VERSION,
  type TokenCostProvenance,
  type TokenProjection,
  type TokenRate,
} from './token-cost-estimate.js';

/** Offline call-volume and per-call token projection layered on estimateTokenCosts. */
export const TOKEN_WORKLOAD_MIX_VERSION = '1.0.0';

export interface TokenWorkload {
  readonly workloadId: string;
  readonly model: string;
  readonly revision: string;
  readonly beforeCalls: string;
  readonly afterCalls: string;
  readonly beforePerCall: { readonly input: string; readonly output: string };
  readonly afterPerCall: { readonly input: string; readonly output: string };
}

export interface TokenWorkloadMixResult {
  readonly provenance: TokenCostProvenance;
  readonly report: {
    readonly kind: 'token-workload-mix';
    readonly version: typeof TOKEN_WORKLOAD_MIX_VERSION;
    readonly estimatorVersion: typeof TOKEN_COST_ESTIMATOR_VERSION;
    readonly evidenceLevel: 'static_tool';
    readonly estimates: readonly {
      readonly model: string;
      readonly revision: string;
      readonly currency: string;
      readonly denominator: string;
      readonly added: {
        readonly inputTokens: string;
        readonly outputTokens: string;
        readonly minorNumerator: string;
      };
      readonly reduced: {
        readonly inputTokens: string;
        readonly outputTokens: string;
        readonly minorNumerator: string;
      };
    }[];
    readonly diagnostics: readonly {
      readonly code: 'missing-price';
      readonly model: string;
      readonly revision: string;
    }[];
  };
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

function addBounded(current: bigint, next: bigint): bigint {
  const sum = current + next;
  if (sum.toString().length > 30) invalid();
  return sum;
}

/**
 * Multiplies caller-supplied call counts by per-call token counts, aggregates
 * each exact model/revision, then delegates price handling and cost arithmetic
 * to estimateTokenCosts. This is a projection, not measured usage or billing.
 */
export function projectTokenWorkloadMix(
  input: { readonly rates: readonly TokenRate[]; readonly workloads: readonly TokenWorkload[] },
  provenance: TokenCostProvenance,
): TokenWorkloadMixResult {
  if (
    !object(input) ||
    !Array.isArray(input.rates) ||
    !Array.isArray(input.workloads) ||
    input.rates.length > LIMIT ||
    input.workloads.length > LIMIT
  ) {
    invalid();
  }

  // Reuse the estimator's validation and canonical provenance handling even for an empty mix.
  const validated = estimateTokenCosts({ rates: input.rates, projections: [] }, provenance);
  const seen = new Set<string>();
  const grouped = new Map<
    string,
    {
      model: string;
      revision: string;
      beforeInput: bigint;
      beforeOutput: bigint;
      afterInput: bigint;
      afterOutput: bigint;
    }
  >();

  for (let i = 0; i < input.workloads.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(input.workloads, i)) invalid();
    const value: unknown = input.workloads[i];
    if (
      !object(value) ||
      !identifier(value.workloadId) ||
      !identifier(value.model) ||
      !identifier(value.revision) ||
      !integer(value.beforeCalls) ||
      !integer(value.afterCalls) ||
      !object(value.beforePerCall) ||
      !object(value.afterPerCall) ||
      !integer(value.beforePerCall.input) ||
      !integer(value.beforePerCall.output) ||
      !integer(value.afterPerCall.input) ||
      !integer(value.afterPerCall.output)
    ) {
      invalid();
    }

    const workload = value as unknown as TokenWorkload;
    if (seen.has(workload.workloadId)) invalid();
    seen.add(workload.workloadId);
    const id = JSON.stringify([workload.model, workload.revision]);
    const current = grouped.get(id) ?? {
      model: workload.model,
      revision: workload.revision,
      beforeInput: 0n,
      beforeOutput: 0n,
      afterInput: 0n,
      afterOutput: 0n,
    };
    const beforeCalls = BigInt(workload.beforeCalls);
    const afterCalls = BigInt(workload.afterCalls);
    const beforeInput = beforeCalls * BigInt(workload.beforePerCall.input);
    const beforeOutput = beforeCalls * BigInt(workload.beforePerCall.output);
    const afterInput = afterCalls * BigInt(workload.afterPerCall.input);
    const afterOutput = afterCalls * BigInt(workload.afterPerCall.output);
    if ([beforeInput, beforeOutput, afterInput, afterOutput].some((n) => n.toString().length > 30))
      invalid();

    current.beforeInput = addBounded(current.beforeInput, beforeInput);
    current.beforeOutput = addBounded(current.beforeOutput, beforeOutput);
    current.afterInput = addBounded(current.afterInput, afterInput);
    current.afterOutput = addBounded(current.afterOutput, afterOutput);
    grouped.set(id, current);
  }

  const projections: TokenProjection[] = [...grouped.values()].map((group) => ({
    model: group.model,
    revision: group.revision,
    before: { input: group.beforeInput.toString(), output: group.beforeOutput.toString() },
    after: { input: group.afterInput.toString(), output: group.afterOutput.toString() },
  }));
  const estimated = estimateTokenCosts({ rates: input.rates, projections }, provenance);

  return {
    provenance: validated.provenance,
    report: {
      kind: 'token-workload-mix' as const,
      version: TOKEN_WORKLOAD_MIX_VERSION,
      estimatorVersion: TOKEN_COST_ESTIMATOR_VERSION,
      evidenceLevel: estimated.report.evidenceLevel,
      estimates: estimated.report.estimates,
      diagnostics: estimated.report.diagnostics,
    },
  };
}
