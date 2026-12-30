import {
  normalizeDependencyCruiserInventory,
  type DependencyCruiserIncompleteReason,
  type DependencyCruiserReportInput,
} from './dependency-cruiser-inventory.js';
import {
  compareImportBoundaries,
  type DependencyCruiserViolation,
  type ImportBoundaryViolationDelta,
} from './import-boundary-delta.js';

/**
 * Connects the offline dependency-cruiser inventory adapter to the direct
 * import boundary comparator. It does not execute repository configuration,
 * run dependency-cruiser, or verify provenance.
 */
export const CRUISER_BOUNDARY_COMPARISON_VERSION = '1.0.0';
const VIOLATION_LIMIT = 10000;
const PATH_LIMIT = 512;
const RULE_LIMIT = 128;

export interface CruiserBoundarySnapshotInput {
  readonly report: DependencyCruiserReportInput;
  readonly violations: readonly DependencyCruiserViolation[];
}

export interface CruiserBoundaryComparisonInput {
  readonly base: CruiserBoundarySnapshotInput;
  readonly head: CruiserBoundarySnapshotInput;
}

export interface CruiserBoundaryComparisonResult {
  readonly adapterVersion: typeof CRUISER_BOUNDARY_COMPARISON_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly complete: boolean;
  readonly incompleteReasons: {
    readonly base: readonly DependencyCruiserIncompleteReason[];
    readonly head: readonly DependencyCruiserIncompleteReason[];
  };
  readonly violations: readonly ImportBoundaryViolationDelta[];
}

const invalid = (): never => {
  throw new Error('invalid cruiser boundary comparison');
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index++) {
    if (!Object.prototype.hasOwnProperty.call(value, index)) return false;
  }
  return true;
}

function validPath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= PATH_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function validRuleName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= RULE_LIMIT &&
    /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(value)
  );
}

function validateViolations(value: unknown): readonly DependencyCruiserViolation[] {
  if (!isDenseArray(value) || value.length > VIOLATION_LIMIT) return invalid();
  const normalized: DependencyCruiserViolation[] = [];
  for (const entry of value) {
    if (
      !isRecord(entry) ||
      !validRuleName(entry['rule']) ||
      !validPath(entry['source']) ||
      !validPath(entry['target'])
    ) {
      return invalid();
    }
    normalized.push({
      rule: entry['rule'],
      source: entry['source'],
      target: entry['target'],
    });
  }
  return normalized;
}

/**
 * Normalizes base and head dependency-cruiser reports once each and compares
 * their normalized rule violations only when both inventories are complete.
 */
export function compareCruiserBoundaries(
  input: CruiserBoundaryComparisonInput,
): CruiserBoundaryComparisonResult {
  if (!isRecord(input) || !isRecord(input.base) || !isRecord(input.head)) return invalid();

  const baseInventory = normalizeDependencyCruiserInventory(input.base.report);
  const headInventory = normalizeDependencyCruiserInventory(input.head.report);
  const baseViolations = validateViolations(input.base.violations);
  const headViolations = validateViolations(input.head.violations);

  const incompleteReasons = {
    base: baseInventory.incompleteReasons,
    head: headInventory.incompleteReasons,
  };
  const complete = baseInventory.complete && headInventory.complete;
  if (!complete) {
    return {
      adapterVersion: CRUISER_BOUNDARY_COMPARISON_VERSION,
      evidenceCeiling: 'static_tool',
      complete: false,
      incompleteReasons,
      violations: [],
    };
  }

  const delta = compareImportBoundaries({
    base: {
      complete: true,
      modules: baseInventory.modules,
      violations: baseViolations,
    },
    head: {
      complete: true,
      modules: headInventory.modules,
      violations: headViolations,
    },
  });

  return {
    adapterVersion: CRUISER_BOUNDARY_COMPARISON_VERSION,
    evidenceCeiling: 'static_tool',
    complete: true,
    incompleteReasons,
    violations: delta.violations,
  };
}
