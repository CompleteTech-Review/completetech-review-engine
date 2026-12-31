import type { LicenseControlCoverageResult } from './license-control-coverage.js';
import type {
  LicensePolicyControlMappingResult,
  LicensePolicyRuleOutcome,
  MappedLicensePolicyOutcome,
} from './license-policy-controls.js';

/** Offline consistency diagnostics for one license control coverage projection. */
export const LICENSE_CONTROL_OUTCOME_CONFLICTS_VERSION = '1.0.0';

const MAX_OBSERVATIONS = 1000;
const IDENTIFIER = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/;
const VERSION = /^[A-Za-z0-9_@][A-Za-z0-9_@./:+-]{0,127}$/;

export interface LicenseControlOutcomeConflict {
  readonly packageName: string;
  readonly packageVersion: string;
  readonly controlId: string;
  readonly ruleId: string;
  readonly revisions: LicensePolicyControlMappingResult['revisions'];
  readonly matchedCount: number;
  readonly unmatchedCount: number;
  readonly unknownCount: number;
}

export interface UnmappedLicenseControlOutcome {
  readonly packageName: string;
  readonly packageVersion: string;
  readonly ruleId: string;
  readonly outcome: LicensePolicyRuleOutcome;
  readonly occurrenceCount: number;
}

export interface LicenseControlOutcomeConflictsResult {
  readonly analyzerVersion: typeof LICENSE_CONTROL_OUTCOME_CONFLICTS_VERSION;
  readonly scan: LicenseControlCoverageResult['scan'];
  readonly policy: Pick<
    LicensePolicyControlMappingResult,
    'revisions' | 'provenance' | 'evidenceLevel' | 'evidence'
  >;
  readonly conflicts: readonly LicenseControlOutcomeConflict[];
  readonly unmappedOutcomes: readonly UnmappedLicenseControlOutcome[];
}

