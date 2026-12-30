import {
  estimateTokenCosts,
  TOKEN_COST_ESTIMATOR_VERSION,
  type TokenCostProvenance,
  type TokenProjection,
  type TokenRate,
} from './token-cost-estimate.js';

/** Offline prompt revision cost comparison layered on estimateTokenCosts for ModelGuard. */
export const MODEL_PROMPT_COST_DELTA_VERSION = '1.0.0';

export interface ModelPromptCostPair {
  readonly promptId: string;
  readonly beforeRevision: string;
  readonly afterRevision: string;
  readonly model: string;
  readonly pricingRevision: string;
  readonly before: { readonly input: string; readonly output: string };
  readonly after: { readonly input: string; readonly output: string };
}

export interface ModelPromptCostSide {
  readonly inputTokens: string;
  readonly outputTokens: string;
  readonly minorNumerator: string;
}

export type ModelPromptCostDirection = 'growth' | 'reduction' | 'mixed' | 'no-change';

export interface ModelPromptCostEstimate {
  readonly promptId: string;
  readonly beforeRevision: string;
  readonly afterRevision: string;
  readonly model: string;
  readonly pricingRevision: string;
  readonly currency: string;
  readonly denominator: string;
  readonly direction: ModelPromptCostDirection;
  readonly added: ModelPromptCostSide;
  readonly reduced: ModelPromptCostSide;
  readonly evidenceLevel: 'model_inferred';
}

export interface ModelPromptCostDiagnostic {
  readonly code: 'missing-price';
  readonly promptId: string;
  readonly beforeRevision: string;
  readonly afterRevision: string;
  readonly model: string;
  readonly pricingRevision: string;
  readonly evidenceLevel: 'model_inferred';
}

export interface ModelPromptCostDeltaResult {
  readonly provenance: TokenCostProvenance;
  readonly report: {
    readonly kind: 'model-prompt-cost-delta';
    readonly version: typeof MODEL_PROMPT_COST_DELTA_VERSION;
    readonly estimatorVersion: typeof TOKEN_COST_ESTIMATOR_VERSION;
    readonly estimatorEvidenceLevel: 'static_tool';
    readonly evidenceLevel: 'model_inferred';
    readonly comparisons: readonly ModelPromptCostEstimate[];
    readonly diagnostics: readonly ModelPromptCostDiagnostic[];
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

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function classifyDirection(
  added: ModelPromptCostSide,
  reduced: ModelPromptCostSide,
): ModelPromptCostDirection {
  const hasAdded = added.inputTokens !== '0' || added.outputTokens !== '0';
  const hasReduced = reduced.inputTokens !== '0' || reduced.outputTokens !== '0';
  if (hasAdded && hasReduced) return 'mixed';
  if (hasAdded) return 'growth';
  if (hasReduced) return 'reduction';
  return 'no-change';
}

/**
 * Compares caller-supplied token counts across prompt revision pairs by reusing
 * estimateTokenCosts. Prompt bodies and variable values are never read or copied.
 * Each promptId must appear once with a unique binding to its exact model and
 * pricingRevision. ModelGuard conclusions remain capped at model_inferred.
 */
export function compareModelPromptCosts(
  input: {
    readonly rates: readonly TokenRate[];
    readonly prompts: readonly ModelPromptCostPair[];
  },
  provenance: TokenCostProvenance,
): ModelPromptCostDeltaResult {
  if (
    !object(input) ||
    !Array.isArray(input.rates) ||
    !Array.isArray(input.prompts) ||
    input.rates.length > LIMIT ||
    input.prompts.length > LIMIT
  ) {
    invalid();
  }

  for (let i = 0; i < input.rates.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(input.rates, i)) {
      invalid();
    }
  }

  const seenPromptIds = new Set<string>();
  const validatedPrompts: ModelPromptCostPair[] = [];

  for (let i = 0; i < input.prompts.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(input.prompts, i)) {
      invalid();
    }
    const pair: unknown = input.prompts[i];
    if (
      !object(pair) ||
      !identifier(pair.promptId) ||
      !identifier(pair.beforeRevision) ||
      !identifier(pair.afterRevision) ||
      !identifier(pair.model) ||
      !identifier(pair.pricingRevision) ||
      !object(pair.before) ||
      !object(pair.after) ||
      !integer(pair.before.input) ||
      !integer(pair.before.output) ||
      !integer(pair.after.input) ||
      !integer(pair.after.output)
    ) {
      invalid();
    }
    const record = pair as unknown as ModelPromptCostPair;
    if (seenPromptIds.has(record.promptId)) {
      invalid();
    }
    seenPromptIds.add(record.promptId);
    validatedPrompts.push({
      promptId: record.promptId,
      beforeRevision: record.beforeRevision,
      afterRevision: record.afterRevision,
      model: record.model,
      pricingRevision: record.pricingRevision,
      before: { input: record.before.input, output: record.before.output },
      after: { input: record.after.input, output: record.after.output },
    });
  }

  validatedPrompts.sort((a, b) => compareStrings(a.promptId, b.promptId));

  // Always validate rates and provenance through estimateTokenCosts even when prompts is empty.
  const emptyCheck = estimateTokenCosts({ rates: input.rates, projections: [] }, provenance);

  const comparisons: ModelPromptCostEstimate[] = [];
  const diagnostics: ModelPromptCostDiagnostic[] = [];

  for (const pair of validatedPrompts) {
    const projection: TokenProjection = {
      model: pair.model,
      revision: pair.pricingRevision,
      before: pair.before,
      after: pair.after,
    };
    const result = estimateTokenCosts(
      { rates: input.rates, projections: [projection] },
      provenance,
    );

    for (const estimate of result.report.estimates) {
      comparisons.push({
        promptId: pair.promptId,
        beforeRevision: pair.beforeRevision,
        afterRevision: pair.afterRevision,
        model: estimate.model,
        pricingRevision: estimate.revision,
        currency: estimate.currency,
        denominator: estimate.denominator,
        direction: classifyDirection(estimate.added, estimate.reduced),
        added: {
          inputTokens: estimate.added.inputTokens,
          outputTokens: estimate.added.outputTokens,
          minorNumerator: estimate.added.minorNumerator,
        },
        reduced: {
          inputTokens: estimate.reduced.inputTokens,
          outputTokens: estimate.reduced.outputTokens,
          minorNumerator: estimate.reduced.minorNumerator,
        },
        evidenceLevel: 'model_inferred',
      });
    }

    for (const diagnostic of result.report.diagnostics) {
      diagnostics.push({
        code: diagnostic.code,
        promptId: pair.promptId,
        beforeRevision: pair.beforeRevision,
        afterRevision: pair.afterRevision,
        model: diagnostic.model,
        pricingRevision: diagnostic.revision,
        evidenceLevel: 'model_inferred',
      });
    }
  }

  return {
    provenance: emptyCheck.provenance,
    report: {
      kind: 'model-prompt-cost-delta',
      version: MODEL_PROMPT_COST_DELTA_VERSION,
      estimatorVersion: TOKEN_COST_ESTIMATOR_VERSION,
      estimatorEvidenceLevel: emptyCheck.report.evidenceLevel,
      evidenceLevel: 'model_inferred',
      comparisons,
      diagnostics,
    },
  };
}
