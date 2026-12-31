import {
  projectLicenseControlCoverage,
  type LicenseControlCoverageInput,
  type LicenseControlCoverageResult,
} from './license-control-coverage.js';
import type { PolicyMappingRevisions } from './policy-control-mapping.js';

/** Offline comparison of observed license controls across two package versions. */
export const LICENSE_CONTROL_VERSION_CONTINUITY_VERSION = '1.0.0';

export interface LicenseControlVersionSideInput {
  readonly snapshot: LicenseControlCoverageInput;
  readonly package: { readonly name: string; readonly version: string };
}

export interface LicenseControlVersionContinuityInput {
  readonly old: LicenseControlVersionSideInput;
  readonly new: LicenseControlVersionSideInput;
}

export interface LicenseControlVersionContinuityResult {
  readonly projectorVersion: typeof LICENSE_CONTROL_VERSION_CONTINUITY_VERSION;
  readonly status: 'comparable' | 'incomparable';
  readonly packages: readonly [
    {
      old: LicenseControlVersionSideInput['package'];
      new: LicenseControlVersionSideInput['package'];
    },
  ];
  readonly old: LicenseControlCoverageResult;
  readonly new: LicenseControlCoverageResult;
  readonly policyRevisionChanged: boolean;
  readonly revisionComparison: {
    readonly old: PolicyMappingRevisions;
    readonly new: PolicyMappingRevisions;
  };
  readonly retainedControlIds: readonly string[];
  readonly missingControls: readonly {
    readonly controlId: string;
    readonly ruleIds: readonly string[];
  }[];
  readonly incomparabilityReasons: readonly 'scanner-provenance-changed'[];
}

function invalid(): never {
  throw new Error('invalid license control version continuity input');
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function samePolicyRevision(
  a: LicenseControlCoverageInput['policy'],
  b: LicenseControlCoverageInput['policy'],
): boolean {
  return (
    a.mappingVersion === b.mappingVersion &&
    a.revisions.policyBundle === b.revisions.policyBundle &&
    a.revisions.policyBundleRevision === b.revisions.policyBundleRevision &&
    a.revisions.standard === b.revisions.standard &&
    a.revisions.standardRevision === b.revisions.standardRevision
  );
}

function sameScanner(
  a: LicenseControlCoverageResult['scan'],
  b: LicenseControlCoverageResult['scan'],
): boolean {
  return (
    a.evidenceLevel === b.evidenceLevel &&
    a.provenance.origin === b.provenance.origin &&
    a.provenance.tool === b.provenance.tool &&
    a.provenance.version === b.provenance.version
  );
}

/**
 * Projects each independently bound snapshot, then compares exact observed
 * control identifiers for the supplied package coordinates. Snapshot identities
 * and provenance remain caller supplied assertions, not authenticated facts.
 */
export function projectLicenseControlVersionContinuity(
  input: LicenseControlVersionContinuityInput,
): LicenseControlVersionContinuityResult {
  if (!input || typeof input !== 'object' || !input.old || !input.new) invalid();
  const old = projectLicenseControlCoverage(input.old.snapshot);
  const next = projectLicenseControlCoverage(input.new.snapshot);
  const coordinate = (side: LicenseControlVersionSideInput) => {
    const value = side.package;
    if (
      !value ||
      typeof value.name !== 'string' ||
      value.name.length === 0 ||
      typeof value.version !== 'string' ||
      value.version.length === 0
    )
      invalid();
    return value;
  };
  const oldPackage = coordinate(input.old);
  const newPackage = coordinate(input.new);
  const oldRow = old.packages.find(
    (pkg) => pkg.name === oldPackage.name && pkg.version === oldPackage.version,
  );
  const newRow = next.packages.find(
    (pkg) => pkg.name === newPackage.name && pkg.version === newPackage.version,
  );
  if (!oldRow || !newRow) invalid();

  const policyRevisionChanged = !samePolicyRevision(
    input.old.snapshot.policy,
    input.new.snapshot.policy,
  );
  const comparable = sameScanner(old.scan, next.scan);
  const oldControls = new Map<string, Set<string>>();
  const newControls = new Set(
    newRow.policyObservations.flatMap((observation) => observation.controlIds),
  );
  for (const observation of oldRow.policyObservations) {
    for (const controlId of observation.controlIds) {
      const rules = oldControls.get(controlId) ?? new Set<string>();
      rules.add(observation.ruleId);
      oldControls.set(controlId, rules);
    }
  }
  const retainedControlIds =
    comparable && !policyRevisionChanged
      ? [...oldControls.keys()].filter((controlId) => newControls.has(controlId)).sort(compareText)
      : [];
  const missingControls =
    comparable && !policyRevisionChanged
      ? [...oldControls.entries()]
          .filter(([controlId]) => !newControls.has(controlId))
          .sort(([a], [b]) => compareText(a, b))
          .map(([controlId, ruleIds]) => ({ controlId, ruleIds: [...ruleIds].sort(compareText) }))
      : [];
  return {
    projectorVersion: LICENSE_CONTROL_VERSION_CONTINUITY_VERSION,
    status: comparable ? 'comparable' : 'incomparable',
    packages: [{ old: { ...oldPackage }, new: { ...newPackage } }],
    old,
    new: next,
    policyRevisionChanged,
    revisionComparison: {
      old: { ...input.old.snapshot.policy.revisions },
      new: { ...input.new.snapshot.policy.revisions },
    },
    retainedControlIds,
    missingControls,
    incomparabilityReasons: comparable ? [] : ['scanner-provenance-changed'],
  };
}
