import { repositoryRelativePath } from './changed-lines.js';
import {
  mapPolicyControlEvidence,
  type MappedPolicyObservation,
  type PolicyControlMappingTable,
  type PolicyMappingRevisions,
  type PolicyObservation,
  type PolicyObservationLocation,
} from './policy-control-mapping.js';

/**
 * Offline bridge from already normalized OPA/Rego per-rule decision records to
 * the TrustKeeper ASVS mapper (`mapPolicyControlEvidence`).
 *
 * This module does not interpret arbitrary Rego, invoke OPA, choose a control
 * mapping table, access files or networks, verify signatures or digests, or
 * issue compliance verdicts. Only attributable violation records with exact
 * normalized source locations are forwarded to `mapPolicyControlEvidence`; all
 * conclusions retain the `model_inferred` ceiling.
 */
export const REGO_DECISION_OBSERVATIONS_VERSION = '1.0.0';

const MAX_INVENTORY_RULES = 1000;
const MAX_DECISIONS = 1000;
const MAX_PATH_LENGTH = 512;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/;
const VERSION_PATTERN = /^[A-Za-z0-9_@][A-Za-z0-9_@./:+-]{0,127}$/;

export type RegoDecisionOutcome = 'violation' | 'clear' | 'undefined' | 'failed';

export type RegoRuleCoverageStatus =
  'violation' | 'clear' | 'undefined' | 'failed' | 'missing' | 'conflicting' | 'unattributable';

export interface RegoRuleInventory {
  readonly policyBundle: string;
  readonly policyBundleRevision: string;
  readonly ruleIds: readonly string[];
}

export interface RegoRuleDecision {
  readonly ruleId: string;
  readonly outcome: RegoDecisionOutcome;
  readonly location?: PolicyObservationLocation;
  readonly policyBundle?: string;
  readonly policyBundleRevision?: string;
  readonly attributed?: boolean;
}

export interface RegoRuleCoverageEntry {
  readonly ruleId: string;
  readonly status: RegoRuleCoverageStatus;
}

