import {
  mapPolicyControlEvidence,
  type PolicyControlMappingStatus,
  type PolicyControlMappingTable,
  type PolicyMappingRevisions,
  type PolicyObservation,
} from './policy-control-mapping.js';

/**
 * Offline PolicyAudit association of normalized OPA rule outcomes with explicit
 * license control mappings.
 *
 * This module performs no policy execution, no SPDX parsing, no license approval
 * decisions, no compliance verdicts, no signature or digest verification, and no
 * file or network access. It reuses `mapPolicyControlEvidence` for exact bundle
 * and standard revision matching and ambiguity semantics while keeping
 * TrustKeeper's `model_inferred` mapping ceiling intact.
 */
export const LICENSE_POLICY_CONTROLS_VERSION = '1.0.0';

const MAX_OUTCOMES = 1000;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/;
const VERSION_PATTERN = /^[A-Za-z0-9_@][A-Za-z0-9_@./:+-]{0,127}$/;
const SYNTHETIC_PATH_PREFIX = 'outcome/';

export type LicensePolicyOrigin = 'executed' | 'caller_claimed' | 'model_inferred';

export type LicensePolicyRuleOutcome = 'matched' | 'unmatched' | 'undefined';

export type LicensePolicyControlStatus = PolicyControlMappingStatus;

export type LicensePolicyEvidenceLevel = 'static_tool' | 'model_inferred';

export type LicensePolicyEvidence =
  | { readonly source: 'static_tool'; readonly tier: 0 }
  | { readonly source: 'model'; readonly tier: 0 };

export interface LicensePolicyProvenance {
  readonly origin: LicensePolicyOrigin;
  readonly tool: string;
  readonly version: string;
  readonly independentlyAttributed: boolean;
}

export interface LicensePolicyOutcome {
  readonly packageName: string;
  readonly packageVersion: string;
  readonly ruleId: string;
  readonly outcome: LicensePolicyRuleOutcome;
}

export interface MappedLicensePolicyOutcome {
  readonly packageName: string;
  readonly packageVersion: string;
  readonly ruleId: string;
  readonly outcome: LicensePolicyRuleOutcome;
  readonly status: LicensePolicyControlStatus;
  readonly controlIds: readonly string[];
  readonly evidenceLevel: LicensePolicyEvidenceLevel;
  readonly evidence: LicensePolicyEvidence;
}

export interface LicensePolicyControlMappingResult {
  readonly mapperVersion: typeof LICENSE_POLICY_CONTROLS_VERSION;
  readonly mappingVersion: string;
  readonly revisions: PolicyMappingRevisions;
  readonly provenance: LicensePolicyProvenance;
  readonly evidenceLevel: LicensePolicyEvidenceLevel;
  readonly evidence: LicensePolicyEvidence;
  readonly trustKeeperMappingEvidenceLevel: 'model_inferred';
  readonly results: readonly MappedLicensePolicyOutcome[];
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER_PATTERN.test(value);
}

function isVersionIdentifier(value: unknown): value is string {
  return typeof value === 'string' && VERSION_PATTERN.test(value);
}

function isOrigin(value: unknown): value is LicensePolicyOrigin {
  return value === 'executed' || value === 'caller_claimed' || value === 'model_inferred';
}

function isRuleOutcome(value: unknown): value is LicensePolicyRuleOutcome {
  return value === 'matched' || value === 'unmatched' || value === 'undefined';
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareOutcomes(a: MappedLicensePolicyOutcome, b: MappedLicensePolicyOutcome): number {
  return (
    compareCodeUnits(a.packageName, b.packageName) ||
    compareCodeUnits(a.packageVersion, b.packageVersion) ||
    compareCodeUnits(a.ruleId, b.ruleId) ||
    compareCodeUnits(a.outcome, b.outcome)
  );
}

/**
 * Associates normalized OPA rule outcomes for packages with explicit, versioned
 * license control mappings under independently supplied policy bundle and
 * standard revisions.
 *
 * Only `origin: 'executed'` with `independentlyAttributed: true` yields
 * `static_tool` observations; all other inputs remain `model_inferred`.
 */
export function mapLicensePolicyControls(
  revisions: PolicyMappingRevisions,
  mappings: PolicyControlMappingTable,
  provenance: LicensePolicyProvenance,
  outcomes: readonly LicensePolicyOutcome[],
): LicensePolicyControlMappingResult {
  if (
    !isRecord(provenance) ||
    !isOrigin(provenance.origin) ||
    !isIdentifier(provenance.tool) ||
    !isVersionIdentifier(provenance.version) ||
    typeof provenance.independentlyAttributed !== 'boolean' ||
    !Array.isArray(outcomes) ||
    outcomes.length > MAX_OUTCOMES
  ) {
    invalid();
  }

  const normalizedProvenance: LicensePolicyProvenance = {
    origin: provenance.origin,
    tool: provenance.tool,
    version: provenance.version,
    independentlyAttributed: provenance.independentlyAttributed,
  };

  const normalizedOutcomes: LicensePolicyOutcome[] = [];
  const observations: PolicyObservation[] = [];
  for (let i = 0; i < outcomes.length; i++) {
    if (!Object.hasOwn(outcomes, i)) invalid();
    const item = outcomes[i];
    if (
      !isRecord(item) ||
      !isIdentifier(item.packageName) ||
      !isVersionIdentifier(item.packageVersion) ||
      !isIdentifier(item.ruleId) ||
      !isRuleOutcome(item.outcome)
    ) {
      invalid();
    }
    normalizedOutcomes.push({
      packageName: item.packageName,
      packageVersion: item.packageVersion,
      ruleId: item.ruleId,
      outcome: item.outcome,
    });
    observations.push({
      ruleId: item.ruleId,
      location: { path: `${SYNTHETIC_PATH_PREFIX}${i}` },
    });
  }

  const mappingResult = mapPolicyControlEvidence(revisions, mappings, observations);

  const isStaticTool =
    normalizedProvenance.origin === 'executed' &&
    normalizedProvenance.independentlyAttributed === true;
  const evidenceLevel: LicensePolicyEvidenceLevel = isStaticTool ? 'static_tool' : 'model_inferred';
  const evidence: LicensePolicyEvidence = isStaticTool
    ? { source: 'static_tool', tier: 0 }
    : { source: 'model', tier: 0 };

  const results: MappedLicensePolicyOutcome[] = mappingResult.results.map((mapped) => {
    const index = Number(mapped.location.path.slice(SYNTHETIC_PATH_PREFIX.length));
    const outcome = normalizedOutcomes[index];
    if (!outcome) invalid();
    return {
      packageName: outcome.packageName,
      packageVersion: outcome.packageVersion,
      ruleId: outcome.ruleId,
      outcome: outcome.outcome,
      status: mapped.status,
      controlIds: [...mapped.controlIds],
      evidenceLevel,
      evidence: { ...evidence },
    };
  });

  results.sort(compareOutcomes);

  return {
    mapperVersion: LICENSE_POLICY_CONTROLS_VERSION,
    mappingVersion: mappingResult.mappingVersion,
    revisions: mappingResult.revisions,
    provenance: normalizedProvenance,
    evidenceLevel,
    evidence,
    trustKeeperMappingEvidenceLevel: mappingResult.evidenceLevel,
    results,
  };
}
