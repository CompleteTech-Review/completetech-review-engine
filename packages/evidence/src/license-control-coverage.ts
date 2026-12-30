import type { ScanCodeLicenseInventoryResult } from './scancode-license-inventory.js';
import type {
  LicensePolicyControlMappingResult,
  MappedLicensePolicyOutcome,
} from './license-policy-controls.js';

/** Offline composition of package license inventory and policy mapping observations. */
export const LICENSE_CONTROL_COVERAGE_VERSION = '1.0.0';

const MAX_PACKAGES = 2_000;
const MAX_OUTCOMES = 1_000;
const MAX_IDENTITY_LENGTH = 256;

export interface LicenseControlCoverageInput {
  readonly scanSnapshotIdentity: string;
  readonly policySnapshotIdentity: string;
  readonly inventory: ScanCodeLicenseInventoryResult;
  readonly policy: LicensePolicyControlMappingResult;
}

export interface LicenseControlCoveragePackage {
  readonly name: string;
  readonly version: string;
  readonly scanStatus: ScanCodeLicenseInventoryResult['packages'][number]['status'];
  readonly detectedExpressions: readonly string[];
  readonly normalizedExpression: string | null;
  readonly licenseDiagnostics: ScanCodeLicenseInventoryResult['packages'][number]['diagnostics'];
  readonly policyCoverage: 'observed' | 'missing';
  readonly policyObservations: readonly (MappedLicensePolicyOutcome & {
    readonly occurrenceCount: number;
  })[];
}

export interface LicenseControlCoverageResult {
  readonly projectorVersion: typeof LICENSE_CONTROL_COVERAGE_VERSION;
  readonly snapshotIdentity: string;
  readonly scan: {
    readonly evidenceLevel: ScanCodeLicenseInventoryResult['evidenceLevel'];
    readonly provenance: ScanCodeLicenseInventoryResult['provenance'];
  };
  readonly packages: readonly LicenseControlCoveragePackage[];
  readonly unmatchedPolicyOutcomes: readonly (MappedLicensePolicyOutcome & {
    readonly occurrenceCount: number;
  })[];
  readonly summary: {
    readonly reviewedPackageCount: number;
    readonly packagesMissingPolicyObservations: number;
    readonly unmatchedPolicyOutcomeCount: number;
    readonly duplicatePolicyObservationCount: number;
  };
}

