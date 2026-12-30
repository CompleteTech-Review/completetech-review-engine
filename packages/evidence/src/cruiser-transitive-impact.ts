import {
  ARCHITECTURE_TRANSITIVE_IMPACT_VERSION,
  compareArchitectureTransitiveImpact,
  type ArchitectureDependencyImpact,
} from './architecture-transitive-impact.js';
import {
  normalizeDependencyCruiserInventory,
  type DEPENDENCY_CRUISER_INVENTORY_VERSION,
  type DependencyCruiserIncompleteReason,
  type DependencyCruiserReportInput,
} from './dependency-cruiser-inventory.js';

/** Connects decoded dependency-cruiser inventories to transitive impact comparison for ArchGuard. */
export const CRUISER_TRANSITIVE_IMPACT_VERSION = '1.0.0';
const DEFAULT_DEPENDENCY_LIMIT = 1000;
const PATH_LIMIT = 512;

export interface CruiserTransitiveImpactInput {
  /** Explicitly identified target module that must exist in both snapshots. */
  readonly target: string;
  readonly base: DependencyCruiserReportInput;
  readonly head: DependencyCruiserReportInput;
  /** Optional output cap for returned dependencies (1..1000, default 1000). */
  readonly maxDependencies?: number;
}

export interface CruiserTransitiveImpactResult {
  readonly adapterVersion: typeof CRUISER_TRANSITIVE_IMPACT_VERSION;
  readonly inventoryAdapterVersion: typeof DEPENDENCY_CRUISER_INVENTORY_VERSION;
  readonly comparatorVersion: typeof ARCHITECTURE_TRANSITIVE_IMPACT_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly target: string;
  readonly complete: boolean;
  readonly incompleteReasons: {
    readonly base: readonly DependencyCruiserIncompleteReason[];
    readonly head: readonly DependencyCruiserIncompleteReason[];
  };
  readonly truncated: boolean;
  readonly totalDependencies: number;
  readonly dependencies: readonly ArchitectureDependencyImpact[];
}

const invalid = (): never => {
  throw new Error('invalid dependency-cruiser transitive impact input');
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validTarget(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= PATH_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

/**
 * Compares transitive dependencies reaching a retained target module across two
 * decoded dependency-cruiser reports without invoking dependency-cruiser.
 */
export function compareDependencyCruiserTransitiveImpact(
  input: CruiserTransitiveImpactInput,
): CruiserTransitiveImpactResult {
  if (!isRecord(input) || !validTarget(input.target)) return invalid();

  const rawLimit = input.maxDependencies;
  const limit =
    rawLimit === undefined
      ? DEFAULT_DEPENDENCY_LIMIT
      : typeof rawLimit === 'number' &&
          Number.isSafeInteger(rawLimit) &&
          rawLimit >= 1 &&
          rawLimit <= DEFAULT_DEPENDENCY_LIMIT
        ? rawLimit
        : invalid();

  const base = normalizeDependencyCruiserInventory(input.base);
  const head = normalizeDependencyCruiserInventory(input.head);
  const complete = base.complete && head.complete;

  if (!complete) {
    return {
      adapterVersion: CRUISER_TRANSITIVE_IMPACT_VERSION,
      inventoryAdapterVersion: base.adapterVersion,
      comparatorVersion: ARCHITECTURE_TRANSITIVE_IMPACT_VERSION,
      evidenceCeiling: 'static_tool',
      target: input.target,
      complete: false,
      incompleteReasons: {
        base: base.incompleteReasons,
        head: head.incompleteReasons,
      },
      truncated: false,
      totalDependencies: 0,
      dependencies: [],
    };
  }

  const baseHasTarget = base.modules.some((entry) => entry.module === input.target);
  const headHasTarget = head.modules.some((entry) => entry.module === input.target);
  if (!baseHasTarget || !headHasTarget) return invalid();

  const compared = compareArchitectureTransitiveImpact({
    target: input.target,
    base: base.modules,
    head: head.modules,
  });

  const totalDependencies = compared.dependencies.length;
  const truncated = totalDependencies > limit;
  const dependencies = truncated ? compared.dependencies.slice(0, limit) : compared.dependencies;

  return {
    adapterVersion: CRUISER_TRANSITIVE_IMPACT_VERSION,
    inventoryAdapterVersion: base.adapterVersion,
    comparatorVersion: compared.validatorVersion,
    evidenceCeiling: compared.evidenceCeiling,
    target: compared.target,
    complete: true,
    incompleteReasons: {
      base: base.incompleteReasons,
      head: head.incompleteReasons,
    },
    truncated,
    totalDependencies,
    dependencies,
  };
}
