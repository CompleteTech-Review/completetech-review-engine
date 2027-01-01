import { mapAriaRuleEvidence } from './aria-rule-evidence.js';
import {
  indexChangedLines,
  matchChange,
  repositoryRelativePath,
  type ChangedFile,
} from './changed-lines.js';
import type {
  AriaExecutionProvenance,
  AriaLocation,
  AriaRuleDiagnostic,
  AriaRuleMapping,
} from './aria-rule-evidence.js';

export const ARIA_TREE_SIBLING_SET_SIZE_VERSION = '1.0.0';
export const ARIA_TREE_SIBLING_SET_SIZE_MAX_ITEMS = 1000;
const IDENTIFIER = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/u;

/** Caller-resolved parent identity for a treeitem sibling group. */
export type AriaTreeParent =
  | { readonly kind: 'root' }
  | { readonly kind: 'parent'; readonly id: string }
  | { readonly kind: 'unresolved' };

export type ResolvedAriaTreeParent =
  { readonly kind: 'root' } | { readonly kind: 'parent'; readonly id: string };

/** One caller-resolved treeitem observation with its explicit or unknown aria-setsize. */
export interface AriaTreeSiblingSetSizeItem {
  readonly documentId: string;
  readonly treeId: string | null;
  readonly parent: AriaTreeParent;
  readonly itemId: string;
  /** Positive integer size, -1 for ARIA unknown size, or null when omitted/unknown. */
  readonly setSize: number | null;
  readonly dynamic: boolean;
  readonly complete: boolean;
  readonly location: AriaLocation;
}

export interface AriaTreeSiblingSetSizeWitness {
  readonly itemId: string;
  readonly setSize: number;
  readonly location: AriaLocation;
}

export interface AriaTreeSiblingSetSizeDiagnostic extends AriaRuleDiagnostic {
  readonly documentId: string;
  readonly treeId: string;
  readonly parent: ResolvedAriaTreeParent;
  readonly itemId: string;
  readonly setSize: number;
  readonly declaredSizes: readonly number[];
  readonly change: 'changed_line';
  readonly witnesses: readonly AriaTreeSiblingSetSizeWitness[];
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}

function validParent(value: unknown): value is AriaTreeParent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const parent = value as { kind?: unknown; id?: unknown };
  if (parent.kind === 'root' || parent.kind === 'unresolved') return parent.id === undefined;
  return parent.kind === 'parent' && identifier(parent.id);
}

function validSetSize(value: unknown): value is number | null {
  if (value === null) return true;
  return typeof value === 'number' && Number.isSafeInteger(value) && (value === -1 || value >= 1);
}

function validLocation(value: unknown): value is AriaLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const loc = value as AriaLocation;
  if (
    typeof loc.path !== 'string' ||
    loc.path.length === 0 ||
    loc.path.length > 512 ||
    !Number.isSafeInteger(loc.line) ||
    loc.line < 1 ||
    (loc.column !== undefined && (!Number.isSafeInteger(loc.column) || loc.column < 1)) ||
    (loc.endLine !== undefined && (!Number.isSafeInteger(loc.endLine) || loc.endLine < loc.line)) ||
    (loc.endColumn !== undefined &&
      (!Number.isSafeInteger(loc.endColumn) ||
        loc.endColumn < 1 ||
        loc.endLine === undefined ||
        (loc.endLine === loc.line && loc.column !== undefined && loc.endColumn < loc.column)))
  )
    return false;
  try {
    repositoryRelativePath(loc.path, 'invalid_input');
    return true;
  } catch {
    return false;
  }
}

function normalizeLocation(location: AriaLocation): AriaLocation {
  const path = repositoryRelativePath(location.path, 'invalid_input');
  return {
    path,
    line: location.line,
    ...(location.column === undefined ? {} : { column: location.column }),
    ...(location.endLine === undefined ? {} : { endLine: location.endLine }),
    ...(location.endColumn === undefined ? {} : { endColumn: location.endColumn }),
  };
}

function compareLocation(left: AriaLocation, right: AriaLocation): number {
  return (
    compareText(left.path, right.path) ||
    left.line - right.line ||
    (left.column ?? 0) - (right.column ?? 0)
  );
}

