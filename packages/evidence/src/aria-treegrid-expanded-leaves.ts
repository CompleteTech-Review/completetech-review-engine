import {
  mapAriaRuleEvidence,
  type AriaExecutionProvenance,
  type AriaLocation,
  type AriaObservation,
  type AriaRuleDiagnostic,
  type AriaRuleMapping,
} from './aria-rule-evidence.js';
import {
  indexChangedLines,
  matchChange,
  repositoryRelativePath,
  type ChangeMatch,
  type ChangedFile,
} from './changed-lines.js';

/**
 * Checks caller-normalized static treegrid snapshots for newly declared
 * `aria-expanded` state on confirmed leaf rows and for rows retaining
 * `true`/`false` after losing their last child. Runs no browser or tool and
 * makes no runtime interaction claims.
 */
export const ARIA_TREEGRID_EXPANDED_LEAVES_VERSION = '1.0.0';
const MAX_ITEMS = 1000;
const MAX_LABEL_LENGTH = 256;
const IDENTIFIER = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/u;

export type AriaExpandedValue = 'true' | 'false' | 'absent' | 'unknown';

export interface AriaTreegridInventory {
  readonly treegridId: string;
  readonly parentTreegridId: string | null;
  readonly virtualized: boolean;
  readonly inventoryComplete: boolean;
}

export interface AriaTreegridRow extends AriaObservation {
  readonly treegridId: string | null;
  readonly rowId: string | null;
  readonly parentRowId: string | null;
  /** Optional display label; never used as identity across revisions. */
  readonly label?: string;
  readonly ariaExpanded: AriaExpandedValue;
  /** False when collapsed or otherwise lacking confirmed descendant visibility. */
  readonly descendantsKnown: boolean;
  /** Only false confirms the row has no deferred or lazy-loaded children. */
  readonly hasDeferredChildren: boolean | 'unknown';
}

export interface AriaTreegridSnapshot {
  readonly treegrids: readonly AriaTreegridInventory[];
  readonly rows: readonly AriaTreegridRow[];
}

export type AriaTreegridViolationReason =
  'newly_declared_on_leaf' | 'retained_after_last_child_removed';

export type AriaTreegridInconclusiveReason =
  | 'missing_treegrid_owner'
  | 'missing_row_id'
  | 'duplicate_row_id'
  | 'virtualized_treegrid'
  | 'incomplete_inventory'
  | 'unknown_descendants'
  | 'unknown_deferred_children'
  | 'unknown_aria_expanded'
  | 'missing_parent'
  | 'parent_cycle'
  | 'ambiguous_children'
  | 'base_inventory_incomplete';

export interface AriaTreegridRowEvaluation {
  readonly treegridId: string | null;
  readonly rowId: string | null;
  readonly rule: string;
  readonly location: AriaLocation;
  readonly status: 'ok' | 'violation' | 'inconclusive';
  readonly reason?: AriaTreegridViolationReason | AriaTreegridInconclusiveReason;
  readonly changeMatch?: ChangeMatch;
}

export interface AriaTreegridExpandedLeavesResult {
  readonly validatorVersion: typeof ARIA_TREEGRID_EXPANDED_LEAVES_VERSION;
  readonly mappingVersion: string;
  readonly diagnostics: readonly AriaRuleDiagnostic[];
  readonly evaluations: readonly AriaTreegridRowEvaluation[];
  readonly inconclusive: number;
  readonly unchanged: number;
  readonly evidenceCeiling: 'static_tool';
}

interface IndexedSnapshot {
  readonly treegrids: ReadonlyMap<string, AriaTreegridInventory>;
  readonly rows: readonly AriaTreegridRow[];
  readonly rowsByKey: ReadonlyMap<string, AriaTreegridRow>;
  readonly duplicateKeys: ReadonlySet<string>;
  readonly childCounts: ReadonlyMap<string, number>;
  readonly ambiguousParents: ReadonlySet<string>;
  readonly cycleKeys: ReadonlySet<string>;
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function validIdentifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}

