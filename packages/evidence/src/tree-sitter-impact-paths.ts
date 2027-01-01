import {
  compareArchitectureTransitiveImpact,
  type ARCHITECTURE_TRANSITIVE_IMPACT_VERSION,
  type ArchitectureDependencyImpact,
} from './architecture-transitive-impact.js';
import {
  projectTreeSitterImportGraph,
  type TreeSitterImportIncompleteReason,
  type TreeSitterImportInventoryInput,
} from './tree-sitter-import-inventory.js';

/** Revision-bound bridge from extracted imports to transitive impact paths. */
export const TREE_SITTER_IMPACT_PATHS_VERSION = '1.0.0';

export interface TreeSitterImpactPathsInput {
  readonly target: string;
  readonly expectedBaseRevision: string;
  readonly expectedHeadRevision: string;
  readonly base: TreeSitterImportInventoryInput;
  readonly head: TreeSitterImportInventoryInput;
}

export type TreeSitterImpactPathsComparison =
  | {
      readonly adapterVersion: typeof TREE_SITTER_IMPACT_PATHS_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly trustedPinned: true;
      readonly status: 'compared';
      readonly baseRevision: string;
      readonly headRevision: string;
      readonly validatorVersion: typeof ARCHITECTURE_TRANSITIVE_IMPACT_VERSION;
      readonly target: string;
      readonly dependencies: readonly ArchitectureDependencyImpact[];
    }
  | {
      readonly adapterVersion: typeof TREE_SITTER_IMPACT_PATHS_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly trustedPinned: boolean;
      readonly status: 'incomplete';
      readonly baseRevision: string;
      readonly headRevision: string;
      readonly baseIncompleteReasons: readonly TreeSitterImportIncompleteReason[];
      readonly headIncompleteReasons: readonly TreeSitterImportIncompleteReason[];
      readonly reason: 'incomplete_graph' | 'untrusted_or_unpinned' | 'revision_mismatch';
      readonly dependencies: null;
    }
  | {
      readonly adapterVersion: typeof TREE_SITTER_IMPACT_PATHS_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly trustedPinned: true;
      readonly status: 'missing_target';
      readonly baseRevision: string;
      readonly headRevision: string;
      readonly missingFrom: 'base' | 'head' | 'both';
      readonly target: string;
      readonly dependencies: null;
    };

const invalid = (): never => {
  throw new Error('invalid tree-sitter impact paths input');
};
const validName = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 512 &&
  /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
  value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
const validRevision = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 128 &&
  /^[A-Za-z0-9_./:-]+$/.test(value);

/** Compares only complete, trusted, pinned graphs bound to independently expected revisions. */
export function compareTreeSitterImpactPaths(
  input: TreeSitterImpactPathsInput,
): TreeSitterImpactPathsComparison {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  if (!validName(input.target)) return invalid();
  if (!validRevision(input.expectedBaseRevision) || !validRevision(input.expectedHeadRevision))
    return invalid();

  const base = projectTreeSitterImportGraph(input.base);
  const head = projectTreeSitterImportGraph(input.head);
  const trustedPinned = base.trustedPinned && head.trustedPinned;
  const common = {
    adapterVersion: TREE_SITTER_IMPACT_PATHS_VERSION as typeof TREE_SITTER_IMPACT_PATHS_VERSION,
    evidenceCeiling: 'static_tool' as const,
    trustedPinned,
    baseRevision: base.revision,
    headRevision: head.revision,
  };

  if (!base.complete || !head.complete) {
    return {
      ...common,
      status: 'incomplete',
      baseIncompleteReasons: base.incompleteReasons,
      headIncompleteReasons: head.incompleteReasons,
      reason: 'incomplete_graph',
      dependencies: null,
    };
  }
  if (!trustedPinned) {
    return {
      ...common,
      status: 'incomplete',
      baseIncompleteReasons: [],
      headIncompleteReasons: [],
      reason: 'untrusted_or_unpinned',
      dependencies: null,
    };
  }
  if (
    base.revision !== input.expectedBaseRevision ||
    head.revision !== input.expectedHeadRevision
  ) {
    return {
      ...common,
      status: 'incomplete',
      baseIncompleteReasons: [],
      headIncompleteReasons: [],
      reason: 'revision_mismatch',
      dependencies: null,
    };
  }

  const baseHasTarget = base.modules.some((record) => record.module === input.target);
  const headHasTarget = head.modules.some((record) => record.module === input.target);
  if (!baseHasTarget || !headHasTarget) {
    return {
      ...common,
      trustedPinned: true,
      status: 'missing_target',
      missingFrom: !baseHasTarget && !headHasTarget ? 'both' : !baseHasTarget ? 'base' : 'head',
      target: input.target,
      dependencies: null,
    };
  }

  const impact = compareArchitectureTransitiveImpact({
    target: input.target,
    base: base.modules,
    head: head.modules,
  });
  return {
    ...common,
    trustedPinned: true,
    status: 'compared',
    validatorVersion: impact.validatorVersion,
    target: impact.target,
    dependencies: impact.dependencies,
  };
}