function invalid(): never {
  throw new Error('invalid license control outcome conflict input');
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validRevisions(value: unknown): value is LicensePolicyControlMappingResult['revisions'] {
  return (
    record(value) &&
    typeof value.policyBundle === 'string' &&
    IDENTIFIER.test(value.policyBundle) &&
    typeof value.policyBundleRevision === 'string' &&
    VERSION.test(value.policyBundleRevision) &&
    typeof value.standard === 'string' &&
    IDENTIFIER.test(value.standard) &&
    typeof value.standardRevision === 'string' &&
    VERSION.test(value.standardRevision)
  );
}

function validObservation(value: unknown): value is MappedLicensePolicyOutcome & {
  readonly occurrenceCount: number;
} {
  return (
    record(value) &&
    typeof value.packageName === 'string' &&
    IDENTIFIER.test(value.packageName) &&
    typeof value.packageVersion === 'string' &&
    VERSION.test(value.packageVersion) &&
    typeof value.ruleId === 'string' &&
    IDENTIFIER.test(value.ruleId) &&
    (value.outcome === 'matched' ||
      value.outcome === 'unmatched' ||
      value.outcome === 'undefined') &&
    (value.status === 'mapped' || value.status === 'unmapped' || value.status === 'ambiguous') &&
    Array.isArray(value.controlIds) &&
    value.controlIds.every((id) => typeof id === 'string' && IDENTIFIER.test(id)) &&
    Number.isSafeInteger(value.occurrenceCount) &&
    (value.occurrenceCount as number) > 0
  );
}

function validMappedOutcome(value: unknown): value is MappedLicensePolicyOutcome {
  return (
    record(value) &&
    typeof value.packageName === 'string' &&
    IDENTIFIER.test(value.packageName) &&
    typeof value.packageVersion === 'string' &&
    VERSION.test(value.packageVersion) &&
    typeof value.ruleId === 'string' &&
    IDENTIFIER.test(value.ruleId) &&
    (value.outcome === 'matched' ||
      value.outcome === 'unmatched' ||
      value.outcome === 'undefined') &&
    (value.status === 'mapped' || value.status === 'unmapped' || value.status === 'ambiguous') &&
    Array.isArray(value.controlIds) &&
    value.controlIds.every((id) => typeof id === 'string' && IDENTIFIER.test(id)) &&
    (value.evidenceLevel === 'static_tool' || value.evidenceLevel === 'model_inferred') &&
    record(value.evidence)
  );
}

function observationKey(value: MappedLicensePolicyOutcome): string {
  return JSON.stringify([
    value.packageName,
    value.packageVersion,
    value.ruleId,
    value.outcome,
    value.status,
    [...value.controlIds].sort(compareText),
    value.evidenceLevel,
    value.evidence,
  ]);
}

function compareConflict(
  a: LicenseControlOutcomeConflict,
  b: LicenseControlOutcomeConflict,
): number {
  return (
    compareText(a.packageName, b.packageName) ||
    compareText(a.packageVersion, b.packageVersion) ||
    compareText(a.controlId, b.controlId) ||
    compareText(a.ruleId, b.ruleId)
  );
}

/**
 * Finds simultaneous matched and unmatched observations for the same exact
 * package, version, control, rule and policy revisions. This is diagnostic
 * evidence only and does not execute policy or issue a licensing verdict.
 */
export function analyzeLicenseControlOutcomeConflicts(
  coverage: LicenseControlCoverageResult,
  policy: LicensePolicyControlMappingResult,
): LicenseControlOutcomeConflictsResult {
  if (
    !record(coverage) ||
    !Array.isArray(coverage.packages) ||
    coverage.packages.length > 2000 ||
    !record(policy) ||
    !validRevisions(policy.revisions) ||
    !record(policy.provenance) ||
    !Array.isArray(policy.results) ||
    policy.results.length > MAX_OBSERVATIONS
  )
    invalid();

  const counts = new Map<
    string,
    {
      packageName: string;
      packageVersion: string;
      controlId: string;
      ruleId: string;
      matched: number;
      unmatched: number;
      unknown: number;
    }
  >();
  const unmappedOutcomes: UnmappedLicenseControlOutcome[] = [];
  const coverageRows = new Map<string, number>();
  let totalOccurrences = 0;

  const add = (observation: MappedLicensePolicyOutcome & { readonly occurrenceCount: number }) => {
    totalOccurrences += observation.occurrenceCount;
    if (totalOccurrences > MAX_OBSERVATIONS) invalid();
    const key = observationKey(observation);
    coverageRows.set(key, (coverageRows.get(key) ?? 0) + observation.occurrenceCount);
    if (observation.status !== 'mapped') {
      if (observation.status === 'unmapped') {
        unmappedOutcomes.push({
          packageName: observation.packageName,
          packageVersion: observation.packageVersion,
          ruleId: observation.ruleId,
          outcome: observation.outcome,
          occurrenceCount: observation.occurrenceCount,
        });
      }
      return;
    }
    for (const controlId of observation.controlIds) {
      const key = JSON.stringify([
        observation.packageName,
        observation.packageVersion,
        controlId,
        observation.ruleId,
        policy.revisions.policyBundle,
        policy.revisions.policyBundleRevision,
        policy.revisions.standard,
        policy.revisions.standardRevision,
      ]);
      const item = counts.get(key) ?? {
        packageName: observation.packageName,
        packageVersion: observation.packageVersion,
        controlId,
        ruleId: observation.ruleId,
        matched: 0,
        unmatched: 0,
        unknown: 0,
      };
      if (observation.outcome === 'matched') item.matched += observation.occurrenceCount;
      else if (observation.outcome === 'unmatched') item.unmatched += observation.occurrenceCount;
      else item.unknown += observation.occurrenceCount;
      counts.set(key, item);
    }
  };

  for (const pkg of coverage.packages) {
    if (!record(pkg) || !Array.isArray(pkg.policyObservations)) invalid();
    for (const observation of pkg.policyObservations) {
      if (!validObservation(observation)) invalid();
      add(observation);
    }
  }
  if (!Array.isArray(coverage.unmatchedPolicyOutcomes)) invalid();
  for (const observation of coverage.unmatchedPolicyOutcomes) {
    if (!validObservation(observation)) invalid();
    add(observation);
  }

  const policyRows = new Map<string, number>();
  for (const observation of policy.results) {
    if (!validMappedOutcome(observation)) invalid();
    const key = observationKey(observation);
    policyRows.set(key, (policyRows.get(key) ?? 0) + 1);
  }
  if (
    policyRows.size !== coverageRows.size ||
    [...policyRows].some(([key, count]) => coverageRows.get(key) !== count)
  )
    invalid();

  const conflicts = [...counts.values()]
    .filter((item) => item.matched > 0 && item.unmatched > 0)
    .map((item): LicenseControlOutcomeConflict => ({
      packageName: item.packageName,
      packageVersion: item.packageVersion,
      controlId: item.controlId,
      ruleId: item.ruleId,
      revisions: { ...policy.revisions },
      matchedCount: item.matched,
      unmatchedCount: item.unmatched,
      unknownCount: item.unknown,
    }))
    .sort(compareConflict);
  unmappedOutcomes.sort(
    (a, b) =>
      compareText(a.packageName, b.packageName) ||
      compareText(a.packageVersion, b.packageVersion) ||
      compareText(a.ruleId, b.ruleId) ||
      compareText(a.outcome, b.outcome),
  );

  return {
    analyzerVersion: LICENSE_CONTROL_OUTCOME_CONFLICTS_VERSION,
    scan: {
      evidenceLevel: coverage.scan.evidenceLevel,
      provenance: { ...coverage.scan.provenance },
    },
    policy: {
      revisions: { ...policy.revisions },
      provenance: { ...policy.provenance },
      evidenceLevel: policy.evidenceLevel,
      evidence: { ...policy.evidence },
    },
    conflicts,
    unmappedOutcomes,
  };
}
