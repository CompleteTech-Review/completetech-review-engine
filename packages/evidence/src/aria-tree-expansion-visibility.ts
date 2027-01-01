import {
  ARIA_RULE_EVIDENCE_MAX_ITEMS,
  mapAriaRuleEvidence,
  type AriaExecutionProvenance,
  type AriaLocation,
  type AriaRuleMapping,
} from './aria-rule-evidence.js';
import { repositoryRelativePath } from './changed-lines.js';

/**
 * Bounded offline comparator for normalized ARIA tree and treeitem observations.
 * Detects retained expanded ancestor treeitems whose previously exposed child
 * treeitem is now hidden by an intervening group. Executes no browser, DOM,
 * linter, or screen reader, and makes no runtime accessibility claim.
 */
export const ARIA_TREE_EXPANSION_VISIBILITY_VERSION = '1.0.0';
export const ARIA_TREE_EXPANSION_VISIBILITY_RULE = 'aria/tree-expansion-visibility';
export const ARIA_TREE_EXPANSION_VISIBILITY_MAX_TREES = 200;
export const ARIA_TREE_EXPANSION_VISIBILITY_MAX_NODES_PER_TREE = 1000;
export const ARIA_TREE_EXPANSION_VISIBILITY_MAX_TOTAL_NODES = 2000;
export const ARIA_TREE_EXPANSION_VISIBILITY_MAX_OWNERS_PER_NODE = 16;
export const ARIA_TREE_EXPANSION_VISIBILITY_MAX_PATH_DEPTH = 128;
export const ARIA_TREE_EXPANSION_VISIBILITY_MAX_CHARACTERS = 1_000_000;

const IDENTIFIER = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/u;
const VALID_ROLES = ['tree', 'treeitem', 'group', 'other'] as const;
const VALID_OWNERSHIP = ['explicit', 'ambiguous', 'unknown'] as const;
const VALID_EXPANDED = ['true', 'false', 'unset', 'unknown'] as const;
const VALID_VISIBILITY = ['visible', 'hidden', 'unknown'] as const;

export type AriaTreeNodeRole = (typeof VALID_ROLES)[number];
export type AriaTreeOwnershipEvidence = (typeof VALID_OWNERSHIP)[number];
export type AriaTreeExpandedState = (typeof VALID_EXPANDED)[number];
export type AriaTreeVisibilityState = (typeof VALID_VISIBILITY)[number];

export interface AriaTreeNodeObservation {
  readonly id: string;
  readonly role: AriaTreeNodeRole;
  /** Caller-normalized explicit owners (DOM parent or aria-owns). Empty for root tree nodes. */
  readonly ownerIds: readonly string[];
  readonly ownership: AriaTreeOwnershipEvidence;
  /** Explicit aria-expanded evidence for treeitem nodes. */
  readonly expanded?: AriaTreeExpandedState;
  readonly visibility: AriaTreeVisibilityState;
  readonly location: AriaLocation;
}

export interface AriaTreeObservation {
  readonly document: string;
  readonly treeScope: string;
  readonly treeId: string;
  readonly complete: boolean;
  readonly nodes: readonly AriaTreeNodeObservation[];
}

export interface AriaTreeSnapshot {
  readonly snapshotId: string;
  readonly complete: boolean;
  readonly trees: readonly AriaTreeObservation[];
}

export interface AriaTreeExpansionVisibilityInput {
  readonly provenance: AriaExecutionProvenance;
  readonly mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] };
  readonly before: AriaTreeSnapshot;
  readonly after: AriaTreeSnapshot;
  readonly rule?: string;
}

