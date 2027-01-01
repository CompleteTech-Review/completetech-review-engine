import { repositoryRelativePath } from './changed-lines.js';

export const ARIA_TREE_ACTIVE_BRANCH_VERSION = '1.0.0';
const MAX_NODES = 20_000;
const MAX_CHARACTERS = 1_000_000;
const IDENTIFIER = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/u;

export interface AriaTreeActiveBranchLocation {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}
export interface AriaTreeActiveBranchNode {
  readonly id: string;
  /** Caller-resolved owning treeitem; null identifies a top-level treeitem. */
  readonly parentId: string | null;
  readonly role: 'treeitem';
  readonly expanded: 'true' | 'false' | 'unknown';
  readonly location: AriaTreeActiveBranchLocation;
}
export interface AriaTreeActiveBranchSnapshot {
  readonly treeId: string;
  readonly complete: boolean;
  readonly ownershipComplete: boolean;
  readonly activeNodeId: string;
  readonly nodes: readonly AriaTreeActiveBranchNode[];
}
export interface AriaTreeActiveBranchInput {
  readonly mapping: { readonly version: string; readonly criteria: readonly string[] };
  readonly before: AriaTreeActiveBranchSnapshot;
  readonly after: AriaTreeActiveBranchSnapshot;
}
export type AriaTreeActiveBranchResult =
  | { readonly tree: string; readonly status: 'matching' }
  | {
      readonly tree: string;
      readonly status: 'unknown';
      readonly reason:
        | 'incomplete_snapshot'
        | 'incomplete_ownership'
        | 'active_node_changed'
        | 'missing_active_node'
        | 'unresolved_ownership'
        | 'cyclic_ownership'
        | 'unresolved_expanded_state';
    }
  | {
      readonly tree: string;
      readonly status: 'violation';
      readonly cause: 'ancestor_collapsed' | 'active_item_collapsed';
      readonly collapsedAncestor: string;
      readonly target: string;
    };
