import {
  mapAriaRuleEvidence,
  type AriaExecutionProvenance,
  type AriaLocation,
  type AriaRuleMapping,
} from './aria-rule-evidence.js';

/** Bounded offline comparison of explicit static focus restoration targets for retained dialog close actions. */
export const ARIA_DIALOG_FOCUS_RETURN_VERSION = '1.0.0';
export const ARIA_DIALOG_FOCUS_RETURN_RULE = 'aria-dialog-focus-return';
export const ARIA_DIALOG_FOCUS_RETURN_MAX_NODES = 1000;
export const ARIA_DIALOG_FOCUS_RETURN_MAX_SCOPES = 200;
export const ARIA_DIALOG_FOCUS_RETURN_MAX_CLOSE_ACTIONS = 1000;

export type AriaDialogVisibilityState = 'visible' | 'hidden' | 'unknown';
export type AriaDialogFocusabilityState = 'focusable' | 'nonfocusable' | 'unknown';
export type AriaDialogDisabledState = boolean | 'unknown';

export interface AriaDialogNode {
  readonly document: string;
  readonly id: string;
  readonly parentId: string | null;
  readonly visibility: AriaDialogVisibilityState;
  readonly focusability: AriaDialogFocusabilityState;
  readonly disabled: AriaDialogDisabledState;
  readonly location: AriaLocation;
}

export type AriaDialogReturnTarget =
  | { readonly kind: 'static'; readonly targetId: string }
  | { readonly kind: 'dynamic'; readonly expression: string }
  | { readonly kind: 'none' };

export interface AriaDialogCloseAction {
  readonly document: string;
  readonly dialogInstanceId: string;
  readonly closeActionId: string;
  readonly dialogNodeId: string;
  readonly returnTarget: AriaDialogReturnTarget;
  readonly location: AriaLocation;
}

export interface AriaDialogFocusReturnSnapshot {
  readonly nodes: readonly AriaDialogNode[];
  readonly closeActions: readonly AriaDialogCloseAction[];
}

export interface AriaDialogFocusReturnInput {
  readonly provenance: AriaExecutionProvenance;
  readonly mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] };
  readonly before: AriaDialogFocusReturnSnapshot;
  readonly after: AriaDialogFocusReturnSnapshot;
  readonly rule?: string;
}

export type AriaDialogRegressionReason =
  | 'missing_target'
  | 'target_removed'
  | 'target_hidden'
  | 'target_disabled'
  | 'target_nonfocusable'
  | 'inside_dismissed_subtree';

export type AriaDialogInconclusiveReason =
  | 'dynamic_reference'
  | 'duplicate_target'
  | 'incomplete_visibility'
  | 'incomplete_focusability'
  | 'incomplete_disabled'
  | 'incomplete_ancestry';

