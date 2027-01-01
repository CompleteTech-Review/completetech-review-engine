import { mapAriaRuleEvidence } from './aria-rule-evidence.js';
import {
  indexChangedLines,
  matchChange,
  repositoryRelativePath,
  type ChangedFile,
  type ChangeMatch,
} from './changed-lines.js';
import type {
  AriaExecutionProvenance,
  AriaLocation,
  AriaObservation,
  AriaRuleMapping,
} from './aria-rule-evidence.js';

/** Static comparison of explicit grid selection modes and caller-owned selections. */
export const ARIA_GRID_SELECTION_MODE_VERSION = '1.0.0';
const MAX_ITEMS = 1000;
const IDENTIFIER = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/u;

export type AriaGridSelectionState = 'true' | 'false' | 'unknown';
export type AriaGridSelectionKind = 'row' | 'cell';

export interface AriaGridSelectionModeGrid {
  readonly documentId: string;
  readonly gridId: string;
  readonly role: 'grid' | 'treegrid';
  readonly ariaMultiSelectable: AriaGridSelectionState;
  /** True only when the caller has normalized all selection-bearing descendants owned by this grid. */
  readonly ownershipComplete: boolean;
  readonly parentGridId?: string;
  readonly location: AriaLocation;
}

export interface AriaGridSelectionModeItem {
  readonly documentId: string;
  readonly gridId: string;
  readonly id: string;
  readonly kind: AriaGridSelectionKind;
  readonly selected: AriaGridSelectionState;
  readonly location: AriaLocation;
}

export interface AriaGridSelectionSnapshot {
  readonly grids: readonly AriaGridSelectionModeGrid[];
  readonly items: readonly AriaGridSelectionModeItem[];
}

export type AriaGridSelectionIncompleteReason =
  | 'duplicate_grid_identity'
  | 'duplicate_item_identity'
  | 'incomplete_ownership'
  | 'unknown_selection_mode'
  | 'unknown_selection_state'
  | 'missing_grid';

export interface AriaGridSelectionIncomplete {
  readonly side: 'base' | 'head';
  readonly reason: AriaGridSelectionIncompleteReason;
  readonly documentId: string;
  readonly gridId: string;
  readonly kind?: AriaGridSelectionKind;
  readonly location: AriaLocation;
}

export interface AriaGridSelectionEvaluation {
  readonly documentId: string;
  readonly gridId: string;
  readonly kind: AriaGridSelectionKind;
  readonly status: 'consistent' | 'regression' | 'preexisting' | 'inconclusive';
  readonly reason?: AriaGridSelectionIncompleteReason;
  readonly selectedPeers: number;
  readonly changeMatch?: ChangeMatch;
  readonly location: AriaLocation;
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function validIdentifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}

function validLocation(value: unknown): value is AriaLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const loc = value as AriaLocation;
  if (
    typeof loc.path !== 'string' ||
    !Number.isSafeInteger(loc.line) ||
    loc.line < 1 ||
    (loc.column !== undefined && (!Number.isSafeInteger(loc.column) || loc.column < 1))
  )
    return false;
  try {
    return repositoryRelativePath(loc.path, 'invalid_input') === loc.path;
  } catch {
    return false;
  }
}

function gridKey(documentId: string, gridId: string): string {
  return JSON.stringify([documentId, gridId]);
}

function itemKey(item: AriaGridSelectionModeItem): string {
  return JSON.stringify([item.documentId, item.gridId, item.kind, item.id]);
}

function validateSnapshot(snapshot: AriaGridSelectionSnapshot): void {
  if (
    !snapshot ||
    !Array.isArray(snapshot.grids) ||
    snapshot.grids.length > MAX_ITEMS ||
    !Array.isArray(snapshot.items) ||
    snapshot.items.length > MAX_ITEMS
  )
    invalid();
  for (const grid of snapshot.grids) {
    if (
      !grid ||
      !validIdentifier(grid.documentId) ||
      !validIdentifier(grid.gridId) ||
      !['grid', 'treegrid'].includes(grid.role) ||
      !['true', 'false', 'unknown'].includes(grid.ariaMultiSelectable) ||
      typeof grid.ownershipComplete !== 'boolean' ||
      (grid.parentGridId !== undefined && !validIdentifier(grid.parentGridId)) ||
      !validLocation(grid.location)
    )
      invalid();
  }
  for (const item of snapshot.items) {
    if (
      !item ||
      !validIdentifier(item.documentId) ||
      !validIdentifier(item.gridId) ||
      !validIdentifier(item.id) ||
      !['row', 'cell'].includes(item.kind) ||
      !['true', 'false', 'unknown'].includes(item.selected) ||
      !validLocation(item.location)
    )
      invalid();
  }
}