function isExpandedValue(value: unknown): value is AriaExpandedValue {
  return value === 'true' || value === 'false' || value === 'absent' || value === 'unknown';
}

function isDeclaredExpanded(value: AriaExpandedValue): value is 'true' | 'false' {
  return value === 'true' || value === 'false';
}

function rowKey(treegridId: string, rowId: string): string {
  return JSON.stringify([treegridId, rowId]);
}

function cleanLocation(location: AriaLocation): AriaLocation {
  const path = repositoryRelativePath(location.path, 'invalid_input');
  return {
    path,
    line: location.line,
    ...(location.column === undefined ? {} : { column: location.column }),
    ...(location.endLine === undefined ? {} : { endLine: location.endLine }),
    ...(location.endColumn === undefined ? {} : { endColumn: location.endColumn }),
  };
}

function validateAndIndexSnapshot(
  provenance: AriaExecutionProvenance,
  mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] },
  snapshot: AriaTreegridSnapshot,
): IndexedSnapshot {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    !Array.isArray(snapshot.treegrids) ||
    snapshot.treegrids.length > MAX_ITEMS ||
    !Array.isArray(snapshot.rows) ||
    snapshot.rows.length > MAX_ITEMS
  )
    invalid();

  const treegrids = new Map<string, AriaTreegridInventory>();
  for (let i = 0; i < snapshot.treegrids.length; i++) {
    if (!Object.hasOwn(snapshot.treegrids, i)) invalid();
    const grid = snapshot.treegrids[i];
    if (
      !grid ||
      typeof grid !== 'object' ||
      !validIdentifier(grid.treegridId) ||
      !(grid.parentTreegridId === null || validIdentifier(grid.parentTreegridId)) ||
      typeof grid.virtualized !== 'boolean' ||
      typeof grid.inventoryComplete !== 'boolean' ||
      treegrids.has(grid.treegridId)
    )
      invalid();
    treegrids.set(grid.treegridId, {
      treegridId: grid.treegridId,
      parentTreegridId: grid.parentTreegridId,
      virtualized: grid.virtualized,
      inventoryComplete: grid.inventoryComplete,
    });
  }

  for (const grid of treegrids.values()) {
    if (grid.parentTreegridId !== null && !treegrids.has(grid.parentTreegridId)) invalid();
    const seen = new Set<string>();
    let current: string | null = grid.treegridId;
    while (current !== null) {
      if (seen.has(current)) invalid();
      seen.add(current);
      current = treegrids.get(current)?.parentTreegridId ?? null;
    }
  }

  const normalizedRows: AriaTreegridRow[] = [];
  for (let i = 0; i < snapshot.rows.length; i++) {
    if (!Object.hasOwn(snapshot.rows, i)) invalid();
    const entry = snapshot.rows[i];
    if (
      !entry ||
      typeof entry !== 'object' ||
      !(entry.treegridId === null || validIdentifier(entry.treegridId)) ||
      !(entry.rowId === null || validIdentifier(entry.rowId)) ||
      !(entry.parentRowId === null || validIdentifier(entry.parentRowId)) ||
      !(
        entry.label === undefined ||
        (typeof entry.label === 'string' && entry.label.length <= MAX_LABEL_LENGTH)
      ) ||
      !isExpandedValue(entry.ariaExpanded) ||
      typeof entry.descendantsKnown !== 'boolean' ||
      !(entry.hasDeferredChildren === 'unknown' || typeof entry.hasDeferredChildren === 'boolean')
    )
      invalid();
    if (entry.treegridId !== null && !treegrids.has(entry.treegridId)) invalid();
    normalizedRows.push({
      treegridId: entry.treegridId,
      rowId: entry.rowId,
      parentRowId: entry.parentRowId,
      ...(entry.label === undefined ? {} : { label: entry.label }),
      ariaExpanded: entry.ariaExpanded,
      descendantsKnown: entry.descendantsKnown,
      hasDeferredChildren: entry.hasDeferredChildren,
      rule: entry.rule,
      location: entry.location,
    });
  }

  // Reuse aria-rule-evidence for provenance, mappings, rule IDs and locations.
  mapAriaRuleEvidence(provenance, mappings, normalizedRows);

  const cleanedRows = normalizedRows.map((entry) => ({
    ...entry,
    location: cleanLocation(entry.location),
  }));

  const rowsByKey = new Map<string, AriaTreegridRow>();
  const duplicateKeys = new Set<string>();
  const childCounts = new Map<string, number>();
  const ambiguousParents = new Set<string>();

  for (const entry of cleanedRows) {
    if (entry.treegridId === null || entry.rowId === null) continue;
    const key = rowKey(entry.treegridId, entry.rowId);
    if (rowsByKey.has(key)) duplicateKeys.add(key);
    else rowsByKey.set(key, entry);
  }

  for (const entry of cleanedRows) {
    if (entry.treegridId === null || entry.parentRowId === null) continue;
    const parentKey = rowKey(entry.treegridId, entry.parentRowId);
    if (entry.rowId === null || duplicateKeys.has(rowKey(entry.treegridId, entry.rowId))) {
      ambiguousParents.add(parentKey);
      continue;
    }
    childCounts.set(parentKey, (childCounts.get(parentKey) ?? 0) + 1);
  }

  const cycleKeys = new Set<string>();
  for (const [key, entry] of rowsByKey) {
    if (entry.treegridId === null || duplicateKeys.has(key)) continue;
    const path = new Set<string>();
    let currentKey: string | null = key;
    while (currentKey !== null) {
      if (path.has(currentKey)) {
        for (const cycleKey of path) cycleKeys.add(cycleKey);
        break;
      }
      const currentRow = rowsByKey.get(currentKey);
      if (!currentRow || currentRow.treegridId === null || currentRow.parentRowId === null) break;
      path.add(currentKey);
      const nextKey = rowKey(currentRow.treegridId, currentRow.parentRowId);
      if (duplicateKeys.has(nextKey)) break;
      currentKey = nextKey;
    }
  }

  return {
    treegrids,
    rows: cleanedRows,
    rowsByKey,
    duplicateKeys,
    childCounts,
    ambiguousParents,
    cycleKeys,
  };
}