export interface AriaDialogFocusReturnDiagnostic {
  readonly status: 'regression' | 'inconclusive';
  readonly document: string;
  readonly dialogInstanceId: string;
  readonly closeActionId: string;
  readonly dialogNodeId: string;
  readonly beforeTargetId?: string;
  readonly afterTargetId?: string;
  readonly location: AriaLocation;
  readonly reason: AriaDialogRegressionReason | AriaDialogInconclusiveReason;
  readonly reasons: readonly (AriaDialogRegressionReason | AriaDialogInconclusiveReason)[];
  readonly rule?: string;
  readonly mapping?: 'mapped' | 'unmapped';
  readonly findingType?: 'semantics' | 'aria';
  readonly wcag?: readonly string[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export interface AriaDialogFocusReturnResult {
  readonly validatorVersion: typeof ARIA_DIALOG_FOCUS_RETURN_VERSION;
  readonly mappingVersion: string;
  readonly rule: string;
  readonly regressions: readonly AriaDialogFocusReturnDiagnostic[];
  readonly inconclusive: readonly AriaDialogFocusReturnDiagnostic[];
  readonly retainedValidCount: number;
  readonly skippedUnretained: number;
  readonly regressionCount: number;
  readonly inconclusiveCount: number;
  readonly evidenceCeiling: 'static_tool';
}

const VALID_VISIBILITY: readonly AriaDialogVisibilityState[] = ['visible', 'hidden', 'unknown'];
const VALID_FOCUSABILITY: readonly AriaDialogFocusabilityState[] = [
  'focusable',
  'nonfocusable',
  'unknown',
];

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

function isLabel(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    !hasControlCharacter(value)
  );
}

function isValidDisabled(value: unknown): value is AriaDialogDisabledState {
  return typeof value === 'boolean' || value === 'unknown';
}

function actionKey(document: string, dialogInstanceId: string, closeActionId: string): string {
  return JSON.stringify([document, dialogInstanceId, closeActionId]);
}

function compareDiagnostics(
  a: AriaDialogFocusReturnDiagnostic,
  b: AriaDialogFocusReturnDiagnostic,
): number {
  const left = JSON.stringify([
    a.document,
    a.location.path,
    a.location.line,
    a.location.column ?? 0,
    a.location.endLine ?? 0,
    a.location.endColumn ?? 0,
    a.dialogInstanceId,
    a.closeActionId,
    a.status,
    a.reason,
  ]);
  const right = JSON.stringify([
    b.document,
    b.location.path,
    b.location.line,
    b.location.column ?? 0,
    b.location.endLine ?? 0,
    b.location.endColumn ?? 0,
    b.dialogInstanceId,
    b.closeActionId,
    b.status,
    b.reason,
  ]);
  return left < right ? -1 : left > right ? 1 : 0;
}

interface NormalizedSnapshot {
  readonly docs: ReadonlyMap<string, ReadonlyMap<string, readonly AriaDialogNode[]>>;
  readonly actions: ReadonlyMap<
    string,
    { readonly action: AriaDialogCloseAction; readonly location: AriaLocation }
  >;
}

function normalizeSnapshot(
  snapshot: AriaDialogFocusReturnSnapshot,
  provenance: AriaExecutionProvenance,
  mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] },
  rule: string,
): NormalizedSnapshot {
  if (
    !snapshot ||
    !Array.isArray(snapshot.nodes) ||
    snapshot.nodes.length > ARIA_DIALOG_FOCUS_RETURN_MAX_NODES ||
    !Array.isArray(snapshot.closeActions) ||
    snapshot.closeActions.length > ARIA_DIALOG_FOCUS_RETURN_MAX_CLOSE_ACTIONS
  ) {
    invalid();
  }

  const docs = new Map<string, Map<string, AriaDialogNode[]>>();

  for (let i = 0; i < snapshot.nodes.length; i++) {
    if (!Object.hasOwn(snapshot.nodes, i)) invalid();
    const node = snapshot.nodes[i];
    if (
      !node ||
      !isLabel(node.document) ||
      !isLabel(node.id) ||
      (node.parentId !== null && !isLabel(node.parentId)) ||
      !VALID_VISIBILITY.includes(node.visibility) ||
      !VALID_FOCUSABILITY.includes(node.focusability) ||
      !isValidDisabled(node.disabled)
    ) {
      invalid();
    }

    mapAriaRuleEvidence(provenance, mappings, [{ rule, location: node.location }]);

    let docNodes = docs.get(node.document);
    if (!docNodes) {
      if (docs.size >= ARIA_DIALOG_FOCUS_RETURN_MAX_SCOPES) invalid();
      docNodes = new Map<string, AriaDialogNode[]>();
      docs.set(node.document, docNodes);
    }
    const existing = docNodes.get(node.id);
    if (existing) {
      // Preserve duplicate ids within the document so target resolution can report them as inconclusive.
      existing.push(node);
    } else {
      docNodes.set(node.id, [node]);
    }
  }

  const actions = new Map<
    string,
    { readonly action: AriaDialogCloseAction; readonly location: AriaLocation }
  >();

  for (let i = 0; i < snapshot.closeActions.length; i++) {
    if (!Object.hasOwn(snapshot.closeActions, i)) invalid();
    const action = snapshot.closeActions[i];
    if (
      !action ||
      !isLabel(action.document) ||
      !isLabel(action.dialogInstanceId) ||
      !isLabel(action.closeActionId) ||
      !isLabel(action.dialogNodeId) ||
      !action.returnTarget ||
      typeof action.returnTarget !== 'object'
    ) {
      invalid();
    }

    if (!docs.has(action.document) && docs.size >= ARIA_DIALOG_FOCUS_RETURN_MAX_SCOPES) {
      invalid();
    }

    const rt = action.returnTarget;
    if (rt.kind === 'static') {
      if (!isLabel(rt.targetId)) invalid();
    } else if (rt.kind === 'dynamic') {
      if (!isLabel(rt.expression)) invalid();
    } else if (rt.kind !== 'none') {
      invalid();
    }

    const location = mapAriaRuleEvidence(provenance, mappings, [
      { rule, location: action.location },
    ]).diagnostics[0]!.location;

    const id = actionKey(action.document, action.dialogInstanceId, action.closeActionId);
    if (actions.has(id)) invalid();
    actions.set(id, { action, location });
  }

  return { docs, actions };
}

