import type { AnalyticsEventInventory } from './analytics-event-delta.js';
import {
  checkAnalyticsEventEmissions,
  type AnalyticsEventEmission,
  type AnalyticsEventEmissionDiagnostic,
} from './analytics-event-emissions.js';

/** Compares one trusted call-site inventory against two analytics schema revisions. */
export const ANALYTICS_EMISSION_REGRESSIONS_VERSION = '1.0.0';

export interface AnalyticsEmissionRegressionsInput {
  readonly before: AnalyticsEventInventory;
  readonly after: AnalyticsEventInventory;
  readonly emissions: readonly AnalyticsEventEmission[];
}

export interface AnalyticsEmissionRegression {
  readonly diagnostic: AnalyticsEventEmissionDiagnostic;
}

export interface AnalyticsEmissionRegressionsResult {
  readonly validatorVersion: typeof ANALYTICS_EMISSION_REGRESSIONS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly newFailures: readonly AnalyticsEmissionRegression[];
  readonly persistentFailures: readonly AnalyticsEmissionRegression[];
}

function identity(diagnostic: AnalyticsEventEmissionDiagnostic): string {
  const property =
    diagnostic.code === 'incompatible-property-type' ||
    diagnostic.code === 'missing-required-property' ||
    diagnostic.code === 'inconclusive'
      ? (diagnostic.property ?? '')
      : '';
  const reason = diagnostic.code === 'inconclusive' ? diagnostic.reason : '';
  return [
    diagnostic.path ?? '',
    diagnostic.line ?? '',
    diagnostic.event ?? '',
    property,
    diagnostic.code,
    reason,
  ].join('\0');
}

/**
 * Runs the emissions validator against both schemas and separates diagnostics
 * that appeared in the new revision from diagnostics already present before it.
 */
export function compareAnalyticsEmissionRegressions(
  input: AnalyticsEmissionRegressionsInput,
): AnalyticsEmissionRegressionsResult {
  if (!input || typeof input !== 'object') throw new Error('invalid input');
  const before = checkAnalyticsEventEmissions({ schema: input.before, emissions: input.emissions });
  const after = checkAnalyticsEventEmissions({ schema: input.after, emissions: input.emissions });
  const oldIdentities = new Set(before.diagnostics.map(identity));
  const newFailures: AnalyticsEmissionRegression[] = [];
  const persistentFailures: AnalyticsEmissionRegression[] = [];

  for (const diagnostic of after.diagnostics) {
    const regression = { diagnostic };
    if (oldIdentities.has(identity(diagnostic))) persistentFailures.push(regression);
    else newFailures.push(regression);
  }

  return {
    validatorVersion: ANALYTICS_EMISSION_REGRESSIONS_VERSION,
    status:
      before.status === 'inconclusive' || after.status === 'inconclusive'
        ? 'inconclusive'
        : 'complete',
    evidenceLevel: 'model_inferred',
    newFailures,
    persistentFailures,
  };
}
