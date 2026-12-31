import {
  mapAriaRuleEvidence,
  type AriaExecutionProvenance,
  type AriaLocation,
  type AriaRuleMapping,
} from './aria-rule-evidence.js';

/** Bounded offline check for caller-established focusable descendants under aria-hidden=true. */
export const ARIA_HIDDEN_FOCUS_COVERAGE_VERSION = '1.0.0';
export const ARIA_HIDDEN_FOCUS_RULE = 'aria-hidden-focus';
export const ARIA_HIDDEN_FOCUS_MAX_NODES = 1000;
export const ARIA_HIDDEN_FOCUS_MAX_SCOPES = 200;

export type AriaHiddenState = 'true' | 'false' | 'unset' | 'dynamic';
export type AriaFocusabilityState = 'focusable' | 'nonfocusable' | 'uncertain';

export interface AriaHiddenFocusNode {
  readonly treeScope: string;
  readonly id: string;
  readonly parentId: string | null;
  readonly ariaHidden: AriaHiddenState;
  readonly focusability: AriaFocusabilityState;
  readonly location: AriaLocation;
}

export interface AriaHiddenFocusInput {
  readonly provenance: AriaExecutionProvenance;
  readonly mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] };
  readonly nodes: readonly AriaHiddenFocusNode[];
  readonly rule?: string;
}

export type AriaHiddenFocusInconclusiveReason =
  'uncertain_focusability' | 'dynamic_ancestry' | 'missing_parent' | 'cycle';

