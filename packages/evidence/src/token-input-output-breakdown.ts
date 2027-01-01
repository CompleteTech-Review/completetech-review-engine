import {
  estimateTokenCosts,
  type TOKEN_COST_ESTIMATOR_VERSION,
  type TokenCostProvenance,
  type TokenProjection,
  type TokenRate,
} from './token-cost-estimate.js';

/** Offline decomposition of exact signed token-cost deltas into exchange and volume. */
export const TOKEN_INPUT_OUTPUT_BREAKDOWN_VERSION = '1.0.0';

export interface TokenInputOutputBreakdownEstimate {
  readonly model: string;
  readonly revision: string;
  readonly currency: string;
  readonly denominator: string;
  readonly exchange: {
    readonly direction: 'output-for-input' | 'input-for-output' | 'none';
    readonly tokens: string;
    readonly minorNumerator: string;
  };
  readonly residual: {
    readonly inputTokens: string;
    readonly outputTokens: string;
    readonly minorNumerator: string;
  };
  /** Exchange plus residual, equal to the exact signed before/after cost delta. */
  readonly totalDeltaMinorNumerator: string;
}

export interface TokenInputOutputBreakdownResult {
  readonly provenance: TokenCostProvenance;
  readonly report: {
    readonly kind: 'token-input-output-breakdown';
    readonly version: typeof TOKEN_INPUT_OUTPUT_BREAKDOWN_VERSION;
    readonly estimatorVersion: typeof TOKEN_COST_ESTIMATOR_VERSION;
    readonly evidenceLevel: 'static_tool';
    readonly estimates: readonly TokenInputOutputBreakdownEstimate[];
    readonly diagnostics: readonly {
      readonly code: 'missing-price';
      readonly model: string;
      readonly revision: string;
    }[];
  };
}

function identity(model: string, revision: string): string {
  return JSON.stringify([model, revision]);
}

/**
 * Decomposes the exact signed delta from estimateTokenCosts. Opposite-direction
 * input/output changes are paired first; any unmatched deltas are residual volume.
 */
export function estimateTokenInputOutputBreakdown(
  input: { readonly rates: readonly TokenRate[]; readonly projections: readonly TokenProjection[] },
  provenance: TokenCostProvenance,
): TokenInputOutputBreakdownResult {
  const base = estimateTokenCosts(input, provenance);
  const rates = new Map(input.rates.map((rate) => [identity(rate.model, rate.revision), rate]));
  const estimates = base.report.estimates.map((estimate): TokenInputOutputBreakdownEstimate => {
    const projection = input.projections.find(
      (candidate) =>
        identity(candidate.model, candidate.revision) ===
        identity(estimate.model, estimate.revision),
    )!;
    const rate = rates.get(identity(estimate.model, estimate.revision))!;
    const inputDelta = BigInt(projection.after.input) - BigInt(projection.before.input);
    const outputDelta = BigInt(projection.after.output) - BigInt(projection.before.output);
    const inputRate = BigInt(rate.inputMinor);
    const outputRate = BigInt(rate.outputMinor);

    let direction: TokenInputOutputBreakdownEstimate['exchange']['direction'] = 'none';
    let exchanged = 0n;
    let exchangeNumerator = 0n;
    let residualInput = inputDelta;
    let residualOutput = outputDelta;

    if (inputDelta > 0n && outputDelta < 0n) {
      direction = 'output-for-input';
      exchanged = inputDelta < -outputDelta ? inputDelta : -outputDelta;
      exchangeNumerator = exchanged * (inputRate - outputRate);
      residualInput -= exchanged;
      residualOutput += exchanged;
    } else if (inputDelta < 0n && outputDelta > 0n) {
      direction = 'input-for-output';
      exchanged = -inputDelta < outputDelta ? -inputDelta : outputDelta;
      exchangeNumerator = exchanged * (outputRate - inputRate);
      residualInput += exchanged;
      residualOutput -= exchanged;
    }

    const residualNumerator = residualInput * inputRate + residualOutput * outputRate;
    const totalDelta = inputDelta * inputRate + outputDelta * outputRate;
    return {
      model: estimate.model,
      revision: estimate.revision,
      currency: estimate.currency,
      denominator: estimate.denominator,
      exchange: {
        direction,
        tokens: exchanged.toString(),
        minorNumerator: exchangeNumerator.toString(),
      },
      residual: {
        inputTokens: residualInput.toString(),
        outputTokens: residualOutput.toString(),
        minorNumerator: residualNumerator.toString(),
      },
      totalDeltaMinorNumerator: totalDelta.toString(),
    };
  });

  return {
    provenance: base.provenance,
    report: {
      kind: 'token-input-output-breakdown',
      version: TOKEN_INPUT_OUTPUT_BREAKDOWN_VERSION,
      estimatorVersion: base.report.estimatorVersion,
      evidenceLevel: base.report.evidenceLevel,
      estimates,
      diagnostics: base.report.diagnostics,
    },
  };
}