function indexSnapshot(
  side: 'base' | 'head',
  snapshot: AriaGridSelectionSnapshot,
  incomplete: AriaGridSelectionIncomplete[],
): {
  grids: Map<string, AriaGridSelectionModeGrid>;
  items: Map<string, AriaGridSelectionModeItem[]>;
} {
  const gridCounts = new Map<string, number>();
  const grids = new Map<string, AriaGridSelectionModeGrid>();
  for (const grid of snapshot.grids) {
    const key = gridKey(grid.documentId, grid.gridId);
    gridCounts.set(key, (gridCounts.get(key) ?? 0) + 1);
    grids.set(key, grid);
  }
  for (const [key, count] of gridCounts) {
    if (count > 1) {
      const grid = grids.get(key)!;
      incomplete.push({
        side,
        reason: 'duplicate_grid_identity',
        documentId: grid.documentId,
        gridId: grid.gridId,
        location: grid.location,
      });
      grids.delete(key);
    }
  }
  const items = new Map<string, AriaGridSelectionModeItem[]>();
  for (const item of snapshot.items) {
    const owner = grids.get(gridKey(item.documentId, item.gridId));
    if (!owner) {
      incomplete.push({
        side,
        reason: 'missing_grid',
        documentId: item.documentId,
        gridId: item.gridId,
        kind: item.kind,
        location: item.location,
      });
      continue;
    }
    const key = itemKey(item);
    const bucket = items.get(key) ?? [];
    bucket.push(item);
    items.set(key, bucket);
  }
  return { grids, items };
}