export interface AriaTreeExpansionVisibilityDiagnostic {
  readonly rule: string;
  readonly mapping: 'mapped' | 'unmapped';
  readonly findingType?: 'semantics' | 'aria';
  readonly wcag: readonly string[];
  readonly document: string;
  readonly treeScope: string;
  readonly treeId: string;
  readonly treeitemId: string;
  readonly childId: string;
  readonly hidingGroupId: string;
  /** Primary diagnostic location (the retained expanded treeitem), matching AriaRuleDiagnostic. */
  readonly location: AriaLocation;
  readonly treeitemLocation: AriaLocation;
  readonly childLocation: AriaLocation;
  readonly hidingGroupLocation: AriaLocation;
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export type AriaTreeExpansionVisibilityInconclusiveReason =
  | 'incomplete_tree'
  | 'ownership_ambiguity'
  | 'unknown_ownership'
  | 'missing_owner'
  | 'ownership_cycle'
  | 'unknown_expanded_state'
  | 'incomplete_visibility_chain';

export interface AriaTreeExpansionVisibilityInconclusive {
  readonly status: 'inconclusive';
  readonly side: 'before' | 'after' | 'both';
  readonly document: string;
  readonly treeScope: string;
  readonly treeId: string;
  readonly childId: string;
  readonly location: AriaLocation;
  readonly reason: AriaTreeExpansionVisibilityInconclusiveReason;
  readonly nodeId?: string;
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export interface AriaTreeExpansionVisibilityResult {
  readonly validatorVersion: typeof ARIA_TREE_EXPANSION_VISIBILITY_VERSION;
  readonly mappingVersion: string;
  readonly rule: string;
  readonly status: 'complete' | 'inconclusive';
  readonly diagnostics: readonly AriaTreeExpansionVisibilityDiagnostic[];
  readonly inconclusive: readonly AriaTreeExpansionVisibilityInconclusive[];
  readonly evidenceCeiling: 'static_tool';
}

interface IndexedTree {
  readonly document: string;
  readonly treeScope: string;
  readonly treeId: string;
  readonly complete: boolean;
  readonly nodes: readonly AriaTreeNodeObservation[];
  readonly byId: ReadonlyMap<string, AriaTreeNodeObservation>;
}

interface IndexedSnapshot {
  readonly snapshotId: string;
  readonly complete: boolean;
  readonly trees: ReadonlyMap<string, IndexedTree>;
}

interface PendingDefect {
  readonly document: string;
  readonly treeScope: string;
  readonly treeId: string;
  readonly treeitemId: string;
  readonly childId: string;
  readonly hidingGroupId: string;
  readonly treeitemLocation: AriaLocation;
  readonly childLocation: AriaLocation;
  readonly hidingGroupLocation: AriaLocation;
}

type PathResolution =
  | { readonly kind: 'ok'; readonly path: readonly AriaTreeNodeObservation[] }
  | {
      readonly kind: 'inconclusive';
      readonly reason:
        'ownership_ambiguity' | 'unknown_ownership' | 'missing_owner' | 'ownership_cycle';
      readonly nodeId: string;
    };

function invalid(): never {
  throw new Error('invalid normalized input');
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function validLabel(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    !hasControlCharacter(value)
  );
}

function validIdentifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function normalizeLocation(value: unknown): AriaLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const loc = value as AriaLocation;
  if (
    typeof loc.path !== 'string' ||
    loc.path.length > 512 ||
    !positive(loc.line) ||
    (loc.column !== undefined && !positive(loc.column)) ||
    (loc.endLine !== undefined && (!positive(loc.endLine) || loc.endLine < loc.line)) ||
    (loc.endColumn !== undefined &&
      (!positive(loc.endColumn) ||
        loc.endLine === undefined ||
        (loc.endLine === loc.line && loc.column !== undefined && loc.endColumn < loc.column)))
  )
    invalid();

  let path: string;
  try {
    path = repositoryRelativePath(loc.path, 'invalid_input');
  } catch {
    invalid();
  }

  return {
    path,
    line: loc.line,
    ...(loc.column === undefined ? {} : { column: loc.column }),
    ...(loc.endLine === undefined ? {} : { endLine: loc.endLine }),
    ...(loc.endColumn === undefined ? {} : { endColumn: loc.endColumn }),
  };
}

function cloneLocation(loc: AriaLocation): AriaLocation {
  return {
    path: loc.path,
    line: loc.line,
    ...(loc.column === undefined ? {} : { column: loc.column }),
    ...(loc.endLine === undefined ? {} : { endLine: loc.endLine }),
    ...(loc.endColumn === undefined ? {} : { endColumn: loc.endColumn }),
  };
}

function treeKey(document: string, treeScope: string, treeId: string): string {
  return JSON.stringify([document, treeScope, treeId]);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function indexSnapshot(snapshot: AriaTreeSnapshot, budget: { chars: number }): IndexedSnapshot {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    !validIdentifier(snapshot.snapshotId) ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.trees) ||
    snapshot.trees.length > ARIA_TREE_EXPANSION_VISIBILITY_MAX_TREES
  )
    invalid();

  budget.chars += snapshot.snapshotId.length;
  if (budget.chars > ARIA_TREE_EXPANSION_VISIBILITY_MAX_CHARACTERS) invalid();

