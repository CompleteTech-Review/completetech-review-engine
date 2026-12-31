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

/** Internal static mapping for caller-identified aggregate checkbox groups; runs no tools or DOM. */
export const ARIA_CHECKBOX_GROUP_STATE_VERSION = '1.0.0';
const MAX_ITEMS = 1000;
const IDENTIFIER = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/u;

export type AriaCheckboxState = 'true' | 'false' | 'mixed' | 'unknown';
export type AriaCheckboxDeclaredState = 'true' | 'false' | 'mixed';

export interface AriaCheckboxNode {
  readonly documentId: string;
  readonly id?: string;
  readonly role: 'checkbox';
  readonly ariaChecked: AriaCheckboxState;
  readonly location: AriaLocation;
}

export interface AriaCheckboxGroupObservation extends AriaObservation {
  readonly documentId: string;
  readonly parentId: string;
  /** Caller must explicitly confirm an aggregate relationship beyond aria-controls. */
  readonly aggregateRelationship: boolean;
  readonly ariaControlsIds: readonly string[];
  /** True only when ariaControlsIds is the complete child checkbox set. */
  readonly membershipComplete: boolean;
}

export type AriaCheckboxGroupReason =
  | 'not_aggregate'
  | 'incomplete_membership'
  | 'empty_membership'
  | 'missing_parent'
  | 'duplicate_parent_id'
  | 'self_reference'
  | 'missing_child'
  | 'duplicate_child_id'
  | 'unknown_parent_state'
  | 'unknown_child_state'
  | 'ambiguous_child_state';