export interface RegoDecisionObservationResult {
  readonly mapperVersion: typeof REGO_DECISION_OBSERVATIONS_VERSION;
  readonly policyMapperVersion: string;
  readonly mappingVersion: string;
  readonly revisions: PolicyMappingRevisions;
  readonly evidenceLevel: 'model_inferred';
  readonly evidence: { readonly source: 'model'; readonly tier: 0 };
  readonly mappedViolations: readonly MappedPolicyObservation[];
  readonly coverage: readonly RegoRuleCoverageEntry[];
  readonly unavailableCoverage: readonly RegoRuleCoverageEntry[];
  readonly unexpectedRuleIds: readonly string[];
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

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isDecisionOutcome(value: unknown): value is RegoDecisionOutcome {
  return value === 'violation' || value === 'clear' || value === 'undefined' || value === 'failed';
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeLocation(value: unknown): PolicyObservationLocation {
  if (!isRecord(value)) invalid();
  const rawPath = value.path;
  if (typeof rawPath !== 'string' || rawPath.length > MAX_PATH_LENGTH) invalid();
  let path: string;
  try {
    path = repositoryRelativePath(rawPath, 'invalid_input');
  } catch {
    invalid();
  }
  const { line, column, endLine, endColumn } = value;
  if (line !== undefined && !isPositiveInteger(line)) invalid();
  if (column !== undefined && (!isPositiveInteger(column) || line === undefined)) invalid();
  if (
    endLine !== undefined &&
    (!isPositiveInteger(endLine) || line === undefined || endLine < line)
  ) {
    invalid();
  }
  if (
    endColumn !== undefined &&
    (!isPositiveInteger(endColumn) ||
      endLine === undefined ||
      line === undefined ||
      (endLine === line && column !== undefined && endColumn < column))
  ) {
    invalid();
  }
  return {
    path,
    ...(line === undefined ? {} : { line }),
    ...(column === undefined ? {} : { column }),
    ...(endLine === undefined ? {} : { endLine }),
    ...(endColumn === undefined ? {} : { endColumn }),
  };
}

interface RuleAccumulator {
  status: RegoRuleCoverageStatus;
  observations: PolicyObservation[];
}

/**
 * Bridges normalized OPA/Rego per-rule decisions against an explicit rule
 * inventory and independently supplied policy bundle and standard revisions to
 * `mapPolicyControlEvidence`.
 *
 * Unavailable coverage (`undefined`, `failed`, `missing`, `conflicting`,
 * `unattributable`) is preserved separately from `clear` and attributable
 * `violation` results. Outputs always retain `evidenceLevel: 'model_inferred'`.
 */
export function bridgeRegoDecisionObservations(
  revisions: PolicyMappingRevisions,
  mappings: PolicyControlMappingTable,
  inventory: RegoRuleInventory,
  decisions: readonly RegoRuleDecision[],
): RegoDecisionObservationResult {
  if (
    !isRecord(revisions) ||
    !isIdentifier(revisions.policyBundle) ||
    !isVersionIdentifier(revisions.policyBundleRevision) ||
    !isIdentifier(revisions.standard) ||
    !isVersionIdentifier(revisions.standardRevision) ||
    !isRecord(inventory) ||
    !isIdentifier(inventory.policyBundle) ||
    !isVersionIdentifier(inventory.policyBundleRevision) ||
    inventory.policyBundle !== revisions.policyBundle ||
    inventory.policyBundleRevision !== revisions.policyBundleRevision ||
    !Array.isArray(inventory.ruleIds) ||
    inventory.ruleIds.length > MAX_INVENTORY_RULES ||
    !Array.isArray(decisions) ||
    decisions.length > MAX_DECISIONS
  ) {
    invalid();
  }

  const inventorySet = new Set<string>();
  const sortedRuleIds: string[] = [];
  for (let i = 0; i < inventory.ruleIds.length; i++) {
    if (!Object.hasOwn(inventory.ruleIds, i)) invalid();
    const ruleId = inventory.ruleIds[i];
    if (!isIdentifier(ruleId) || inventorySet.has(ruleId)) invalid();
    inventorySet.add(ruleId);
    sortedRuleIds.push(ruleId);
  }
  sortedRuleIds.sort(compareCodeUnits);

  const ruleState = new Map<string, RuleAccumulator>();
  const unexpectedSet = new Set<string>();

  for (let i = 0; i < decisions.length; i++) {
    if (!Object.hasOwn(decisions, i)) invalid();
    const decision = decisions[i];
    if (
      !isRecord(decision) ||
      !isIdentifier(decision.ruleId) ||
      !isDecisionOutcome(decision.outcome)
    ) {
      invalid();
    }

    if (decision.policyBundle !== undefined) {
      if (
        !isIdentifier(decision.policyBundle) ||
        decision.policyBundle !== revisions.policyBundle
      ) {
        invalid();
      }
    }

    if (decision.policyBundleRevision !== undefined) {
      if (
        !isVersionIdentifier(decision.policyBundleRevision) ||
        decision.policyBundleRevision !== revisions.policyBundleRevision
      ) {
        invalid();
      }
    }

    if (decision.attributed !== undefined && typeof decision.attributed !== 'boolean') {
      invalid();
    }

    let normalizedLocation: PolicyObservationLocation | undefined;
    if (decision.outcome === 'violation') {
      if (decision.location === undefined) invalid();
      normalizedLocation = normalizeLocation(decision.location);
      if (normalizedLocation.line === undefined) invalid();
    } else if (decision.location !== undefined) {
      normalizedLocation = normalizeLocation(decision.location);
    }

    if (!inventorySet.has(decision.ruleId)) {
      unexpectedSet.add(decision.ruleId);
      continue;
    }

    const entryStatus: RegoRuleCoverageStatus =
      decision.outcome === 'violation' && decision.attributed === false
        ? 'unattributable'
        : decision.outcome;

    const existing = ruleState.get(decision.ruleId);
    if (!existing) {
      ruleState.set(decision.ruleId, {
        status: entryStatus,
        observations:
          entryStatus === 'violation' && normalizedLocation !== undefined
            ? [{ ruleId: decision.ruleId, location: normalizedLocation }]
            : [],
      });
      continue;
    }

    if (existing.status !== entryStatus) {
      existing.status = 'conflicting';
      existing.observations = [];
      continue;
    }

    if (entryStatus === 'violation' && normalizedLocation !== undefined) {
      existing.observations.push({ ruleId: decision.ruleId, location: normalizedLocation });
    }
  }

  const coverage: RegoRuleCoverageEntry[] = [];
  const unavailableCoverage: RegoRuleCoverageEntry[] = [];
  const attributableViolations: PolicyObservation[] = [];

  for (const ruleId of sortedRuleIds) {
    const state = ruleState.get(ruleId);
    if (!state) {
      const missing: RegoRuleCoverageEntry = { ruleId, status: 'missing' };
      coverage.push(missing);
      unavailableCoverage.push(missing);
      continue;
    }

    const entry: RegoRuleCoverageEntry = { ruleId, status: state.status };
    coverage.push(entry);

    if (state.status === 'violation') {
      attributableViolations.push(...state.observations);
    } else if (state.status !== 'clear') {
      unavailableCoverage.push(entry);
    }
  }

  const mappingResult = mapPolicyControlEvidence(revisions, mappings, attributableViolations);
  const unexpectedRuleIds = [...unexpectedSet].sort(compareCodeUnits);

  return {
    mapperVersion: REGO_DECISION_OBSERVATIONS_VERSION,
    policyMapperVersion: mappingResult.mapperVersion,
    mappingVersion: mappingResult.mappingVersion,
    revisions: mappingResult.revisions,
    evidenceLevel: 'model_inferred',
    evidence: { source: 'model', tier: 0 },
    mappedViolations: mappingResult.results,
    coverage,
    unavailableCoverage,
    unexpectedRuleIds,
  };
}