  const trees = new Map<string, IndexedTree>();
  let totalNodes = 0;

  for (let i = 0; i < snapshot.trees.length; i++) {
    if (!Object.hasOwn(snapshot.trees, i)) invalid();
    const tree = snapshot.trees[i];
    if (
      !tree ||
      typeof tree !== 'object' ||
      Array.isArray(tree) ||
      !validLabel(tree.document) ||
      !validLabel(tree.treeScope) ||
      !validLabel(tree.treeId) ||
      typeof tree.complete !== 'boolean' ||
      !Array.isArray(tree.nodes) ||
      tree.nodes.length > ARIA_TREE_EXPANSION_VISIBILITY_MAX_NODES_PER_TREE
    )
      invalid();

    totalNodes += tree.nodes.length;
    budget.chars += tree.document.length + tree.treeScope.length + tree.treeId.length;
    if (
      totalNodes > ARIA_TREE_EXPANSION_VISIBILITY_MAX_TOTAL_NODES ||
      budget.chars > ARIA_TREE_EXPANSION_VISIBILITY_MAX_CHARACTERS
    )
      invalid();

    const key = treeKey(tree.document, tree.treeScope, tree.treeId);
    if (trees.has(key)) invalid();

    const byId = new Map<string, AriaTreeNodeObservation>();
    const normalizedNodes: AriaTreeNodeObservation[] = [];

    for (let j = 0; j < tree.nodes.length; j++) {
      if (!Object.hasOwn(tree.nodes, j)) invalid();
      const node = tree.nodes[j];
      if (
        !node ||
        typeof node !== 'object' ||
        Array.isArray(node) ||
        !validLabel(node.id) ||
        byId.has(node.id) ||
        !VALID_ROLES.includes(node.role) ||
        !Array.isArray(node.ownerIds) ||
        node.ownerIds.length > ARIA_TREE_EXPANSION_VISIBILITY_MAX_OWNERS_PER_NODE ||
        !VALID_OWNERSHIP.includes(node.ownership) ||
        !VALID_VISIBILITY.includes(node.visibility) ||
        (node.expanded !== undefined &&
          (node.role !== 'treeitem' || !VALID_EXPANDED.includes(node.expanded)))
      )
        invalid();

      const ownerIds: string[] = [];
      const seenOwners = new Set<string>();
      for (let k = 0; k < node.ownerIds.length; k++) {
        if (!Object.hasOwn(node.ownerIds, k)) invalid();
        const ownerId = node.ownerIds[k];
        if (!validLabel(ownerId) || seenOwners.has(ownerId)) invalid();
        seenOwners.add(ownerId);
        ownerIds.push(ownerId);
        budget.chars += ownerId.length;
      }

      const location = normalizeLocation(node.location);
      budget.chars += node.id.length + location.path.length;
      if (budget.chars > ARIA_TREE_EXPANSION_VISIBILITY_MAX_CHARACTERS) invalid();

      const normalized: AriaTreeNodeObservation = {
        id: node.id,
        role: node.role,
        ownerIds,
        ownership: node.ownership,
        ...(node.expanded === undefined ? {} : { expanded: node.expanded }),
        visibility: node.visibility,
        location,
      };
      byId.set(normalized.id, normalized);
      normalizedNodes.push(normalized);
    }

    trees.set(key, {
      document: tree.document,
      treeScope: tree.treeScope,
      treeId: tree.treeId,
      complete: tree.complete,
      nodes: normalizedNodes,
      byId,
    });
  }

  return { snapshotId: snapshot.snapshotId, complete: snapshot.complete, trees };
}

function resolvePath(
  start: AriaTreeNodeObservation,
  byId: ReadonlyMap<string, AriaTreeNodeObservation>,
): PathResolution {
  const visited = new Set<string>();
  const reversed: AriaTreeNodeObservation[] = [];
  let current: AriaTreeNodeObservation = start;

  for (;;) {
    if (visited.has(current.id)) {
      return { kind: 'inconclusive', reason: 'ownership_cycle', nodeId: current.id };
    }
    if (reversed.length >= ARIA_TREE_EXPANSION_VISIBILITY_MAX_PATH_DEPTH) {
      invalid();
    }
    visited.add(current.id);
    reversed.push(current);

    if (current.ownership === 'ambiguous') {
      return { kind: 'inconclusive', reason: 'ownership_ambiguity', nodeId: current.id };
    }
    if (current.ownership === 'unknown') {
      return { kind: 'inconclusive', reason: 'unknown_ownership', nodeId: current.id };
    }
    if (current.ownerIds.length > 1) {
      return { kind: 'inconclusive', reason: 'ownership_ambiguity', nodeId: current.id };
    }
    if (current.role === 'tree') {
      reversed.reverse();
      return { kind: 'ok', path: reversed };
    }
    if (current.ownerIds.length === 0) {
      return { kind: 'inconclusive', reason: 'missing_owner', nodeId: current.id };
    }
    const parentId = current.ownerIds[0]!;
    const parent = byId.get(parentId);
    if (!parent) {
      return { kind: 'inconclusive', reason: 'missing_owner', nodeId: current.id };
    }
    current = parent;
  }
}