type TargetEvaluation =
  | { readonly kind: 'valid' }
  | { readonly kind: 'regression'; readonly reasons: readonly AriaDialogRegressionReason[] }
  | { readonly kind: 'inconclusive'; readonly reasons: readonly AriaDialogInconclusiveReason[] };

function isInsideDialogSubtree(
  target: AriaDialogNode,
  dialogNodeId: string,
  docNodes: ReadonlyMap<string, readonly AriaDialogNode[]>,
): 'inside' | 'outside' | 'inconclusive' {
  const dialogMatches = docNodes.get(dialogNodeId);
  if (!dialogMatches || dialogMatches.length !== 1) {
    return 'inconclusive';
  }

  const visited = new Set<string>();
  let current: AriaDialogNode | undefined = target;

  while (current) {
    if (current.id === dialogNodeId) {
      return 'inside';
    }
    if (visited.has(current.id)) {
      return 'inconclusive';
    }
    visited.add(current.id);
    if (current.parentId === null) {
      return 'outside';
    }
    const parentMatches = docNodes.get(current.parentId);
    if (!parentMatches || parentMatches.length !== 1) {
      return 'inconclusive';
    }
    current = parentMatches[0];
  }

  return 'outside';
}

function evaluateTarget(
  action: AriaDialogCloseAction,
  docs: ReadonlyMap<string, ReadonlyMap<string, readonly AriaDialogNode[]>>,
): TargetEvaluation {
  const rt = action.returnTarget;
  if (rt.kind === 'none') {
    return { kind: 'regression', reasons: ['target_removed'] };
  }
  if (rt.kind === 'dynamic') {
    return { kind: 'inconclusive', reasons: ['dynamic_reference'] };
  }

  const docNodes = docs.get(action.document);
  const matches = docNodes?.get(rt.targetId);
  if (!matches || matches.length === 0) {
    return { kind: 'regression', reasons: ['missing_target'] };
  }
  if (matches.length > 1) {
    return { kind: 'inconclusive', reasons: ['duplicate_target'] };
  }

  const node = matches[0]!;
  const regressionReasons: AriaDialogRegressionReason[] = [];
  const inconclusiveReasons: AriaDialogInconclusiveReason[] = [];

  if (node.visibility === 'hidden') {
    regressionReasons.push('target_hidden');
  } else if (node.visibility === 'unknown') {
    inconclusiveReasons.push('incomplete_visibility');
  }

  if (node.disabled === true) {
    regressionReasons.push('target_disabled');
  } else if (node.disabled === 'unknown') {
    inconclusiveReasons.push('incomplete_disabled');
  }

  if (node.focusability === 'nonfocusable') {
    regressionReasons.push('target_nonfocusable');
  } else if (node.focusability === 'unknown') {
    inconclusiveReasons.push('incomplete_focusability');
  }

  const subtree = isInsideDialogSubtree(node, action.dialogNodeId, docNodes!);
  if (subtree === 'inside') {
    regressionReasons.push('inside_dismissed_subtree');
  } else if (subtree === 'inconclusive') {
    inconclusiveReasons.push('incomplete_ancestry');
  }

  if (regressionReasons.length > 0) {
    return { kind: 'regression', reasons: regressionReasons };
  }
  if (inconclusiveReasons.length > 0) {
    return { kind: 'inconclusive', reasons: inconclusiveReasons };
  }
  return { kind: 'valid' };
}

/**
 * Compares explicit static focus restoration targets for retained dialog close actions
 * between two caller-normalized static snapshots. It executes no browser, DOM, screen
 * reader, or parser, infers no actual browser focus, and assigns no new WCAG mappings.
 */