export interface AriaTreeActiveBranchObservation {
  readonly code: 'active_treeitem_under_collapsed_branch';
  readonly tree: string;
  readonly cause: 'ancestor_collapsed' | 'active_item_collapsed';
  readonly collapsedAncestor: string;
  readonly target: string;
  readonly controlLocation: AriaTreeActiveBranchLocation;
  readonly targetLocation: AriaTreeActiveBranchLocation;
  readonly wcag: readonly string[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

function invalid(): never {
  throw new Error('invalid normalized input');
}
function validLocation(location: AriaTreeActiveBranchLocation): boolean {
  if (
    !location ||
    typeof location.path !== 'string' ||
    location.path.length > 512 ||
    !Number.isSafeInteger(location.line) ||
    location.line < 1 ||
    (location.column !== undefined &&
      (!Number.isSafeInteger(location.column) || location.column < 1))
  )
    return false;
  try {
    repositoryRelativePath(location.path, 'invalid_input');
    return true;
  } catch {
    return false;
  }
}

/** Compares caller-resolved treeitem paths in two static snapshots. */
export function inspectAriaTreeActiveBranch(input: AriaTreeActiveBranchInput): {
  readonly validatorVersion: typeof ARIA_TREE_ACTIVE_BRANCH_VERSION;
  readonly mappingVersion: string;
  readonly results: readonly AriaTreeActiveBranchResult[];
  readonly observations: readonly AriaTreeActiveBranchObservation[];
  readonly evidenceCeiling: 'static_tool';
} {
  if (
    !input ||
    !input.mapping ||
    typeof input.mapping.version !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/u.test(input.mapping.version) ||
    !Array.isArray(input.mapping.criteria) ||
    input.mapping.criteria.length > 20 ||
    input.mapping.criteria.some(
      (criterion) =>
        typeof criterion !== 'string' ||
        !/^\d+\.\d+\.\d+$/u.test(criterion) ||
        criterion.length > 128,
    ) ||
    new Set(input.mapping.criteria).size !== input.mapping.criteria.length
  )
    invalid();

  const snapshots = [input.before, input.after];
  let nodeCount = 0;
  let chars =
    input.mapping.version.length + input.mapping.criteria.reduce((n, c) => n + c.length, 0);
  for (const snapshot of snapshots) {
    if (
      !snapshot ||
      !IDENTIFIER.test(snapshot.treeId) ||
      !IDENTIFIER.test(snapshot.activeNodeId) ||
      typeof snapshot.complete !== 'boolean' ||
      typeof snapshot.ownershipComplete !== 'boolean' ||
      !Array.isArray(snapshot.nodes)
    )
      invalid();
    nodeCount += snapshot.nodes.length;
    if (nodeCount > MAX_NODES) invalid();
    chars += snapshot.treeId.length + snapshot.activeNodeId.length;
    const ids = new Set<string>();
    for (const node of snapshot.nodes) {
      if (
        !node ||
        !IDENTIFIER.test(node.id) ||
        ids.has(node.id) ||
        !(
          node.parentId === null ||
          (typeof node.parentId === 'string' && IDENTIFIER.test(node.parentId))
        ) ||
        node.role !== 'treeitem' ||
        !['true', 'false', 'unknown'].includes(node.expanded) ||
        !validLocation(node.location)
      )
        invalid();
      ids.add(node.id);
      chars += node.id.length + (node.parentId?.length ?? 0) + node.location.path.length;
      if (chars > MAX_CHARACTERS) invalid();
    }
  }

  const before = input.before;
  const after = input.after;
  const base = { tree: after.treeId };
  const unknown = (reason: Extract<AriaTreeActiveBranchResult, { status: 'unknown' }>['reason']) =>
    ({ ...base, status: 'unknown', reason }) as const;
  if (before.treeId !== after.treeId) invalid();
  if (!before.complete || !after.complete)
    return {
      validatorVersion: ARIA_TREE_ACTIVE_BRANCH_VERSION,
      mappingVersion: input.mapping.version,
      results: [unknown('incomplete_snapshot')],
      observations: [],
      evidenceCeiling: 'static_tool',
    };
  if (!before.ownershipComplete || !after.ownershipComplete)
    return {
      validatorVersion: ARIA_TREE_ACTIVE_BRANCH_VERSION,
      mappingVersion: input.mapping.version,
      results: [unknown('incomplete_ownership')],
      observations: [],
      evidenceCeiling: 'static_tool',
    };
  if (before.activeNodeId !== after.activeNodeId)
    return {
      validatorVersion: ARIA_TREE_ACTIVE_BRANCH_VERSION,
      mappingVersion: input.mapping.version,
      results: [unknown('active_node_changed')],
      observations: [],
      evidenceCeiling: 'static_tool',
    };
  const beforeNodes = new Map(before.nodes.map((node) => [node.id, node]));
  const afterNodes = new Map(after.nodes.map((node) => [node.id, node]));
  const activeId = after.activeNodeId;
  if (!beforeNodes.has(activeId) || !afterNodes.has(activeId))
    return {
      validatorVersion: ARIA_TREE_ACTIVE_BRANCH_VERSION,
      mappingVersion: input.mapping.version,
      results: [unknown('missing_active_node')],
      observations: [],
      evidenceCeiling: 'static_tool',
    };

  type Path = {
    nodes: AriaTreeActiveBranchNode[];
    reason?: 'unresolved_ownership' | 'cyclic_ownership';
  };
  const resolve = (start: string, nodes: Map<string, AriaTreeActiveBranchNode>): Path => {
    const path: AriaTreeActiveBranchNode[] = [];
    const seen = new Set<string>();
    let current: string | null = start;
    while (current !== null) {
      if (seen.has(current)) return { nodes: path, reason: 'cyclic_ownership' };
      seen.add(current);
      const item = nodes.get(current);
      if (!item) return { nodes: path, reason: 'unresolved_ownership' };
      path.push(item);
      current = item.parentId;
    }
    return { nodes: path };
  };
  const oldPath = resolve(activeId, beforeNodes);
  const newPath = resolve(activeId, afterNodes);
  const pathError = oldPath.reason ?? newPath.reason;
  if (pathError)
    return {
      validatorVersion: ARIA_TREE_ACTIVE_BRANCH_VERSION,
      mappingVersion: input.mapping.version,
      results: [unknown(pathError)],
      observations: [],
      evidenceCeiling: 'static_tool',
    };
  const collapsed = newPath.nodes.find((item) => item.expanded === 'false');
  if (!collapsed && newPath.nodes.some((item) => item.expanded === 'unknown'))
    return {
      validatorVersion: ARIA_TREE_ACTIVE_BRANCH_VERSION,
      mappingVersion: input.mapping.version,
      results: [unknown('unresolved_expanded_state')],
      observations: [],
      evidenceCeiling: 'static_tool',
    };
  if (!collapsed)
    return {
      validatorVersion: ARIA_TREE_ACTIVE_BRANCH_VERSION,
      mappingVersion: input.mapping.version,
      results: [{ ...base, status: 'matching' }],
      observations: [],
      evidenceCeiling: 'static_tool',
    };
  const target = afterNodes.get(activeId)!;
  const cause = collapsed.id === activeId ? 'active_item_collapsed' : 'ancestor_collapsed';
  return {
    validatorVersion: ARIA_TREE_ACTIVE_BRANCH_VERSION,
    mappingVersion: input.mapping.version,
    results: [
      { ...base, status: 'violation', cause, collapsedAncestor: collapsed.id, target: activeId },
    ],
    observations: [
      {
        code: 'active_treeitem_under_collapsed_branch',
        tree: after.treeId,
        cause,
        collapsedAncestor: collapsed.id,
        target: activeId,
        controlLocation: collapsed.location,
        targetLocation: target.location,
        wcag: [...input.mapping.criteria],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ],
    evidenceCeiling: 'static_tool',
  };
}