export interface AriaHiddenFocusDiagnostic {
  readonly status: 'violation' | 'inconclusive';
  readonly treeScope: string;
  readonly nodeId: string;
  readonly location: AriaLocation;
  readonly hidingAncestorId?: string;
  readonly hidingAncestorIds?: readonly string[];
  readonly reason?: AriaHiddenFocusInconclusiveReason;
  readonly rule?: string;
  readonly mapping?: 'mapped' | 'unmapped';
  readonly findingType?: 'semantics' | 'aria';
  readonly wcag?: readonly string[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export interface AriaHiddenFocusResult {
  readonly validatorVersion: typeof ARIA_HIDDEN_FOCUS_COVERAGE_VERSION;
  readonly mappingVersion: string;
  readonly rule: string;
  readonly diagnostics: readonly AriaHiddenFocusDiagnostic[];
  readonly skippedNonfocusable: number;
  readonly inconclusiveCount: number;
  readonly violationCount: number;
  readonly evidenceCeiling: 'static_tool';
}

const VALID_HIDDEN_STATES: readonly AriaHiddenState[] = ['true', 'false', 'unset', 'dynamic'];
const VALID_FOCUSABILITY_STATES: readonly AriaFocusabilityState[] = [
  'focusable',
  'nonfocusable',
  'uncertain',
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

function compareDiagnostics(a: AriaHiddenFocusDiagnostic, b: AriaHiddenFocusDiagnostic): number {
  const left = JSON.stringify([
    a.treeScope,
    a.location.path,
    a.location.line,
    a.location.column ?? 0,
    a.location.endLine ?? 0,
    a.location.endColumn ?? 0,
    a.nodeId,
    a.status,
  ]);
  const right = JSON.stringify([
    b.treeScope,
    b.location.path,
    b.location.line,
    b.location.column ?? 0,
    b.location.endLine ?? 0,
    b.location.endColumn ?? 0,
    b.nodeId,
    b.status,
  ]);
  return left < right ? -1 : left > right ? 1 : 0;
}

function inspectAncestors(
  node: AriaHiddenFocusNode,
  scopeNodes: ReadonlyMap<string, AriaHiddenFocusNode>,
):
  | { readonly kind: 'ok'; readonly hidingAncestorIds: readonly string[] }
  | { readonly kind: 'inconclusive'; readonly reason: AriaHiddenFocusInconclusiveReason } {
  const visited = new Set<string>([node.id]);
  const hidingAncestorIds: string[] = [];
  let currentParentId = node.parentId;
  let dynamicAncestry = false;

  while (currentParentId !== null) {
    if (visited.has(currentParentId)) {
      return { kind: 'inconclusive', reason: 'cycle' };
    }
    const parent = scopeNodes.get(currentParentId);
    if (!parent) {
      return { kind: 'inconclusive', reason: 'missing_parent' };
    }
    visited.add(parent.id);
    if (parent.ariaHidden === 'dynamic') {
      dynamicAncestry = true;
    } else if (parent.ariaHidden === 'true') {
      hidingAncestorIds.push(parent.id);
    }
    currentParentId = parent.parentId;
  }

  if (dynamicAncestry) {
    return { kind: 'inconclusive', reason: 'dynamic_ancestry' };
  }
  return { kind: 'ok', hidingAncestorIds };
}

/**
 * Evaluates normalized, scoped parent links for focusable descendants under aria-hidden=true.
 * It executes no browser, DOM, screen reader, or parser.
 */
export function evaluateAriaHiddenFocusCoverage(
  input: AriaHiddenFocusInput,
): AriaHiddenFocusResult {
  if (!input || !Array.isArray(input.nodes) || input.nodes.length > ARIA_HIDDEN_FOCUS_MAX_NODES) {
    invalid();
  }

  const rule = input.rule ?? ARIA_HIDDEN_FOCUS_RULE;
  // Validate provenance, mapping snapshot, and rule identifier via the existing ARIA mapper.
  mapAriaRuleEvidence(input.provenance, input.mappings, []);

  const scopes = new Map<string, Map<string, AriaHiddenFocusNode>>();
  const normalizedLocations = new Array<AriaLocation>(input.nodes.length);

  for (let i = 0; i < input.nodes.length; i++) {
    if (!Object.hasOwn(input.nodes, i)) invalid();
    const node = input.nodes[i];
    if (
      !node ||
      !isLabel(node.treeScope) ||
      !isLabel(node.id) ||
      (node.parentId !== null && !isLabel(node.parentId)) ||
      !VALID_HIDDEN_STATES.includes(node.ariaHidden) ||
      !VALID_FOCUSABILITY_STATES.includes(node.focusability)
    ) {
      invalid();
    }

    const location = mapAriaRuleEvidence(input.provenance, input.mappings, [
      { rule, location: node.location },
    ]).diagnostics[0]!.location;
    normalizedLocations[i] = location;

    let scopeNodes = scopes.get(node.treeScope);
    if (!scopeNodes) {
      if (scopes.size >= ARIA_HIDDEN_FOCUS_MAX_SCOPES) invalid();
      scopeNodes = new Map<string, AriaHiddenFocusNode>();
      scopes.set(node.treeScope, scopeNodes);
    }
    if (scopeNodes.has(node.id)) invalid();
    scopeNodes.set(node.id, node);
  }

  const diagnostics: AriaHiddenFocusDiagnostic[] = [];
  let skippedNonfocusable = 0;
  let inconclusiveCount = 0;
  let violationCount = 0;

  for (let i = 0; i < input.nodes.length; i++) {
    const node = input.nodes[i]!;
    const location = normalizedLocations[i]!;

    if (node.focusability === 'nonfocusable') {
      skippedNonfocusable++;
      continue;
    }

    if (node.focusability === 'uncertain') {
      inconclusiveCount++;
      diagnostics.push({
        status: 'inconclusive',
        treeScope: node.treeScope,
        nodeId: node.id,
        location,
        reason: 'uncertain_focusability',
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      });
      continue;
    }

    const scopeNodes = scopes.get(node.treeScope)!;
    const ancestry = inspectAncestors(node, scopeNodes);
    if (ancestry.kind === 'inconclusive') {
      inconclusiveCount++;
      diagnostics.push({
        status: 'inconclusive',
        treeScope: node.treeScope,
        nodeId: node.id,
        location,
        reason: ancestry.reason,
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      });
      continue;
    }

    if (ancestry.hidingAncestorIds.length === 0) {
      continue;
    }

    const mapped = mapAriaRuleEvidence(input.provenance, input.mappings, [{ rule, location }])
      .diagnostics[0]!;
    violationCount++;
    diagnostics.push({
      status: 'violation',
      treeScope: node.treeScope,
      nodeId: node.id,
      location: mapped.location,
      hidingAncestorId: ancestry.hidingAncestorIds[0]!,
      hidingAncestorIds: ancestry.hidingAncestorIds,
      rule: mapped.rule,
      mapping: mapped.mapping,
      ...(mapped.findingType ? { findingType: mapped.findingType } : {}),
      wcag: mapped.wcag,
      evidenceLevel: mapped.evidenceLevel,
      evidence: mapped.evidence,
    });
  }

  diagnostics.sort(compareDiagnostics);

  return {
    validatorVersion: ARIA_HIDDEN_FOCUS_COVERAGE_VERSION,
    mappingVersion: input.mappings.version,
    rule,
    diagnostics,
    skippedNonfocusable,
    inconclusiveCount,
    violationCount,
    evidenceCeiling: 'static_tool',
  };
}
