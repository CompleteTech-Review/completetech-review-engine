import { repositoryRelativePath } from './changed-lines.js';

/**
 * Offline TrustKeeper ASVS mapping step for already normalized policy observations.
 *
 * This module performs no policy execution, no signature or digest verification,
 * no file or network access, and emits no compliance verdict. Callers remain
 * responsible for sandboxed policy execution, provenance binding, supplying
 * independent policy bundle and standard revisions, normalizing observations,
 * and reviewing the rule-to-control mapping table.
 */
export const POLICY_CONTROL_MAPPING_VERSION = '1.0.0';

const MAX_OBSERVATIONS = 1000;
const MAX_MAPPINGS = 1000;
const MAX_CONTROLS_PER_MAPPING = 20;
const MAX_PATH_LENGTH = 512;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/;
const VERSION_PATTERN = /^[A-Za-z0-9_@][A-Za-z0-9_@./:+-]{0,127}$/;

export type PolicyControlMappingStatus = 'mapped' | 'unmapped' | 'ambiguous';

export interface PolicyMappingRevisions {
  readonly policyBundle: string;
  readonly policyBundleRevision: string;
  readonly standard: string;
  readonly standardRevision: string;
}

export interface PolicyControlMappingEntry {
  readonly policyBundle: string;
  readonly policyBundleRevision: string;
  readonly ruleId: string;
  readonly standard: string;
  readonly standardRevision: string;
  readonly controlIds: readonly string[];
}

export interface PolicyControlMappingTable {
  readonly version: string;
  readonly entries: readonly PolicyControlMappingEntry[];
}

export interface PolicyObservationLocation {
  readonly path: string;
  readonly line?: number;
  readonly column?: number;
  readonly endLine?: number;
  readonly endColumn?: number;
}

export interface PolicyObservation {
  readonly ruleId: string;
  readonly location: PolicyObservationLocation;
}

export interface MappedPolicyObservation {
  readonly ruleId: string;
  readonly location: PolicyObservationLocation;
  readonly status: PolicyControlMappingStatus;
  readonly controlIds: readonly string[];
  readonly evidenceLevel: 'model_inferred';
  readonly evidence: { readonly source: 'model'; readonly tier: 0 };
}

export interface PolicyControlMappingResult {
  readonly mapperVersion: typeof POLICY_CONTROL_MAPPING_VERSION;
  readonly mappingVersion: string;
  readonly revisions: PolicyMappingRevisions;
  readonly evidenceLevel: 'model_inferred';
  readonly evidence: { readonly source: 'model'; readonly tier: 0 };
  readonly results: readonly MappedPolicyObservation[];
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

function mappingKey(
  policyBundle: string,
  policyBundleRevision: string,
  standard: string,
  standardRevision: string,
  ruleId: string,
): string {
  return JSON.stringify([policyBundle, policyBundleRevision, standard, standardRevision, ruleId]);
}

function normalizeControlIds(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_CONTROLS_PER_MAPPING) invalid();
  const seen = new Set<string>();
  const controls: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (!Object.hasOwn(raw, i)) invalid();
    const id = raw[i];
    if (!isIdentifier(id) || seen.has(id)) invalid();
    seen.add(id);
    controls.push(id);
  }
  return controls.sort(compareCodeUnits);
}

function controlSetsEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function compareResults(a: MappedPolicyObservation, b: MappedPolicyObservation): number {
  return (
    compareCodeUnits(a.ruleId, b.ruleId) ||
    compareCodeUnits(a.location.path, b.location.path) ||
    (a.location.line ?? 0) - (b.location.line ?? 0) ||
    (a.location.column ?? 0) - (b.location.column ?? 0) ||
    (a.location.endLine ?? 0) - (b.location.endLine ?? 0) ||
    (a.location.endColumn ?? 0) - (b.location.endColumn ?? 0)
  );
}

type IndexedMapping =
  | { readonly kind: 'mapped'; readonly controlIds: readonly string[] }
  | { readonly kind: 'ambiguous' };

