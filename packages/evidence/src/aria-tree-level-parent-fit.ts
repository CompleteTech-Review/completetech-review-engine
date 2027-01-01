import { mapAriaRuleEvidence } from './aria-rule-evidence.js';
import { repositoryRelativePath } from './changed-lines.js';
import type {
  AriaExecutionProvenance,
  AriaLocation,
  AriaObservation,
  AriaRuleDiagnostic,
  AriaRuleMapping,
} from './aria-rule-evidence.js';

export const ARIA_TREE_LEVEL_PARENT_FIT_VERSION = '1.0.0';
const MAX_OBSERVATIONS = 1000;
const IDENTIFIER = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/u;

/** A caller-normalized treeitem with explicit tree scope and parent relationship. */
export interface AriaTreeItemObservation extends AriaObservation {
  readonly treeId: string;
  readonly id: string;
  readonly parentId: string | null;
  /** Explicit aria-level when supplied; omit or undefined when implicit. */
  readonly level?: number;
  /** True when the caller asserts the tree scope's item inventory is complete. */
  readonly complete: boolean;
  /** True when the item comes from a virtualized or partially materialized slice. */
  readonly virtualized: boolean;
  /** True when the caller cannot determine the parent relationship with certainty. */
  readonly parentUncertain?: boolean;
}

export type AriaTreeUnassessedReason =
  | 'incomplete_tree'
  | 'duplicate_id'
  | 'ambiguous_parent'
  | 'virtualized'
  | 'uncertain_parent'
  | 'missing_parent'
  | 'cycle'
  | 'implicit_level'
  | 'prior_unassessed';

export interface AriaTreeLevelParentFitMismatch {
  readonly treeId: string;
  readonly childId: string;
  readonly parentId: string;
  readonly childLevel: number;
  readonly parentLevel: number;
  readonly expectedChildLevel: number;
  readonly childLocation: AriaLocation;
  readonly parentLocation: AriaLocation;
  readonly beforeParentId: string | null;
  readonly beforeChildLevel: number;
  readonly beforeParentLevel: number | null;
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export interface AriaTreeLevelParentFitRootFinding {
  readonly treeId: string;
  readonly id: string;
  readonly level: number;
  readonly expectedLevel: 1;
  readonly location: AriaLocation;
  readonly beforeLevel: number;
  readonly beforeParentId: string | null;
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export interface AriaTreeLevelParentFitUnassessed {
  readonly treeId: string;
  readonly id: string;
  readonly side: 'before' | 'after';
  readonly reason: AriaTreeUnassessedReason;
}

export interface AriaTreeLevelParentFitReport {
  readonly validatorVersion: typeof ARIA_TREE_LEVEL_PARENT_FIT_VERSION;
  readonly mappingVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly mismatches: readonly AriaTreeLevelParentFitMismatch[];
  readonly rootFindings: readonly AriaTreeLevelParentFitRootFinding[];
  readonly diagnostics: readonly AriaRuleDiagnostic[];
  readonly unassessed: readonly AriaTreeLevelParentFitUnassessed[];
  readonly unchangedMismatches: number;
  readonly unchangedRootIssues: number;
}

type ItemState =
  | { readonly kind: 'unassessed'; readonly reason: AriaTreeUnassessedReason }
  | {
      readonly kind: 'root';
      readonly item: AriaTreeItemObservation;
      readonly level: number;
      readonly valid: boolean;
    }
  | {
      readonly kind: 'child';
      readonly item: AriaTreeItemObservation;
      readonly parentId: string;
      readonly childLevel: number;
      readonly parentLevel: number;
      readonly parentLocation: AriaLocation;
      readonly valid: boolean;
    };

function identifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}

function positive(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function copyLocation(location: AriaLocation): AriaLocation {
  return {
    path: location.path,
    line: location.line,
    ...(location.column === undefined ? {} : { column: location.column }),
    ...(location.endLine === undefined ? {} : { endLine: location.endLine }),
    ...(location.endColumn === undefined ? {} : { endColumn: location.endColumn }),
  };
}

function scopeKey(treeId: string, id: string): string {
  return JSON.stringify([treeId, id]);
}

function normalizeSnapshot(
  provenance: AriaExecutionProvenance,
  mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] },
  observations: readonly AriaTreeItemObservation[],
): AriaTreeItemObservation[] {
  if (!Array.isArray(observations) || observations.length > MAX_OBSERVATIONS)
    throw new Error('invalid normalized input');
  const normalized: AriaTreeItemObservation[] = [];
  for (let i = 0; i < observations.length; i++) {
    if (!Object.hasOwn(observations, i)) throw new Error('invalid normalized input');
    const item = observations[i];
    if (
      !item ||
      !identifier(item.treeId) ||
      !identifier(item.id) ||
      !(item.parentId === null || identifier(item.parentId)) ||
      !(item.level === undefined || positive(item.level)) ||
      typeof item.complete !== 'boolean' ||
      typeof item.virtualized !== 'boolean' ||
      !(item.parentUncertain === undefined || typeof item.parentUncertain === 'boolean') ||
      !item.location ||
      typeof item.location !== 'object' ||
      Array.isArray(item.location) ||
      typeof item.location.path !== 'string'
    )
      throw new Error('invalid normalized input');
    let path: string;
    try {
      path = repositoryRelativePath(item.location.path, 'invalid_input');
    } catch {
      throw new Error('invalid normalized input');
    }
    normalized.push({
      ...item,
      location: copyLocation({ ...item.location, path }),
    });
  }
  mapAriaRuleEvidence(provenance, mappings, normalized);
  return normalized;
}