function makeInconclusive(
  tree: Pick<IndexedTree, 'document' | 'treeScope' | 'treeId'>,
  childId: string,
  location: AriaLocation,
  side: 'before' | 'after' | 'both',
  reason: AriaTreeExpansionVisibilityInconclusiveReason,
  nodeId?: string,
): AriaTreeExpansionVisibilityInconclusive {
  return {
    status: 'inconclusive',
    side,
    document: tree.document,
    treeScope: tree.treeScope,
    treeId: tree.treeId,
    childId,
    location: cloneLocation(location),
    reason,
    ...(nodeId === undefined ? {} : { nodeId }),
    evidenceLevel: 'static_tool',
    evidence: { source: 'static_tool', tier: 0 },
  };
}

function mapDiagnostics(
  provenance: AriaExecutionProvenance,
  mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] },
  rule: string,
  defects: readonly PendingDefect[],
): AriaTreeExpansionVisibilityDiagnostic[] {
  const diagnostics: AriaTreeExpansionVisibilityDiagnostic[] = [];
  for (let offset = 0; offset < defects.length; offset += ARIA_RULE_EVIDENCE_MAX_ITEMS) {
    const slice = defects.slice(offset, offset + ARIA_RULE_EVIDENCE_MAX_ITEMS);
    const mapped = mapAriaRuleEvidence(
      provenance,
      mappings,
      slice.map((defect) => ({ rule, location: defect.treeitemLocation })),
    ).diagnostics;
    for (let i = 0; i < slice.length; i++) {
      const defect = slice[i]!;
      const ruleDiagnostic = mapped[i]!;
      diagnostics.push({
        rule: ruleDiagnostic.rule,
        mapping: ruleDiagnostic.mapping,
        ...(ruleDiagnostic.findingType === undefined
          ? {}
          : { findingType: ruleDiagnostic.findingType }),
        wcag: [...ruleDiagnostic.wcag],
        document: defect.document,
        treeScope: defect.treeScope,
        treeId: defect.treeId,
        treeitemId: defect.treeitemId,
        childId: defect.childId,
        hidingGroupId: defect.hidingGroupId,
        location: cloneLocation(ruleDiagnostic.location),
        treeitemLocation: cloneLocation(ruleDiagnostic.location),
        childLocation: cloneLocation(defect.childLocation),
        hidingGroupLocation: cloneLocation(defect.hidingGroupLocation),
        evidenceLevel: ruleDiagnostic.evidenceLevel,
        evidence: ruleDiagnostic.evidence,
      });
    }
  }
  return diagnostics;
}

/**
 * Compares normalized before/after tree and treeitem observations for retained
 * expanded ancestor treeitems whose previously exposed child treeitem is now
 * hidden by an intervening group.
 */