/** Compares normalized grid snapshots; it does not extract DOM state or infer keyboard behavior. */
export function evaluateAriaGridSelectionMode(
  provenance: AriaExecutionProvenance,
  mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] },
  base: AriaGridSelectionSnapshot,
  head: AriaGridSelectionSnapshot,
  changedFiles: readonly ChangedFile[],
): {
  readonly validatorVersion: typeof ARIA_GRID_SELECTION_MODE_VERSION;
  readonly mappingVersion: string;
  readonly evaluations: readonly AriaGridSelectionEvaluation[];
  readonly incomplete: readonly AriaGridSelectionIncomplete[];
  readonly diagnostics: ReturnType<typeof mapAriaRuleEvidence>['diagnostics'];
  readonly evidenceCeiling: 'static_tool';
} {
  validateSnapshot(base);
  validateSnapshot(head);
  if (!Array.isArray(changedFiles)) invalid();
  const incomplete: AriaGridSelectionIncomplete[] = [];
  // Validate the existing mapping and provenance before comparing any observations.
  const mapped = mapAriaRuleEvidence(provenance, mappings, []);
  const changed = indexChangedLines(changedFiles);
  const before = indexSnapshot('base', base, incomplete);
  const after = indexSnapshot('head', head, incomplete);
  const findings: AriaObservation[] = [];
  const evaluations: AriaGridSelectionEvaluation[] = [];

  for (const [key, headGrid] of after.grids) {
    const baseGrid = before.grids.get(key);
    if (!baseGrid) continue;
    const identity = { documentId: headGrid.documentId, gridId: headGrid.gridId };
    const location = headGrid.location;
    const gridIncomplete = (side: 'base' | 'head', reason: AriaGridSelectionIncompleteReason) => {
      incomplete.push({ side, reason, ...identity, location });
    };
    if (!baseGrid.ownershipComplete || !headGrid.ownershipComplete) {
      if (!baseGrid.ownershipComplete) gridIncomplete('base', 'incomplete_ownership');
      if (!headGrid.ownershipComplete) gridIncomplete('head', 'incomplete_ownership');
      for (const kind of ['row', 'cell'] as const)
        evaluations.push({
          ...identity,
          kind,
          status: 'inconclusive',
          reason: 'incomplete_ownership',
          selectedPeers: 0,
          location,
        });
      continue;
    }
    if (baseGrid.ariaMultiSelectable === 'unknown' || headGrid.ariaMultiSelectable === 'unknown') {
      if (baseGrid.ariaMultiSelectable === 'unknown')
        gridIncomplete('base', 'unknown_selection_mode');
      if (headGrid.ariaMultiSelectable === 'unknown')
        gridIncomplete('head', 'unknown_selection_mode');
      for (const kind of ['row', 'cell'] as const)
        evaluations.push({
          ...identity,
          kind,
          status: 'inconclusive',
          reason: 'unknown_selection_mode',
          selectedPeers: 0,
          location,
        });
      continue;
    }
    for (const kind of ['row', 'cell'] as const) {
      const inGroup = (index: Map<string, AriaGridSelectionModeItem[]>) =>
        [...index.values()]
          .flat()
          .filter(
            (item) =>
              item.documentId === identity.documentId &&
              item.gridId === identity.gridId &&
              item.kind === kind,
          );
      const baseItems = inGroup(before.items);
      const headItems = inGroup(after.items);
      const duplicateKeys = new Set(
        [...baseItems, ...headItems]
          .map(itemKey)
          .filter(
            (key) =>
              (before.items.get(key)?.length ?? 0) > 1 || (after.items.get(key)?.length ?? 0) > 1,
          ),
      );
      if (duplicateKeys.size > 0) {
        for (const key of duplicateKeys) {
          for (const [side, matches] of [
            ['base', before.items.get(key) ?? []],
            ['head', after.items.get(key) ?? []],
          ] as const) {
            if (matches.length > 1)
              for (const item of matches)
                incomplete.push({
                  side,
                  reason: 'duplicate_item_identity',
                  ...identity,
                  kind,
                  location: item.location,
                });
          }
        }
        evaluations.push({
          ...identity,
          kind,
          status: 'inconclusive',
          reason: 'duplicate_item_identity',
          selectedPeers: 0,
          location,
        });
        continue;
      }
      if ([...baseItems, ...headItems].some((item) => item.selected === 'unknown')) {
        const unknown = [...baseItems, ...headItems].find((item) => item.selected === 'unknown')!;
        incomplete.push({
          side: baseItems.includes(unknown) ? 'base' : 'head',
          reason: 'unknown_selection_state',
          ...identity,
          kind,
          location: unknown.location,
        });
        evaluations.push({
          ...identity,
          kind,
          status: 'inconclusive',
          reason: 'unknown_selection_state',
          selectedPeers: 0,
          location,
        });
        continue;
      }
      const beforeById = new Map(baseItems.map((item) => [item.id, item]));
      const retainedSelected = headItems.filter(
        (item) => item.selected === 'true' && beforeById.get(item.id)?.selected === 'true',
      );
      const selectedPeers = retainedSelected.length;
      const headConflict = headGrid.ariaMultiSelectable === 'false' && selectedPeers > 1;
      const baseConflict = baseGrid.ariaMultiSelectable === 'false' && selectedPeers > 1;
      const changeMatch = matchChange(changed, location.path, location.line);
      const status = headConflict ? (baseConflict ? 'preexisting' : 'regression') : 'consistent';
      evaluations.push({ ...identity, kind, status, selectedPeers, changeMatch, location });
      if (status === 'regression' && changeMatch === 'changed_line')
        findings.push({ rule: 'aria/grid-selection-mode', location });
    }
  }

  const diagnostics = mapAriaRuleEvidence(provenance, mappings, findings).diagnostics;
  evaluations.sort((a, b) =>
    JSON.stringify([a.documentId, a.gridId, a.kind]).localeCompare(
      JSON.stringify([b.documentId, b.gridId, b.kind]),
    ),
  );
  return {
    validatorVersion: ARIA_GRID_SELECTION_MODE_VERSION,
    mappingVersion: mapped.mappingVersion,
    evaluations,
    incomplete,
    diagnostics,
    evidenceCeiling: 'static_tool',
  };
}