function detectCycles(
  itemsById: ReadonlyMap<string, AriaTreeItemObservation>,
  duplicateIds: ReadonlySet<string>,
): Set<string> {
  const state = new Map<string, 'visiting' | 'acyclic' | 'cyclic'>();
  const cyclic = new Set<string>();

  for (const startId of itemsById.keys()) {
    if (state.has(startId)) continue;
    const chain: string[] = [];
    let currentId: string | null = startId;
    let outcome: 'acyclic' | 'cyclic' = 'acyclic';

    while (currentId !== null) {
      const seen = state.get(currentId);
      if (seen === 'visiting' || seen === 'cyclic') {
        outcome = 'cyclic';
        break;
      }
      if (seen === 'acyclic') break;
      if (duplicateIds.has(currentId)) break;
      const current = itemsById.get(currentId);
      if (!current || current.parentUncertain === true || current.virtualized) break;

      state.set(currentId, 'visiting');
      chain.push(currentId);

      if (current.parentId === null) break;
      if (duplicateIds.has(current.parentId) || !itemsById.has(current.parentId)) break;
      currentId = current.parentId;
    }

    for (const id of chain) {
      state.set(id, outcome);
      if (outcome === 'cyclic') cyclic.add(id);
    }
  }

  return cyclic;
}

function classifySnapshot(
  observations: readonly AriaTreeItemObservation[],
): Map<string, { readonly treeId: string; readonly id: string; readonly state: ItemState }> {
  const trees = new Map<string, AriaTreeItemObservation[]>();
  const completeByTree = new Map<string, boolean>();
  for (const item of observations) {
    const group = trees.get(item.treeId) ?? [];
    group.push(item);
    trees.set(item.treeId, group);
    completeByTree.set(item.treeId, (completeByTree.get(item.treeId) ?? true) && item.complete);
  }

  const classified = new Map<
    string,
    { readonly treeId: string; readonly id: string; readonly state: ItemState }
  >();

  for (const [treeId, items] of trees.entries()) {
    const treeComplete = completeByTree.get(treeId) ?? false;
    const counts = new Map<string, number>();
    const byId = new Map<string, AriaTreeItemObservation>();
    for (const item of items) {
      counts.set(item.id, (counts.get(item.id) ?? 0) + 1);
      if (!byId.has(item.id)) byId.set(item.id, item);
    }
    const duplicateIds = new Set<string>();
    for (const [id, count] of counts.entries()) {
      if (count > 1) duplicateIds.add(id);
    }
    const cyclicIds = detectCycles(byId, duplicateIds);

    for (const [id, item] of byId.entries()) {
      const key = scopeKey(treeId, id);
      let state: ItemState;

      if (!treeComplete) {
        state = { kind: 'unassessed', reason: 'incomplete_tree' };
      } else if (duplicateIds.has(id)) {
        state = { kind: 'unassessed', reason: 'duplicate_id' };
      } else if (item.virtualized) {
        state = { kind: 'unassessed', reason: 'virtualized' };
      } else if (item.parentUncertain === true) {
        state = { kind: 'unassessed', reason: 'uncertain_parent' };
      } else if (item.parentId === null) {
        state =
          item.level === undefined
            ? { kind: 'unassessed', reason: 'implicit_level' }
            : { kind: 'root', item, level: item.level, valid: item.level === 1 };
      } else {
        const parent = byId.get(item.parentId);
        if (!parent) {
          state = { kind: 'unassessed', reason: 'missing_parent' };
        } else if (duplicateIds.has(item.parentId)) {
          state = { kind: 'unassessed', reason: 'ambiguous_parent' };
        } else if (cyclicIds.has(id)) {
          state = { kind: 'unassessed', reason: 'cycle' };
        } else if (parent.virtualized) {
          state = { kind: 'unassessed', reason: 'virtualized' };
        } else if (item.level === undefined || parent.level === undefined) {
          state = { kind: 'unassessed', reason: 'implicit_level' };
        } else {
          state = {
            kind: 'child',
            item,
            parentId: item.parentId,
            childLevel: item.level,
            parentLevel: parent.level,
            parentLocation: copyLocation(parent.location),
            valid: item.level === parent.level + 1,
          };
        }
      }

      classified.set(key, { treeId, id, state });
    }
  }

  return classified;
}