function invalid(): never {
  throw new Error('invalid license control coverage input');
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function packageKey(name: string, version: string): string {
  return JSON.stringify([name, version]);
}

function identity(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_IDENTITY_LENGTH &&
    value.trim() === value &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function outcomeKey(value: MappedLicensePolicyOutcome): string {
  return JSON.stringify([
    value.packageName,
    value.packageVersion,
    value.ruleId,
    value.outcome,
    value.status,
    value.controlIds,
    value.evidenceLevel,
    value.evidence,
  ]);
}

function compareOutcome(a: MappedLicensePolicyOutcome, b: MappedLicensePolicyOutcome): number {
  return (
    compareText(a.packageName, b.packageName) ||
    compareText(a.packageVersion, b.packageVersion) ||
    compareText(a.ruleId, b.ruleId) ||
    compareText(a.outcome, b.outcome) ||
    compareText(a.status, b.status) ||
    compareText(a.controlIds.join('\u0000'), b.controlIds.join('\u0000')) ||
    compareText(a.evidenceLevel, b.evidenceLevel) ||
    compareText(a.evidence.source, b.evidence.source) ||
    a.evidence.tier - b.evidence.tier
  );
}

function stableDiagnostics(
  diagnostics: ScanCodeLicenseInventoryResult['packages'][number]['diagnostics'],
) {
  return diagnostics
    .map((diagnostic) =>
      diagnostic.code === 'conflicting-expressions'
        ? { ...diagnostic, expressions: [...diagnostic.expressions].sort(compareText) }
        : { ...diagnostic },
    )
    .sort(
      (a, b) =>
        compareText(a.code, b.code) ||
        compareText('identifier' in a ? a.identifier : '', 'identifier' in b ? b.identifier : ''),
    );
}

function collapse(values: readonly MappedLicensePolicyOutcome[]) {
  const grouped = new Map<string, { value: MappedLicensePolicyOutcome; count: number }>();
  for (const value of values) {
    const key = outcomeKey(value);
    const existing = grouped.get(key);
    if (existing) existing.count++;
    else grouped.set(key, { value, count: 1 });
  }
  return [...grouped.values()]
    .sort((a, b) => compareOutcome(a.value, b.value))
    .map(({ value, count }) => ({
      ...value,
      controlIds: [...value.controlIds],
      occurrenceCount: count,
    }));
}

/**
 * Joins two caller-projected snapshots after requiring separately supplied,
 * exactly matching snapshot identities. The identities are assertions that the
 * caller verified; this function does not establish provenance or freshness.
 */
export function projectLicenseControlCoverage(
  input: LicenseControlCoverageInput,
): LicenseControlCoverageResult {
  if (
    !input ||
    typeof input !== 'object' ||
    !identity(input.scanSnapshotIdentity) ||
    !identity(input.policySnapshotIdentity) ||
    input.scanSnapshotIdentity !== input.policySnapshotIdentity
  ) {
    invalid();
  }
  const inventory = input.inventory;
  const policy = input.policy;
  if (
    !inventory ||
    !Array.isArray(inventory.packages) ||
    inventory.packages.length > MAX_PACKAGES ||
    !policy ||
    !Array.isArray(policy.results) ||
    policy.results.length > MAX_OUTCOMES
  ) {
    invalid();
  }

  const reviewed = new Map<string, ScanCodeLicenseInventoryResult['packages'][number]>();
  for (let i = 0; i < inventory.packages.length; i++) {
    if (!Object.hasOwn(inventory.packages, i)) invalid();
    const pkg = inventory.packages[i];
    if (!pkg || typeof pkg.name !== 'string' || typeof pkg.version !== 'string') invalid();
    const key = packageKey(pkg.name, pkg.version);
    if (reviewed.has(key)) invalid();
    reviewed.set(key, pkg);
  }

  const grouped = new Map<string, MappedLicensePolicyOutcome[]>();
  const unmatched: MappedLicensePolicyOutcome[] = [];
  for (let i = 0; i < policy.results.length; i++) {
    if (!Object.hasOwn(policy.results, i)) invalid();
    const outcome = policy.results[i];
    if (
      !outcome ||
      typeof outcome.packageName !== 'string' ||
      typeof outcome.packageVersion !== 'string'
    ) {
      invalid();
    }
    const key = packageKey(outcome.packageName, outcome.packageVersion);
    if (!reviewed.has(key)) unmatched.push(outcome);
    else {
      const bucket = grouped.get(key) ?? [];
      bucket.push(outcome);
      grouped.set(key, bucket);
    }
  }

  const packages: LicenseControlCoveragePackage[] = [...reviewed.values()]
    .sort((a, b) => compareText(a.name, b.name) || compareText(a.version, b.version))
    .map((pkg) => {
      const observations = collapse(grouped.get(packageKey(pkg.name, pkg.version)) ?? []);
      return {
        name: pkg.name,
        version: pkg.version,
        scanStatus: pkg.status,
        detectedExpressions: [...pkg.detectedExpressions].sort(compareText),
        normalizedExpression: pkg.normalized,
        licenseDiagnostics: stableDiagnostics(pkg.diagnostics),
        policyCoverage: observations.length === 0 ? 'missing' : 'observed',
        policyObservations: observations,
      };
    });
  const unmatchedPolicyOutcomes = collapse(unmatched);
  const duplicatePolicyObservationCount = [...grouped.values(), unmatched].reduce(
    (total, values) => total + values.length - collapse(values).length,
    0,
  );

  return {
    projectorVersion: LICENSE_CONTROL_COVERAGE_VERSION,
    snapshotIdentity: input.scanSnapshotIdentity,
    scan: {
      evidenceLevel: inventory.evidenceLevel,
      provenance: { ...inventory.provenance },
    },
    packages,
    unmatchedPolicyOutcomes,
    summary: {
      reviewedPackageCount: packages.length,
      packagesMissingPolicyObservations: packages.filter((pkg) => pkg.policyCoverage === 'missing')
        .length,
      unmatchedPolicyOutcomeCount: unmatched.length,
      duplicatePolicyObservationCount,
    },
  };
}