function parentKey(parent: ResolvedAriaTreeParent): string {
  return JSON.stringify([parent.kind, parent.kind === 'parent' ? parent.id : '']);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Detects incompatible positive aria-setsize declarations among treeitems in a
 * caller-resolved sibling group (document, tree, and parent including root).
 * Static evidence only; performs no DOM traversal, ownership resolution, or tool execution.
 */
export function detectAriaTreeSiblingSetSizeConflicts(
  provenance: AriaExecutionProvenance,
  mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] },
  rule: string,
  items: readonly AriaTreeSiblingSetSizeItem[],
  changedFiles: readonly ChangedFile[],
): {
  readonly validatorVersion: typeof ARIA_TREE_SIBLING_SET_SIZE_VERSION;
  readonly mappingVersion: string;
  readonly diagnostics: readonly AriaTreeSiblingSetSizeDiagnostic[];
  readonly uncertain: number;
  readonly unchanged: number;
  readonly incompleteGroups: number;
} {
  if (
    !identifier(rule) ||
    !Array.isArray(items) ||
    items.length > ARIA_TREE_SIBLING_SET_SIZE_MAX_ITEMS ||
    !Array.isArray(changedFiles)
  )
    throw new Error('invalid normalized input');

  // Validate provenance, mappings and rule identity even when there are no conflicts.
  mapAriaRuleEvidence(provenance, mappings, []);
  const changed = indexChangedLines(changedFiles);

  interface SiblingGroup {
    documentId: string;
    treeId: string;
    parent: ResolvedAriaTreeParent;
    witnesses: Map<string, AriaTreeSiblingSetSizeWitness>;
  }

  const groups = new Map<string, SiblingGroup>();
  const incompleteGroups = new Set<string>();
  const uncertainSeen = new Set<string>();
  let uncertain = 0;

  for (let index = 0; index < items.length; index++) {
    if (!Object.hasOwn(items, index)) throw new Error('invalid normalized input');
    const item = items[index];
    if (
      !item ||
      !identifier(item.documentId) ||
      !(item.treeId === null || identifier(item.treeId)) ||
      !validParent(item.parent) ||
      !identifier(item.itemId) ||
      !validSetSize(item.setSize) ||
      typeof item.dynamic !== 'boolean' ||
      typeof item.complete !== 'boolean' ||
      !validLocation(item.location)
    )
      throw new Error('invalid normalized input');

    const location = normalizeLocation(item.location);

    if (
      item.treeId === null ||
      item.parent.kind === 'unresolved' ||
      item.dynamic ||
      item.setSize === null ||
      item.setSize === -1
    ) {
      const uncertainKey = JSON.stringify([
        item.documentId,
        item.treeId,
        item.parent.kind,
        item.parent.kind === 'parent' ? item.parent.id : '',
        item.itemId,
        item.setSize,
        item.dynamic,
      ]);
      if (!uncertainSeen.has(uncertainKey)) {
        uncertainSeen.add(uncertainKey);
        uncertain++;
      }
      continue;
    }

    const resolvedParent: ResolvedAriaTreeParent =
      item.parent.kind === 'root' ? { kind: 'root' } : { kind: 'parent', id: item.parent.id };
    const groupKey = JSON.stringify([item.documentId, item.treeId, parentKey(resolvedParent)]);
    if (!item.complete) incompleteGroups.add(groupKey);

    const group = groups.get(groupKey) ?? {
      documentId: item.documentId,
      treeId: item.treeId,
      parent: resolvedParent,
      witnesses: new Map<string, AriaTreeSiblingSetSizeWitness>(),
    };

    const previous = group.witnesses.get(item.itemId);
    if (previous && previous.setSize !== item.setSize) throw new Error('invalid normalized input');
    const candidate: AriaTreeSiblingSetSizeWitness = {
      itemId: item.itemId,
      setSize: item.setSize,
      location,
    };
    if (!previous || compareLocation(candidate.location, previous.location) < 0)
      group.witnesses.set(item.itemId, candidate);
    groups.set(groupKey, group);
  }

  interface PendingDiagnostic {
    documentId: string;
    treeId: string;
    parent: ResolvedAriaTreeParent;
    witness: AriaTreeSiblingSetSizeWitness;
    declaredSizes: readonly number[];
    witnesses: readonly AriaTreeSiblingSetSizeWitness[];
  }

  const pending: PendingDiagnostic[] = [];
  let unchanged = 0;

  for (const group of groups.values()) {
    const witnesses = [...group.witnesses.values()].sort((left, right) =>
      compareText(left.itemId, right.itemId),
    );
    const declaredSizes = [...new Set(witnesses.map((w) => w.setSize))].sort((a, b) => a - b);
    if (declaredSizes.length <= 1) continue;

    for (const witness of witnesses) {
      const change = matchChange(changed, witness.location.path, witness.location.line);
      if (change === 'changed_line') {
        pending.push({
          documentId: group.documentId,
          treeId: group.treeId,
          parent: group.parent,
          witness,
          declaredSizes,
          witnesses,
        });
      } else {
        unchanged++;
      }
    }
  }

  pending.sort(
    (left, right) =>
      compareText(left.documentId, right.documentId) ||
      compareText(left.treeId, right.treeId) ||
      compareText(parentKey(left.parent), parentKey(right.parent)) ||
      compareLocation(left.witness.location, right.witness.location) ||
      compareText(left.witness.itemId, right.witness.itemId),
  );

  const mapped = mapAriaRuleEvidence(
    provenance,
    mappings,
    pending.map((entry) => ({ rule, location: entry.witness.location })),
  );

  return {
    validatorVersion: ARIA_TREE_SIBLING_SET_SIZE_VERSION,
    mappingVersion: mapped.mappingVersion,
    diagnostics: mapped.diagnostics.map((diagnostic, index) => {
      const entry = pending[index]!;
      return {
        ...diagnostic,
        documentId: entry.documentId,
        treeId: entry.treeId,
        parent: entry.parent,
        itemId: entry.witness.itemId,
        setSize: entry.witness.setSize,
        declaredSizes: entry.declaredSizes,
        change: 'changed_line' as const,
        witnesses: entry.witnesses,
      };
    }),
    uncertain,
    unchanged,
    incompleteGroups: incompleteGroups.size,
  };
}