/**
 * Compares explicit aria-level values against caller-supplied parent relationships
 * across before/after snapshots of complete tree widgets.
 * Reports new mismatches for retained treeitems only; constructs no DOM and claims no
 * assistive technology behavior.
 */
export function evaluateAriaTreeLevelParentFit(
  provenance: AriaExecutionProvenance,
  mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] },
  before: readonly AriaTreeItemObservation[],
  after: readonly AriaTreeItemObservation[],
): AriaTreeLevelParentFitReport {
  const normalizedBefore = normalizeSnapshot(provenance, mappings, before);
  const normalizedAfter = normalizeSnapshot(provenance, mappings, after);

  const beforeMap = classifySnapshot(normalizedBefore);
  const afterMap = classifySnapshot(normalizedAfter);

  const mismatches: AriaTreeLevelParentFitMismatch[] = [];
  const rootFindings: AriaTreeLevelParentFitRootFinding[] = [];
  const unassessed: AriaTreeLevelParentFitUnassessed[] = [];
  const mismatchObservations: AriaTreeItemObservation[] = [];
  let unchangedMismatches = 0;
  let unchangedRootIssues = 0;

  for (const [key, afterEntry] of afterMap.entries()) {
    const afterState = afterEntry.state;
    if (afterState.kind === 'unassessed') {
      unassessed.push({
        treeId: afterEntry.treeId,
        id: afterEntry.id,
        side: 'after',
        reason: afterState.reason,
      });
      continue;
    }

    const beforeEntry = beforeMap.get(key);
    if (!beforeEntry) continue;
    const beforeState = beforeEntry.state;

    if (afterState.kind === 'child') {
      if (afterState.valid) continue;
      if (beforeState.kind === 'unassessed') {
        unassessed.push({
          treeId: afterEntry.treeId,
          id: afterEntry.id,
          side: 'before',
          reason: 'prior_unassessed',
        });
        continue;
      }
      if (beforeState.kind === 'child' && !beforeState.valid) {
        unchangedMismatches++;
        continue;
      }
      mismatches.push({
        treeId: afterEntry.treeId,
        childId: afterEntry.id,
        parentId: afterState.parentId,
        childLevel: afterState.childLevel,
        parentLevel: afterState.parentLevel,
        expectedChildLevel: afterState.parentLevel + 1,
        childLocation: copyLocation(afterState.item.location),
        parentLocation: copyLocation(afterState.parentLocation),
        beforeParentId: beforeState.kind === 'child' ? beforeState.parentId : null,
        beforeChildLevel: beforeState.kind === 'child' ? beforeState.childLevel : beforeState.level,
        beforeParentLevel: beforeState.kind === 'child' ? beforeState.parentLevel : null,
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      });
      mismatchObservations.push(afterState.item);
    } else if (afterState.kind === 'root') {
      if (afterState.valid) continue;
      if (beforeState.kind === 'unassessed') {
        unassessed.push({
          treeId: afterEntry.treeId,
          id: afterEntry.id,
          side: 'before',
          reason: 'prior_unassessed',
        });
        continue;
      }
      if (beforeState.kind === 'root' && !beforeState.valid) {
        unchangedRootIssues++;
        continue;
      }
      rootFindings.push({
        treeId: afterEntry.treeId,
        id: afterEntry.id,
        level: afterState.level,
        expectedLevel: 1,
        location: copyLocation(afterState.item.location),
        beforeLevel: beforeState.kind === 'child' ? beforeState.childLevel : beforeState.level,
        beforeParentId: beforeState.kind === 'child' ? beforeState.parentId : null,
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      });
    }
  }

  mismatches.sort(
    (a, b) => compareStrings(a.treeId, b.treeId) || compareStrings(a.childId, b.childId),
  );
  rootFindings.sort((a, b) => compareStrings(a.treeId, b.treeId) || compareStrings(a.id, b.id));
  unassessed.sort(
    (a, b) =>
      compareStrings(a.treeId, b.treeId) ||
      compareStrings(a.id, b.id) ||
      compareStrings(a.side, b.side) ||
      compareStrings(a.reason, b.reason),
  );
  mismatchObservations.sort(
    (a, b) =>
      compareStrings(a.treeId, b.treeId) ||
      compareStrings(a.id, b.id) ||
      compareStrings(a.location.path, b.location.path) ||
      a.location.line - b.location.line ||
      (a.location.column ?? 0) - (b.location.column ?? 0) ||
      compareStrings(a.rule, b.rule),
  );

  const mapped = mapAriaRuleEvidence(provenance, mappings, mismatchObservations);

  return {
    validatorVersion: ARIA_TREE_LEVEL_PARENT_FIT_VERSION,
    mappingVersion: mapped.mappingVersion,
    evidenceLevel: 'static_tool',
    mismatches,
    rootFindings,
    diagnostics: mapped.diagnostics,
    unassessed,
    unchangedMismatches,
    unchangedRootIssues,
  };
}