export function compareAriaDialogFocusReturn(
  input: AriaDialogFocusReturnInput,
): AriaDialogFocusReturnResult {
  if (!input) invalid();

  const rule = input.rule ?? ARIA_DIALOG_FOCUS_RETURN_RULE;
  // Validate provenance, mapping snapshot, and rule identifier via the existing ARIA mapper.
  mapAriaRuleEvidence(input.provenance, input.mappings, []);

  const before = normalizeSnapshot(input.before, input.provenance, input.mappings, rule);
  const after = normalizeSnapshot(input.after, input.provenance, input.mappings, rule);

  const regressions: AriaDialogFocusReturnDiagnostic[] = [];
  const inconclusive: AriaDialogFocusReturnDiagnostic[] = [];
  let retainedValidCount = 0;
  let skippedUnretained = 0;

  for (const [id, beforeEntry] of before.actions) {
    const afterEntry = after.actions.get(id);
    if (!afterEntry) {
      skippedUnretained++;
      continue;
    }

    const beforeEval = evaluateTarget(beforeEntry.action, before.docs);
    const afterEval = evaluateTarget(afterEntry.action, after.docs);

    const beforeTargetId =
      beforeEntry.action.returnTarget.kind === 'static'
        ? beforeEntry.action.returnTarget.targetId
        : undefined;
    const afterTargetId =
      afterEntry.action.returnTarget.kind === 'static'
        ? afterEntry.action.returnTarget.targetId
        : undefined;

    if (beforeEval.kind !== 'valid') {
      if (afterEval.kind === 'inconclusive') {
        inconclusive.push({
          status: 'inconclusive',
          document: afterEntry.action.document,
          dialogInstanceId: afterEntry.action.dialogInstanceId,
          closeActionId: afterEntry.action.closeActionId,
          dialogNodeId: afterEntry.action.dialogNodeId,
          ...(beforeTargetId ? { beforeTargetId } : {}),
          ...(afterTargetId ? { afterTargetId } : {}),
          location: afterEntry.location,
          reason: afterEval.reasons[0]!,
          reasons: afterEval.reasons,
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        });
      }
      continue;
    }

    if (afterEval.kind === 'valid') {
      retainedValidCount++;
      continue;
    }

    if (afterEval.kind === 'inconclusive') {
      inconclusive.push({
        status: 'inconclusive',
        document: afterEntry.action.document,
        dialogInstanceId: afterEntry.action.dialogInstanceId,
        closeActionId: afterEntry.action.closeActionId,
        dialogNodeId: afterEntry.action.dialogNodeId,
        ...(beforeTargetId ? { beforeTargetId } : {}),
        ...(afterTargetId ? { afterTargetId } : {}),
        location: afterEntry.location,
        reason: afterEval.reasons[0]!,
        reasons: afterEval.reasons,
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      });
      continue;
    }

    const mapped = mapAriaRuleEvidence(input.provenance, input.mappings, [
      { rule, location: afterEntry.location },
    ]).diagnostics[0]!;

    regressions.push({
      status: 'regression',
      document: afterEntry.action.document,
      dialogInstanceId: afterEntry.action.dialogInstanceId,
      closeActionId: afterEntry.action.closeActionId,
      dialogNodeId: afterEntry.action.dialogNodeId,
      ...(beforeTargetId ? { beforeTargetId } : {}),
      ...(afterTargetId ? { afterTargetId } : {}),
      location: mapped.location,
      reason: afterEval.reasons[0]!,
      reasons: afterEval.reasons,
      rule: mapped.rule,
      mapping: mapped.mapping,
      ...(mapped.findingType ? { findingType: mapped.findingType } : {}),
      wcag: mapped.wcag,
      evidenceLevel: mapped.evidenceLevel,
      evidence: mapped.evidence,
    });
  }

  for (const id of after.actions.keys()) {
    if (!before.actions.has(id)) {
      skippedUnretained++;
    }
  }

  regressions.sort(compareDiagnostics);
  inconclusive.sort(compareDiagnostics);

  return {
    validatorVersion: ARIA_DIALOG_FOCUS_RETURN_VERSION,
    mappingVersion: input.mappings.version,
    rule,
    regressions,
    inconclusive,
    retainedValidCount,
    skippedUnretained,
    regressionCount: regressions.length,
    inconclusiveCount: inconclusive.length,
    evidenceCeiling: 'static_tool',
  };
}