export interface AriaCheckboxGroupEvaluation {
  readonly documentId: string;
  readonly parentId: string;
  readonly rule: string;
  readonly location: AriaLocation;
  readonly status: 'consistent' | 'mismatch' | 'inconclusive' | 'skipped';
  readonly reason?: AriaCheckboxGroupReason;
  readonly declaredParentState?: AriaCheckboxDeclaredState;
  readonly expectedParentState?: AriaCheckboxDeclaredState;
  readonly changeMatch?: ChangeMatch;
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function validIdentifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function validNodeLocation(value: unknown): AriaLocation {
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

function isCheckboxState(value: unknown): value is AriaCheckboxState {
  return value === 'true' || value === 'false' || value === 'mixed' || value === 'unknown';
}

function sortKey(
  documentId: string,
  parentId: string,
  location: AriaLocation,
  rule: string,
): string {
  return JSON.stringify([
    documentId,
    parentId,
    location.path,
    location.line,
    location.column ?? 0,
    rule,
  ]);
}

/**
 * Compares each caller-identified aggregate checkbox's declared aria-checked state against
 * complete, unambiguous true/false child checkbox states within the same document.
 * Does not guess behavior from markup, resolve runtime DOM state or claim assistive technology testing.
 */
export function mapAriaCheckboxGroupState(
  provenance: AriaExecutionProvenance,
  mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] },
  nodes: readonly AriaCheckboxNode[],
  groups: readonly AriaCheckboxGroupObservation[],
  changedFiles: readonly ChangedFile[],
): {
  readonly validatorVersion: typeof ARIA_CHECKBOX_GROUP_STATE_VERSION;
  readonly mappingVersion: string;
  readonly evaluations: readonly AriaCheckboxGroupEvaluation[];
  readonly diagnostics: ReturnType<typeof mapAriaRuleEvidence>['diagnostics'];
  readonly evidenceCeiling: 'static_tool';
} {
  if (
    !Array.isArray(nodes) ||
    nodes.length > MAX_ITEMS ||
    !Array.isArray(groups) ||
    groups.length > MAX_ITEMS ||
    !Array.isArray(changedFiles)
  )
    invalid();

  // Validate provenance, supplied WCAG rule mappings, and every group rule/location upfront.
  mapAriaRuleEvidence(provenance, mappings, groups);
  const changed = indexChangedLines(changedFiles);

  const nodesByDocument = new Map<string, Map<string, AriaCheckboxNode[]>>();
  for (let i = 0; i < nodes.length; i++) {
    if (!Object.hasOwn(nodes, i)) invalid();
    const node = nodes[i];
    if (
      !node ||
      !validIdentifier(node.documentId) ||
      (node.id !== undefined && !validIdentifier(node.id)) ||
      node.role !== 'checkbox' ||
      !isCheckboxState(node.ariaChecked)
    )
      invalid();
    const location = validNodeLocation(node.location);
    if (node.id === undefined) continue;
    const byId = nodesByDocument.get(node.documentId) ?? new Map<string, AriaCheckboxNode[]>();
    const list = byId.get(node.id) ?? [];
    list.push({ ...node, location });
    byId.set(node.id, list);
    nodesByDocument.set(node.documentId, byId);
  }

  const evaluations: AriaCheckboxGroupEvaluation[] = [];
  const findings: AriaObservation[] = [];

  for (let i = 0; i < groups.length; i++) {
    if (!Object.hasOwn(groups, i)) invalid();
    const group = groups[i];
    if (
      !group ||
      !validIdentifier(group.documentId) ||
      !validIdentifier(group.parentId) ||
      typeof group.aggregateRelationship !== 'boolean' ||
      typeof group.membershipComplete !== 'boolean' ||
      !Array.isArray(group.ariaControlsIds) ||
      group.ariaControlsIds.length > MAX_ITEMS
    )
      invalid();
    const location = validNodeLocation(group.location);
    const controlIds: string[] = [];
    const seenControls = new Set<string>();
    for (let j = 0; j < group.ariaControlsIds.length; j++) {
      if (!Object.hasOwn(group.ariaControlsIds, j)) invalid();
      const childId = group.ariaControlsIds[j];
      if (!validIdentifier(childId)) invalid();
      if (!seenControls.has(childId)) {
        seenControls.add(childId);
        controlIds.push(childId);
      }
    }

    const base = {
      documentId: group.documentId,
      parentId: group.parentId,
      rule: group.rule,
      location,
    };

    if (!group.aggregateRelationship) {
      evaluations.push({ ...base, status: 'skipped', reason: 'not_aggregate' });
      continue;
    }
    if (!group.membershipComplete) {
      evaluations.push({ ...base, status: 'inconclusive', reason: 'incomplete_membership' });
      continue;
    }
    if (controlIds.length === 0) {
      evaluations.push({ ...base, status: 'inconclusive', reason: 'empty_membership' });
      continue;
    }

    const byId = nodesByDocument.get(group.documentId);
    const parentMatches = byId?.get(group.parentId) ?? [];
    if (parentMatches.length === 0) {
      evaluations.push({ ...base, status: 'inconclusive', reason: 'missing_parent' });
      continue;
    }
    if (parentMatches.length > 1) {
      evaluations.push({ ...base, status: 'inconclusive', reason: 'duplicate_parent_id' });
      continue;
    }
    if (seenControls.has(group.parentId)) {
      evaluations.push({ ...base, status: 'inconclusive', reason: 'self_reference' });
      continue;
    }

    let childIssue: AriaCheckboxGroupReason | undefined;
    const children: AriaCheckboxNode[] = [];
    for (const childId of controlIds) {
      const matches = byId?.get(childId) ?? [];
      if (matches.length === 0) {
        childIssue = 'missing_child';
        break;
      }
      if (matches.length > 1) {
        childIssue = 'duplicate_child_id';
        break;
      }
      children.push(matches[0]!);
    }
    if (childIssue !== undefined) {
      evaluations.push({ ...base, status: 'inconclusive', reason: childIssue });
      continue;
    }

    const parent = parentMatches[0]!;
    if (parent.ariaChecked === 'unknown') {
      evaluations.push({ ...base, status: 'inconclusive', reason: 'unknown_parent_state' });
      continue;
    }

    let stateIssue: AriaCheckboxGroupReason | undefined;
    let trueCount = 0;
    for (const child of children) {
      if (child.ariaChecked === 'unknown') {
        stateIssue = 'unknown_child_state';
        break;
      }
      if (child.ariaChecked === 'mixed') {
        stateIssue = 'ambiguous_child_state';
        break;
      }
      if (child.ariaChecked === 'true') trueCount++;
    }
    if (stateIssue !== undefined) {
      evaluations.push({ ...base, status: 'inconclusive', reason: stateIssue });
      continue;
    }

    const expectedParentState: AriaCheckboxDeclaredState =
      trueCount === children.length ? 'true' : trueCount === 0 ? 'false' : 'mixed';
    const declaredParentState = parent.ariaChecked;

    if (declaredParentState === expectedParentState) {
      evaluations.push({
        ...base,
        status: 'consistent',
        declaredParentState,
        expectedParentState,
      });
      continue;
    }

    const changeMatch = matchChange(changed, location.path, location.line);
    evaluations.push({
      ...base,
      status: 'mismatch',
      declaredParentState,
      expectedParentState,
      changeMatch,
    });
    if (changeMatch === 'changed_line') {
      findings.push({ rule: group.rule, location });
    }
  }

  evaluations.sort((left, right) => {
    const a = sortKey(left.documentId, left.parentId, left.location, left.rule);
    const b = sortKey(right.documentId, right.parentId, right.location, right.rule);
    return a < b ? -1 : a > b ? 1 : 0;
  });
  findings.sort((left, right) => {
    const a = sortKey('', '', left.location, left.rule);
    const b = sortKey('', '', right.location, right.rule);
    return a < b ? -1 : a > b ? 1 : 0;
  });

  const mapped = mapAriaRuleEvidence(provenance, mappings, findings);
  return {
    validatorVersion: ARIA_CHECKBOX_GROUP_STATE_VERSION,
    mappingVersion: mapped.mappingVersion,
    evaluations,
    diagnostics: mapped.diagnostics,
    evidenceCeiling: 'static_tool',
  };
}
