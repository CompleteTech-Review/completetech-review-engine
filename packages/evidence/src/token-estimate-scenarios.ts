import {
  estimateTokenTotals,
  TOKEN_ESTIMATE_TOTALS_VERSION,
  type TokenEstimateTotalsResult,
} from './token-estimate-totals.js';
import {
  TOKEN_COST_ESTIMATOR_VERSION,
  type TokenCostProvenance,
  type TokenProjection,
  type TokenRate,
} from './token-cost-estimate.js';

export const TOKEN_ESTIMATE_SCENARIOS_VERSION = '1.0.0';

export interface TokenEstimateScenarioInput {
  readonly revision: string;
  readonly rates: readonly TokenRate[];
}

export interface TokenEstimateScenariosInput {
  readonly workloadId: string;
  readonly projections: readonly TokenProjection[];
  readonly scenarios: readonly [TokenEstimateScenarioInput, TokenEstimateScenarioInput];
}

export interface TokenEstimateScenarioReport {
  readonly revision: string;
  readonly totals: TokenEstimateTotalsResult['report'];
}

export interface TokenEstimateScenarioDiagnostic {
  readonly code: 'missing-price' | 'currency-mismatch';
  readonly model: string;
  readonly revisions: readonly [string, string];
}

export interface TokenEstimateScenariosResult {
  readonly provenance: TokenCostProvenance;
  readonly report: {
    readonly kind: 'token-estimate-scenarios';
    readonly scenariosVersion: typeof TOKEN_ESTIMATE_SCENARIOS_VERSION;
    readonly totalsVersion: typeof TOKEN_ESTIMATE_TOTALS_VERSION;
    readonly estimatorVersion: typeof TOKEN_COST_ESTIMATOR_VERSION;
    readonly evidenceLevel: 'static_tool';
    readonly workloadId: string;
    readonly coverage: 'complete' | 'partial';
    readonly partial: boolean;
    readonly scenarios: readonly [TokenEstimateScenarioReport, TokenEstimateScenarioReport];
    readonly diagnostics: readonly TokenEstimateScenarioDiagnostic[];
  };
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);

/** Compares two explicit rate revisions against the same caller-projected workload. */
export function estimateTokenScenarios(
  input: TokenEstimateScenariosInput,
  provenance: TokenCostProvenance,
): TokenEstimateScenariosResult {
  if (
    input === null ||
    typeof input !== 'object' ||
    !identifier(input.workloadId) ||
    !Array.isArray(input.projections) ||
    !Array.isArray(input.scenarios) ||
    input.scenarios.length !== 2 ||
    !provenance ||
    typeof provenance !== 'object' ||
    !identifier(provenance.repository) ||
    !identifier(provenance.revision)
  )
    invalid();

  const [first, second] = input.scenarios;
  if (
    !first ||
    !second ||
    !identifier(first.revision) ||
    !identifier(second.revision) ||
    first.revision === second.revision
  )
    invalid();
  const models = new Set<string>();
  for (const projection of input.projections) {
    if (
      !projection ||
      typeof projection !== 'object' ||
      !identifier(projection.model) ||
      models.has(projection.model)
    )
      invalid();
    models.add(projection.model);
  }
  for (const scenario of [first, second]) {
    if (!Array.isArray(scenario.rates)) invalid();
    const seen = new Set<string>();
    for (const rate of scenario.rates) {
      if (
        !rate ||
        typeof rate !== 'object' ||
        rate.revision !== scenario.revision ||
        !models.has(rate.model) ||
        seen.has(rate.model)
      )
        invalid();
      seen.add(rate.model);
    }
  }

  const reports = [first, second].map((scenario) => {
    const projections = input.projections.map((projection) => ({
      ...projection,
      revision: scenario.revision,
    }));
    return estimateTokenTotals({ rates: scenario.rates, projections }, provenance);
  }) as [TokenEstimateTotalsResult, TokenEstimateTotalsResult];
  const byModel = reports.map(
    (result) => new Map(result.report.diagnostics.map((d) => [d.model, d])),
  );
  const rateCurrencies = [first, second].map(
    (scenario) => new Map(scenario.rates.map((rate) => [rate.model, rate.currency])),
  );
  const diagnostics: TokenEstimateScenarioDiagnostic[] = [];
  for (const model of [...models].sort()) {
    const missing = byModel.map((map) => map.has(model));
    if (missing[0] || missing[1]) {
      diagnostics.push({
        code: 'missing-price',
        model,
        revisions: [first.revision, second.revision],
      });
      continue;
    }
    const left = rateCurrencies[0]!.get(model);
    const right = rateCurrencies[1]!.get(model);
    if (left !== right)
      diagnostics.push({
        code: 'currency-mismatch',
        model,
        revisions: [first.revision, second.revision],
      });
  }
  const partial = diagnostics.length > 0;
  return {
    provenance: { repository: provenance.repository, revision: provenance.revision },
    report: {
      kind: 'token-estimate-scenarios',
      scenariosVersion: TOKEN_ESTIMATE_SCENARIOS_VERSION,
      totalsVersion: TOKEN_ESTIMATE_TOTALS_VERSION,
      estimatorVersion: TOKEN_COST_ESTIMATOR_VERSION,
      evidenceLevel: 'static_tool',
      workloadId: input.workloadId,
      coverage: partial ? 'partial' : 'complete',
      partial,
      scenarios: [
        { revision: first.revision, totals: reports[0].report },
        { revision: second.revision, totals: reports[1].report },
      ],
      diagnostics,
    },
  };
}
