import type { AnalyticsEventInventory } from './analytics-event-delta.js';
import {
  checkAnalyticsEventEmissions,
  type AnalyticsEventEmission,
  type AnalyticsEventEmissionDiagnostic,
} from './analytics-event-emissions.js';

/** Offline comparison of retained caller inventories across a schema revision. */
export const ANALYTICS_REQUIRED_PROPERTY_ADDITIONS_VERSION = '1.0.0';

export interface AnalyticsRequiredPropertyEmission extends AnalyticsEventEmission {
  /** Stable caller assigned identity; remains the same when a call site moves. */
  readonly siteId: string;
}

export interface AnalyticsRequiredPropertyAdditionsInput {
  readonly before: AnalyticsEventInventory;
  readonly after: AnalyticsEventInventory;
  readonly beforeEmissions: readonly AnalyticsRequiredPropertyEmission[];
  readonly afterEmissions: readonly AnalyticsRequiredPropertyEmission[];
}

export interface AnalyticsRequiredPropertyFinding {
  readonly siteId: string;
  readonly diagnostic: AnalyticsEventEmissionDiagnostic;
}

export interface AnalyticsRequiredPropertyAdditionsResult {
  readonly validatorVersion: typeof ANALYTICS_REQUIRED_PROPERTY_ADDITIONS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly newObligations: readonly AnalyticsRequiredPropertyFinding[];
  readonly newlyProvenOmissions: readonly AnalyticsRequiredPropertyFinding[];
  readonly persistentFailures: readonly AnalyticsRequiredPropertyFinding[];
}

const SITE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

function siteKey(emission: AnalyticsRequiredPropertyEmission): string {
  return emission.siteId;
}

function diagnosticKey(diagnostic: AnalyticsEventEmissionDiagnostic): string {
  const property = diagnostic.code === 'undeclared-event' ? '' : (diagnostic.property ?? '');
  const reason = diagnostic.code === 'inconclusive' ? diagnostic.reason : '';
  return [diagnostic.event ?? '', property, diagnostic.code, reason].join('\0');
}

function check(
  schema: AnalyticsEventInventory,
  emissions: readonly AnalyticsRequiredPropertyEmission[],
): ReturnType<typeof checkAnalyticsEventEmissions> {
  if (!Array.isArray(emissions)) throw new Error('invalid emissions');
  const ids = new Set<string>();
  for (const emission of emissions) {
    if (
      !emission ||
      typeof emission !== 'object' ||
      typeof emission.siteId !== 'string' ||
      !SITE_ID.test(emission.siteId)
    ) {
      throw new Error('invalid site identity');
    }
    const key = siteKey(emission);
    if (ids.has(key)) throw new Error('duplicate site identity');
    ids.add(key);
  }
  return checkAnalyticsEventEmissions({ schema, emissions });
}

function findings(
  emissions: readonly AnalyticsRequiredPropertyEmission[],
  diagnostics: readonly AnalyticsEventEmissionDiagnostic[],
): AnalyticsRequiredPropertyFinding[] {
  const ids = new Map(
    emissions.map((emission) => [
      `${emission.event}\0${emission.path}\0${emission.line}`,
      emission.siteId,
    ]),
  );
  return diagnostics.map((diagnostic) => ({
    siteId:
      ids.get(`${diagnostic.event ?? ''}\0${diagnostic.path ?? ''}\0${diagnostic.line ?? ''}`) ??
      '',
    diagnostic,
  }));
}

function findingKey(finding: AnalyticsRequiredPropertyFinding): string {
  return `${finding.siteId}\0${diagnosticKey(finding.diagnostic)}`;
}

/**
 * Reuses the single-revision emissions validator to compare both schema and caller
 * revisions. Stable site identities make line and path moves matchable.
 */
export function compareAnalyticsRequiredPropertyAdditions(
  input: AnalyticsRequiredPropertyAdditionsInput,
): AnalyticsRequiredPropertyAdditionsResult {
  if (!input || typeof input !== 'object') throw new Error('invalid input');
  const before = check(input.before, input.beforeEmissions);
  const baselineAtAfterSchema = check(input.after, input.beforeEmissions);
  const after = check(input.after, input.afterEmissions);
  const beforeBySite = new Map(
    input.beforeEmissions.map((emission) => [siteKey(emission), emission]),
  );
  const afterBySite = new Map(
    input.afterEmissions.map((emission) => [siteKey(emission), emission]),
  );
  if (
    beforeBySite.size !== afterBySite.size ||
    [...beforeBySite.keys()].some((key) => !afterBySite.has(key))
  ) {
    throw new Error('incomplete emission inventory');
  }

  const oldBaseline = findings(input.beforeEmissions, before.diagnostics);
  const oldBaselineKeys = new Set(oldBaseline.map(findingKey));
  const obligations = findings(input.beforeEmissions, baselineAtAfterSchema.diagnostics).filter(
    (finding) => !oldBaselineKeys.has(findingKey(finding)),
  );
  const baselineProblems = new Set(oldBaseline.map((finding) => finding.siteId));
  const omissionCandidates = findings(input.afterEmissions, after.diagnostics).filter(
    (finding) =>
      finding.diagnostic.code === 'missing-required-property' ||
      (finding.diagnostic.code === 'inconclusive' &&
        finding.diagnostic.reason === 'dynamic-properties'),
  );
  const newlyProvenOmissions = omissionCandidates.filter(
    (finding) => !baselineProblems.has(finding.siteId),
  );
  const finalKeys = new Set(findings(input.afterEmissions, after.diagnostics).map(findingKey));
  const persistentFailures = oldBaseline.filter((finding) => finalKeys.has(findingKey(finding)));

  return {
    validatorVersion: ANALYTICS_REQUIRED_PROPERTY_ADDITIONS_VERSION,
    status:
      before.status === 'inconclusive' ||
      baselineAtAfterSchema.status === 'inconclusive' ||
      after.status === 'inconclusive'
        ? 'inconclusive'
        : 'complete',
    evidenceLevel: 'model_inferred',
    newObligations: obligations,
    newlyProvenOmissions,
    persistentFailures,
  };
}