function rowStructureIssue(
  snapshot: IndexedSnapshot,
  entry: AriaTreegridRow,
): AriaTreegridInconclusiveReason | undefined {
  if (entry.treegridId === null) return 'missing_treegrid_owner';
  if (entry.rowId === null) return 'missing_row_id';
  const grid = snapshot.treegrids.get(entry.treegridId);
  if (!grid) invalid();
  if (grid.virtualized) return 'virtualized_treegrid';
  if (!grid.inventoryComplete) return 'incomplete_inventory';
  const key = rowKey(entry.treegridId, entry.rowId);
  if (snapshot.duplicateKeys.has(key)) return 'duplicate_row_id';
  if (snapshot.cycleKeys.has(key)) return 'parent_cycle';
  if (entry.parentRowId !== null) {
    const parentKey = rowKey(entry.treegridId, entry.parentRowId);
    if (!snapshot.rowsByKey.has(parentKey) || snapshot.duplicateKeys.has(parentKey))
      return 'missing_parent';
  }
  if (snapshot.ambiguousParents.has(key)) return 'ambiguous_children';
  if (entry.ariaExpanded === 'unknown') return 'unknown_aria_expanded';
  if (!entry.descendantsKnown) return 'unknown_descendants';
  if (entry.hasDeferredChildren === 'unknown') return 'unknown_deferred_children';
  return undefined;
}

function sortKey(evaluation: AriaTreegridRowEvaluation): string {
  return JSON.stringify([
    evaluation.treegridId ?? '',
    evaluation.rowId ?? '',
    evaluation.location.path,
    evaluation.location.line,
    evaluation.location.column ?? 0,
    evaluation.rule,
  ]);
}

/**
 * Compares normalized static treegrid snapshots across revisions using explicit
 * treegrid/row ownership and caller-supplied rule mappings.
 */