/**
 * Associates already normalized policy observations with explicit, versioned
 * rule-to-control mappings under independently supplied policy bundle and
 * standard revisions. All conclusions remain `model_inferred`.
 */
export function mapPolicyControlEvidence(
  revisions: PolicyMappingRevisions,
  mappings: PolicyControlMappingTable,
  observations: readonly PolicyObservation[],
): PolicyControlMappingResult {
  if (
    !isRecord(revisions) ||
    !isIdentifier(revisions.policyBundle) ||
    !isVersionIdentifier(revisions.policyBundleRevision) ||
    !isIdentifier(revisions.standard) ||
    !isVersionIdentifier(revisions.standardRevision) ||
    !isRecord(mappings) ||
    !isVersionIdentifier(mappings.version) ||
    !Array.isArray(mappings.entries) ||
    mappings.entries.length > MAX_MAPPINGS ||
    !Array.isArray(observations) ||
    observations.length > MAX_OBSERVATIONS
  ) {
    invalid();
  }

  const normalizedRevisions: PolicyMappingRevisions = {
    policyBundle: revisions.policyBundle,
    policyBundleRevision: revisions.policyBundleRevision,
    standard: revisions.standard,
    standardRevision: revisions.standardRevision,
  };

  const index = new Map<string, IndexedMapping>();
  for (let i = 0; i < mappings.entries.length; i++) {
    if (!Object.hasOwn(mappings.entries, i)) invalid();
    const entry = mappings.entries[i];
    if (
      !isRecord(entry) ||
      !isIdentifier(entry.policyBundle) ||
      !isVersionIdentifier(entry.policyBundleRevision) ||
      !isIdentifier(entry.ruleId) ||
      !isIdentifier(entry.standard) ||
      !isVersionIdentifier(entry.standardRevision)
    ) {
      invalid();
    }
    const controlIds = normalizeControlIds(entry.controlIds);
    const key = mappingKey(
      entry.policyBundle,
      entry.policyBundleRevision,
      entry.standard,
      entry.standardRevision,
      entry.ruleId,
    );
    const existing = index.get(key);
    if (!existing) {
      index.set(key, { kind: 'mapped', controlIds });
    } else if (existing.kind === 'mapped' && !controlSetsEqual(existing.controlIds, controlIds)) {
      index.set(key, { kind: 'ambiguous' });
    }
  }

  const results: MappedPolicyObservation[] = [];
  for (let i = 0; i < observations.length; i++) {
    if (!Object.hasOwn(observations, i)) invalid();
    const observation = observations[i];
    if (!isRecord(observation) || !isIdentifier(observation.ruleId)) invalid();
    const location = normalizeLocation(observation.location);
    const key = mappingKey(
      normalizedRevisions.policyBundle,
      normalizedRevisions.policyBundleRevision,
      normalizedRevisions.standard,
      normalizedRevisions.standardRevision,
      observation.ruleId,
    );
    const match = index.get(key);
    if (!match) {
      results.push({
        ruleId: observation.ruleId,
        location,
        status: 'unmapped',
        controlIds: [],
        evidenceLevel: 'model_inferred',
        evidence: { source: 'model', tier: 0 },
      });
    } else if (match.kind === 'ambiguous') {
      results.push({
        ruleId: observation.ruleId,
        location,
        status: 'ambiguous',
        controlIds: [],
        evidenceLevel: 'model_inferred',
        evidence: { source: 'model', tier: 0 },
      });
    } else {
      results.push({
        ruleId: observation.ruleId,
        location,
        status: 'mapped',
        controlIds: [...match.controlIds],
        evidenceLevel: 'model_inferred',
        evidence: { source: 'model', tier: 0 },
      });
    }
  }

  results.sort(compareResults);

  return {
    mapperVersion: POLICY_CONTROL_MAPPING_VERSION,
    mappingVersion: mappings.version,
    revisions: normalizedRevisions,
    evidenceLevel: 'model_inferred',
    evidence: { source: 'model', tier: 0 },
    results,
  };
}