export function compareAriaTreeExpansionVisibility(
  input: AriaTreeExpansionVisibilityInput,
): AriaTreeExpansionVisibilityResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid();
  const rule = input.rule ?? ARIA_TREE_EXPANSION_VISIBILITY_RULE;
  if (!validIdentifier(rule)) invalid();

  // Validate provenance and WCAG mapping snapshot via the shared ARIA rule mapper.
  const baseMapping = mapAriaRuleEvidence(input.provenance, input.mappings, []);

  const budget = { chars: rule.length };
  const before = indexSnapshot(input.before, budget);
  const after = indexSnapshot(input.after, budget);

  const pendingDefects: PendingDefect[] = [];
  const inconclusive: AriaTreeExpansionVisibilityInconclusive[] = [];

  for (const [key, beforeTree] of before.trees.entries()) {
    const afterTree = after.trees.get(key);

    if (!afterTree) {
      if (after.complete) continue;
      for (const beforeNode of beforeTree.nodes) {
        if (beforeNode.role !== 'treeitem') continue;
        const resolved = resolvePath(beforeNode, beforeTree.byId);
        if (resolved.kind === 'ok') {
          const ancestors = resolved.path.slice(0, -1).filter((node) => node.role === 'treeitem');
          if (ancestors.length === 0) continue;
        }
        inconclusive.push(
          makeInconclusive(
            beforeTree,
            beforeNode.id,
            beforeNode.location,
            before.complete && beforeTree.complete ? 'after' : 'both',
            'incomplete_tree',
          ),
        );
      }
      continue;
    }

    const beforeIncomplete = !before.complete || !beforeTree.complete;
    const afterIncomplete = !after.complete || !afterTree.complete;

    for (const beforeNode of beforeTree.nodes) {
      if (beforeNode.role !== 'treeitem') continue;

      const afterNode = afterTree.byId.get(beforeNode.id);

      if (beforeIncomplete || afterIncomplete) {
        const resolved = resolvePath(beforeNode, beforeTree.byId);
        if (resolved.kind === 'ok') {
          const ancestors = resolved.path.slice(0, -1).filter((node) => node.role === 'treeitem');
          if (ancestors.length === 0) continue;
        }
        if (!afterNode && !afterIncomplete) continue;
        const side: 'before' | 'after' | 'both' =
          beforeIncomplete && afterIncomplete ? 'both' : beforeIncomplete ? 'before' : 'after';
        inconclusive.push(
          makeInconclusive(
            beforeTree,
            beforeNode.id,
            afterNode ? afterNode.location : beforeNode.location,
            side,
            'incomplete_tree',
          ),
        );
        continue;
      }

      if (!afterNode || afterNode.role !== 'treeitem') continue;

      const beforeResolved = resolvePath(beforeNode, beforeTree.byId);
      if (beforeResolved.kind === 'inconclusive') {
        const afterResolved = resolvePath(afterNode, afterTree.byId);
        const side: 'before' | 'both' =
          afterResolved.kind === 'inconclusive' && afterResolved.reason === beforeResolved.reason
            ? 'both'
            : 'before';
        inconclusive.push(
          makeInconclusive(
            beforeTree,
            beforeNode.id,
            afterNode.location,
            side,
            beforeResolved.reason,
            beforeResolved.nodeId,
          ),
        );
        continue;
      }

      const beforePath = beforeResolved.path;
      const beforeAncestors = beforePath.slice(0, -1).filter((node) => node.role === 'treeitem');
      if (beforeAncestors.length === 0) continue;

      // Exclude children that were not exposed in the baseline snapshot.
      if (beforeAncestors.some((ancestor) => ancestor.expanded === 'false')) continue;
      if (beforePath.some((node) => node.visibility === 'hidden')) continue;

      const beforeUnknownExpanded = beforeAncestors.find(
        (ancestor) => ancestor.expanded !== 'true',
      );
      if (beforeUnknownExpanded) {
        inconclusive.push(
          makeInconclusive(
            beforeTree,
            beforeNode.id,
            beforeNode.location,
            'before',
            'unknown_expanded_state',
            beforeUnknownExpanded.id,
          ),
        );
        continue;
      }

      const beforeUnknownVisibility = beforePath.find((node) => node.visibility === 'unknown');
      if (beforeUnknownVisibility) {
        inconclusive.push(
          makeInconclusive(
            beforeTree,
            beforeNode.id,
            beforeNode.location,
            'before',
            'incomplete_visibility_chain',
            beforeUnknownVisibility.id,
          ),
        );
        continue;
      }

      const beforeParentTreeitem = beforeAncestors[beforeAncestors.length - 1]!;
      const beforeTreeRoot = beforePath[0]!;

      const afterResolved = resolvePath(afterNode, afterTree.byId);
      if (afterResolved.kind === 'inconclusive') {
        inconclusive.push(
          makeInconclusive(
            afterTree,
            afterNode.id,
            afterNode.location,
            'after',
            afterResolved.reason,
            afterResolved.nodeId,
          ),
        );
        continue;
      }

      const afterPath = afterResolved.path;
      const afterTreeRoot = afterPath[0]!;
      const afterAncestors = afterPath.slice(0, -1).filter((node) => node.role === 'treeitem');
      const afterParentTreeitem = afterAncestors[afterAncestors.length - 1];

      // Exclude children moved to another parent treeitem or another root tree.
      if (
        afterTreeRoot.id !== beforeTreeRoot.id ||
        !afterParentTreeitem ||
        afterParentTreeitem.id !== beforeParentTreeitem.id
      ) {
        continue;
      }

      // Exclude legitimate collapsed branches (including any collapsed intermediate treeitem).
      if (afterAncestors.some((ancestor) => ancestor.expanded === 'false')) continue;

      // Require explicit expanded state evidence on all ancestor treeitems along the path.
      const afterUnknownExpanded = afterAncestors.find((ancestor) => ancestor.expanded !== 'true');
      if (afterUnknownExpanded) {
        inconclusive.push(
          makeInconclusive(
            afterTree,
            afterNode.id,
            afterNode.location,
            'after',
            'unknown_expanded_state',
            afterUnknownExpanded.id,
          ),
        );
        continue;
      }

      // Require explicit visibility evidence along the full path.
      const afterUnknownVisibility = afterPath.find((node) => node.visibility === 'unknown');
      if (afterUnknownVisibility) {
        inconclusive.push(
          makeInconclusive(
            afterTree,
            afterNode.id,
            afterNode.location,
            'after',
            'incomplete_visibility_chain',
            afterUnknownVisibility.id,
          ),
        );
        continue;
      }

      // Exclude when the tree root or retained expanded treeitem itself is hidden.
      if (afterTreeRoot.visibility === 'hidden' || afterParentTreeitem.visibility === 'hidden') {
        continue;
      }

      const parentIndex = afterPath.lastIndexOf(afterParentTreeitem);
      const intervening = afterPath.slice(parentIndex + 1, -1);
      const firstHidingGroup = intervening.find(
        (node) => node.role === 'group' && node.visibility === 'hidden',
      );
      if (!firstHidingGroup) continue;

      pendingDefects.push({
        document: afterTree.document,
        treeScope: afterTree.treeScope,
        treeId: afterTree.treeId,
        treeitemId: afterParentTreeitem.id,
        childId: afterNode.id,
        hidingGroupId: firstHidingGroup.id,
        treeitemLocation: afterParentTreeitem.location,
        childLocation: afterNode.location,
        hidingGroupLocation: firstHidingGroup.location,
      });
    }
  }

  pendingDefects.sort((left, right) => {
    const a = JSON.stringify([
      left.document,
      left.treeScope,
      left.treeId,
      left.treeitemLocation.path,
      left.treeitemLocation.line,
      left.treeitemLocation.column ?? 0,
      left.childLocation.path,
      left.childLocation.line,
      left.childLocation.column ?? 0,
      left.hidingGroupLocation.path,
      left.hidingGroupLocation.line,
      left.hidingGroupLocation.column ?? 0,
      left.treeitemId,
      left.childId,
      left.hidingGroupId,
    ]);
    const b = JSON.stringify([
      right.document,
      right.treeScope,
      right.treeId,
      right.treeitemLocation.path,
      right.treeitemLocation.line,
      right.treeitemLocation.column ?? 0,
      right.childLocation.path,
      right.childLocation.line,
      right.childLocation.column ?? 0,
      right.hidingGroupLocation.path,
      right.hidingGroupLocation.line,
      right.hidingGroupLocation.column ?? 0,
      right.treeitemId,
      right.childId,
      right.hidingGroupId,
    ]);
    return compareText(a, b);
  });

  inconclusive.sort((left, right) => {
    const a = JSON.stringify([
      left.document,
      left.treeScope,
      left.treeId,
      left.location.path,
      left.location.line,
      left.location.column ?? 0,
      left.childId,
      left.side,
      left.reason,
      left.nodeId ?? '',
    ]);
    const b = JSON.stringify([
      right.document,
      right.treeScope,
      right.treeId,
      right.location.path,
      right.location.line,
      right.location.column ?? 0,
      right.childId,
      right.side,
      right.reason,
      right.nodeId ?? '',
    ]);
    return compareText(a, b);
  });

  const diagnostics = mapDiagnostics(input.provenance, input.mappings, rule, pendingDefects);

  return {
    validatorVersion: ARIA_TREE_EXPANSION_VISIBILITY_VERSION,
    mappingVersion: baseMapping.mappingVersion,
    rule,
    status: inconclusive.length === 0 ? 'complete' : 'inconclusive',
    diagnostics,
    inconclusive,
    evidenceCeiling: 'static_tool',
  };
}