export function evaluateAriaTreegridExpandedLeaves(
  provenance: AriaExecutionProvenance,
  mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] },
  base: AriaTreegridSnapshot,
  head: AriaTreegridSnapshot,
  changedFiles: readonly ChangedFile[],
): AriaTreegridExpandedLeavesResult {
  if (!Array.isArray(changedFiles)) invalid();
  const baseIndex = validateAndIndexSnapshot(provenance, mappings, base);
  const headIndex = validateAndIndexSnapshot(provenance, mappings, head);
  const changed = indexChangedLines(changedFiles);

  const evaluations: AriaTreegridRowEvaluation[] = [];
  const findings: Array<{ sort: string; observation: AriaObservation }> = [];
  let inconclusive = 0;
  let unchanged = 0;

  for (const entry of headIndex.rows) {
    const headIssue = rowStructureIssue(headIndex, entry);
    if (headIssue !== undefined) {
      inconclusive++;
      evaluations.push({
        treegridId: entry.treegridId,
        rowId: entry.rowId,
        rule: entry.rule,
        location: entry.location,
        status: 'inconclusive',
        reason: headIssue,
      });
      continue;
    }

    const treegridId = entry.treegridId as string;
    const rowId = entry.rowId as string;
    const key = rowKey(treegridId, rowId);
    const headChildren = headIndex.childCounts.get(key) ?? 0;

    if (!isDeclaredExpanded(entry.ariaExpanded) || headChildren > 0 || entry.hasDeferredChildren) {
      evaluations.push({
        treegridId,
        rowId,
        rule: entry.rule,
        location: entry.location,
        status: 'ok',
      });
      continue;
    }

    const baseRow = baseIndex.rowsByKey.get(key);
    let violation: AriaTreegridViolationReason | undefined;

    if (!baseRow) {
      violation = 'newly_declared_on_leaf';
    } else if (baseRow.ariaExpanded === 'absent') {
      violation = 'newly_declared_on_leaf';
    } else {
      const baseIssue = rowStructureIssue(baseIndex, baseRow);
      if (baseIssue !== undefined) {
        inconclusive++;
        evaluations.push({
          treegridId,
          rowId,
          rule: entry.rule,
          location: entry.location,
          status: 'inconclusive',
          reason: 'base_inventory_incomplete',
        });
        continue;
      }
      const baseChildren = baseIndex.childCounts.get(key) ?? 0;
      if (baseChildren > 0) violation = 'retained_after_last_child_removed';
    }

    if (violation === undefined) {
      evaluations.push({
        treegridId,
        rowId,
        rule: entry.rule,
        location: entry.location,
        status: 'ok',
      });
      continue;
    }

    const changeMatch = matchChange(changed, entry.location.path, entry.location.line);
    const evaluation: AriaTreegridRowEvaluation = {
      treegridId,
      rowId,
      rule: entry.rule,
      location: entry.location,
      status: 'violation',
      reason: violation,
      changeMatch,
    };
    evaluations.push(evaluation);

    if (changeMatch === 'changed_line') {
      findings.push({
        sort: sortKey(evaluation),
        observation: { rule: entry.rule, location: entry.location },
      });
    } else {
      unchanged++;
    }
  }

  evaluations.sort((left, right) => {
    const a = sortKey(left);
    const b = sortKey(right);
    return a < b ? -1 : a > b ? 1 : 0;
  });
  findings.sort((left, right) => (left.sort < right.sort ? -1 : left.sort > right.sort ? 1 : 0));

  const mapped = mapAriaRuleEvidence(
    provenance,
    mappings,
    findings.map((item) => item.observation),
  );

  return {
    validatorVersion: ARIA_TREEGRID_EXPANDED_LEAVES_VERSION,
    mappingVersion: mapped.mappingVersion,
    diagnostics: mapped.diagnostics,
    evaluations,
    inconclusive,
    unchanged,
    evidenceCeiling: 'static_tool',
  };
}
