import {
  estimateTokenCosts,
  type TokenCostProvenance,
  type TokenRate,
} from './token-cost-estimate.js';

/** Offline output reduction thresholds for caller supplied input token growth. */
export const TOKEN_COST_NEUTRAL_THRESHOLD_VERSION = '1.0.0';

export interface TokenCostNeutralThresholdInput {
  readonly id: string;
  readonly model: string;
  readonly revision: string;
  readonly inputTokensAdded: string;
  readonly outputTokensAvailable: string;
}

export interface TokenCostNeutralThresholdResult {
  readonly id: string;
  readonly model: string;
  readonly revision: string;
  readonly currency: string;
  readonly inputTokensAdded: string;
  readonly outputTokensAvailable: string;
  readonly outputTokensRequired: string | null;
  readonly fits: boolean;
  readonly outcome: 'no-input-growth' | 'free-input-growth' | 'threshold' | 'zero-output-rate';
}

/**
 * Finds the minimum whole output tokens whose saved cost offsets added input cost.
 * Prices are pinned by the supplied model/revision rates and are never fetched.
 */
export function estimateTokenCostsNeutralThreshold(
  input: {
    readonly rates: readonly TokenRate[];
    readonly comparisons: readonly TokenCostNeutralThresholdInput[];
  },
  provenance: TokenCostProvenance,
): {
  readonly provenance: TokenCostProvenance;
  readonly report: {
    readonly kind: 'token-cost-neutral-threshold';
    readonly version: typeof TOKEN_COST_NEUTRAL_THRESHOLD_VERSION;
    readonly evidenceLevel: 'static_tool';
    readonly comparisons: readonly TokenCostNeutralThresholdResult[];
    readonly diagnostics: readonly {
      readonly code: 'missing-price';
      readonly id: string;
      readonly model: string;
      readonly revision: string;
    }[];
  };
} {
  if (
    !input ||
    typeof input !== 'object' ||
    !Array.isArray(input.rates) ||
    !Array.isArray(input.comparisons) ||
    input.comparisons.length > 1000
  )
    throw new Error('invalid normalized input');

  const seen = new Set<string>();
  const normalized: TokenCostNeutralThresholdInput[] = [];
  for (let index = 0; index < input.comparisons.length; index++) {
    if (!Object.prototype.hasOwnProperty.call(input.comparisons, index))
      throw new Error('invalid normalized input');
    const item: unknown = input.comparisons[index];
    if (!item || typeof item !== 'object' || Array.isArray(item))
      throw new Error('invalid normalized input');
    const record = item as Record<string, unknown>;
    if (
      typeof record.id !== 'string' ||
      !/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(record.id) ||
      typeof record.model !== 'string' ||
      !/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(record.model) ||
      typeof record.revision !== 'string' ||
      !/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(record.revision) ||
      typeof record.inputTokensAdded !== 'string' ||
      !/^(?:0|[1-9][0-9]{0,29})$/.test(record.inputTokensAdded) ||
      typeof record.outputTokensAvailable !== 'string' ||
      !/^(?:0|[1-9][0-9]{0,29})$/.test(record.outputTokensAvailable)
    )
      throw new Error('invalid normalized input');
    const identity = JSON.stringify([record.id]);
    if (seen.has(identity)) throw new Error('invalid normalized input');
    seen.add(identity);
    normalized.push({
      id: record.id,
      model: record.model,
      revision: record.revision,
      inputTokensAdded: record.inputTokensAdded,
      outputTokensAvailable: record.outputTokensAvailable,
    });
  }

  const base = estimateTokenCosts({ rates: input.rates, projections: [] }, provenance);
  const projections = new Map<string, TokenCostNeutralThresholdInput>();
  for (const item of normalized) {
    if (item.inputTokensAdded !== '0') {
      const identity = JSON.stringify([item.model, item.revision]);
      if (!projections.has(identity)) projections.set(identity, item);
    }
  }
  const priced = estimateTokenCosts(
    {
      rates: input.rates,
      projections: [...projections.values()].map((item) => ({
        model: item.model,
        revision: item.revision,
        before: { input: '0', output: '0' },
        after: { input: item.inputTokensAdded, output: '0' },
      })),
    },
    provenance,
  );
  const rates = new Map(
    input.rates.map((rate) => [JSON.stringify([rate.model, rate.revision]), rate]),
  );
  const missingIds = new Set(
    priced.report.diagnostics.map((item) => JSON.stringify([item.model, item.revision])),
  );
  const comparisons: TokenCostNeutralThresholdResult[] = [];
  const diagnostics: { code: 'missing-price'; id: string; model: string; revision: string }[] = [];

  for (const item of normalized) {
    const rate = rates.get(JSON.stringify([item.model, item.revision]));
    if (!rate) {
      if (missingIds.has(JSON.stringify([item.model, item.revision])))
        diagnostics.push({
          code: 'missing-price',
          id: item.id,
          model: item.model,
          revision: item.revision,
        });
      continue;
    }
    const growth = BigInt(item.inputTokensAdded);
    const allowance = BigInt(item.outputTokensAvailable);
    const inputMinor = BigInt(rate.inputMinor);
    const outputMinor = BigInt(rate.outputMinor);
    let outcome: TokenCostNeutralThresholdResult['outcome'];
    let required: bigint | null;
    if (growth === 0n) {
      outcome = 'no-input-growth';
      required = 0n;
    } else if (inputMinor === 0n) {
      outcome = 'free-input-growth';
      required = 0n;
    } else if (outputMinor === 0n) {
      outcome = 'zero-output-rate';
      required = null;
    } else {
      outcome = 'threshold';
      const costNumerator = growth * inputMinor;
      required = (costNumerator + outputMinor - 1n) / outputMinor;
    }
    comparisons.push({
      id: item.id,
      model: item.model,
      revision: item.revision,
      currency: rate.currency,
      inputTokensAdded: item.inputTokensAdded,
      outputTokensAvailable: item.outputTokensAvailable,
      outputTokensRequired: required?.toString() ?? null,
      fits: required !== null && required <= allowance,
      outcome,
    });
  }

  comparisons.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  diagnostics.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    provenance: { repository: base.provenance.repository, revision: base.provenance.revision },
    report: {
      kind: 'token-cost-neutral-threshold',
      version: TOKEN_COST_NEUTRAL_THRESHOLD_VERSION,
      evidenceLevel: 'static_tool',
      comparisons,
      diagnostics,
    },
  };
}
