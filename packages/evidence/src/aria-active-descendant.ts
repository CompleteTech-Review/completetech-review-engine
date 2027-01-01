import {
  ARIA_RULE_EVIDENCE_MAX_ITEMS,
  mapAriaRuleEvidence,
  type AriaExecutionProvenance,
  type AriaLocation,
  type AriaRuleMapping,
} from './aria-rule-evidence.js';

/** Internal offline checker for aria-activedescendant relationships; executes no browser or DOM. */
export const ARIA_ACTIVE_DESCENDANT_VERSION = '1.0.0';
export const ARIA_ACTIVE_DESCENDANT_MAX_DOCUMENTS = 100;
export const ARIA_ACTIVE_DESCENDANT_MAX_NODES = ARIA_RULE_EVIDENCE_MAX_ITEMS;
export const ARIA_ACTIVE_DESCENDANT_MAX_OBSERVATIONS = ARIA_RULE_EVIDENCE_MAX_ITEMS;
export const ARIA_ACTIVE_DESCENDANT_MAX_POLICIES = ARIA_RULE_EVIDENCE_MAX_ITEMS;
export const ARIA_ACTIVE_DESCENDANT_MAX_RELATIONS = 256;
export const ARIA_ACTIVE_DESCENDANT_MAX_TRAVERSAL_STEPS = 1000;

export type AriaActiveDescendantRelationship =
  'descendant' | 'owned_descendant' | 'controlled_popup';

export interface AriaActiveDescendantDocument {
  readonly documentId: string;
  readonly ownershipComplete: boolean;
  readonly controlsComplete?: boolean;
}

export interface AriaActiveDescendantNode {
  readonly nodeId: string;
  readonly documentId: string;
  readonly id?: string | null;
  /** null means caller role extraction did not yield one unambiguous role. */
  readonly role: string | null;
  readonly parentNodeId?: string | null;
  readonly connected: boolean;
  readonly ownsIds?: readonly string[];
  readonly controlsIds?: readonly string[];
  readonly location?: AriaLocation;
}

export interface AriaActiveDescendantObservation {
  readonly documentId: string;
  readonly sourceNodeId: string;
  readonly targetId:
    { readonly kind: 'literal'; readonly id: string } | { readonly kind: 'dynamic' };
  readonly location: AriaLocation;
}

export interface AriaActiveDescendantRolePolicy {
  readonly sourceRole: string;
  readonly targetRoles: readonly string[];
  readonly allowedRelationships: readonly AriaActiveDescendantRelationship[];
  readonly allowedPopupRoles?: readonly string[];
  /** Exact rule identity looked up in caller-supplied WCAG rule mappings. */
  readonly rule: string;
}

export interface AriaActiveDescendantCheckInput {
  readonly provenance: AriaExecutionProvenance;
  readonly mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] };
  readonly rolePolicies: {
    readonly version: string;
    readonly policies: readonly AriaActiveDescendantRolePolicy[];
  };
  readonly documents: readonly AriaActiveDescendantDocument[];
  readonly nodes: readonly AriaActiveDescendantNode[];
  readonly observations: readonly AriaActiveDescendantObservation[];
}

export type AriaActiveDescendantReason =
  | 'missing_source_node'
  | 'detached_source'
  | 'unresolved_source_role'
  | 'unknown_role_policy'
  | 'missing_wcag_mapping'
  | 'dynamic_target'
  | 'missing_target'
  | 'duplicate_id'
  | 'detached_target'
  | 'unresolved_target_role'
  | 'disallowed_target_role'
  | 'outside_permitted_subtree'
  | 'incomplete_ownership'
  | 'incomplete_controls'
  | 'cycle_detected'
  | 'traversal_limit_exceeded';

export interface AriaActiveDescendantDiagnostic {
  readonly documentId: string;
  readonly sourceNodeId: string;
  readonly sourceRole: string | null;
  readonly targetId: string | null;
  readonly targetNodeId?: string;
  readonly targetRole?: string | null;
  readonly location: AriaLocation;
  readonly status: 'valid' | 'invalid' | 'inconclusive';
  readonly relationship?: AriaActiveDescendantRelationship;
  readonly reason?: AriaActiveDescendantReason;
  readonly duplicateNodeIds?: readonly string[];
  readonly rule?: string;
  readonly mapping?: 'mapped';
  readonly findingType?: 'semantics' | 'aria';
  readonly wcag?: readonly string[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

const RELATIONSHIPS = new Set<string>(['descendant', 'owned_descendant', 'controlled_popup']);

function invalid(): never {
  throw new Error('invalid normalized input');
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/.test(value);
}

function roleIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z][A-Za-z0-9-]{0,127}$/.test(value);
}

function versionIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_@][A-Za-z0-9_@./:+-]{0,127}$/.test(value);
}

function domId(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) return false;
  if (/\s/.test(value)) return false;
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (code < 32 || code === 127) return false;
  }
  return true;
}

function docNodeKey(documentId: string, nodeId: string): string {
  return JSON.stringify([documentId, nodeId]);
}

function docDomIdKey(documentId: string, id: string): string {
  return JSON.stringify([documentId, id]);
}

function validateIdList(value: unknown): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > ARIA_ACTIVE_DESCENDANT_MAX_RELATIONS) invalid();
  const result: string[] = [];
  for (let i = 0; i < value.length; i++) {
    if (!Object.hasOwn(value, i) || !domId(value[i])) invalid();
    result.push(value[i] as string);
  }
  return result;
}

function sanitizeLocation(
  provenance: AriaExecutionProvenance,
  mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] },
  location: AriaLocation,
): AriaLocation {
  return mapAriaRuleEvidence(provenance, mappings, [{ rule: 'aria-activedescendant', location }])
    .diagnostics[0]!.location;
}

interface TraversalOutcome {
  readonly matched: boolean;
  readonly usedOwns: boolean;
  readonly cycleDetected: boolean;
  readonly limitExceeded: boolean;
}

function isDirectDescendant(
  source: AriaActiveDescendantNode,
  target: AriaActiveDescendantNode,
  nodesByKey: ReadonlyMap<string, AriaActiveDescendantNode>,
): TraversalOutcome {
  const visited = new Set<string>([target.nodeId]);
  let current: AriaActiveDescendantNode | undefined = target;
  let steps = 0;
  let cycleDetected = false;
  let limitExceeded = false;

  while (current?.parentNodeId) {
    steps++;
    if (steps > ARIA_ACTIVE_DESCENDANT_MAX_TRAVERSAL_STEPS) {
      limitExceeded = true;
      break;
    }
    if (current.parentNodeId === source.nodeId) {
      return { matched: true, usedOwns: false, cycleDetected: false, limitExceeded: false };
    }
    if (visited.has(current.parentNodeId)) {
      cycleDetected = true;
      break;
    }
    visited.add(current.parentNodeId);
    const parent = nodesByKey.get(docNodeKey(source.documentId, current.parentNodeId));
    if (!parent || !parent.connected) break;
    current = parent;
  }

  return { matched: false, usedOwns: false, cycleDetected, limitExceeded };
}

function isReachableFromRoot(
  root: AriaActiveDescendantNode,
  target: AriaActiveDescendantNode,
  childrenByKey: ReadonlyMap<string, readonly AriaActiveDescendantNode[]>,
  nodesByDomId: ReadonlyMap<string, readonly AriaActiveDescendantNode[]>,
  allowOwns: boolean,
): TraversalOutcome {
  const visited = new Set<string>([root.nodeId]);
  const queue: Array<{ readonly node: AriaActiveDescendantNode; readonly usedOwns: boolean }> = [
    { node: root, usedOwns: false },
  ];
  let steps = 0;
  let cycleDetected = false;
  let limitExceeded = false;

  while (queue.length > 0) {
    const current = queue.shift()!;
    steps++;
    if (steps > ARIA_ACTIVE_DESCENDANT_MAX_TRAVERSAL_STEPS) {
      limitExceeded = true;
      break;
    }

    const domChildren = childrenByKey.get(docNodeKey(root.documentId, current.node.nodeId)) ?? [];
    for (const child of domChildren) {
      if (!child.connected) continue;
      if (child.nodeId === target.nodeId) {
        return {
          matched: true,
          usedOwns: current.usedOwns,
          cycleDetected: false,
          limitExceeded: false,
        };
      }
      if (visited.has(child.nodeId)) {
        cycleDetected = true;
        continue;
      }
      visited.add(child.nodeId);
      queue.push({ node: child, usedOwns: current.usedOwns });
    }

    if (allowOwns && current.node.ownsIds) {
      for (const ownedId of current.node.ownsIds) {
        const candidates = nodesByDomId.get(docDomIdKey(root.documentId, ownedId)) ?? [];
        if (candidates.length !== 1) continue;
        const ownedNode = candidates[0]!;
        if (!ownedNode.connected) continue;
        if (ownedNode.nodeId === target.nodeId) {
          return { matched: true, usedOwns: true, cycleDetected: false, limitExceeded: false };
        }
        if (visited.has(ownedNode.nodeId)) {
          cycleDetected = true;
          continue;
        }
        visited.add(ownedNode.nodeId);
        queue.push({ node: ownedNode, usedOwns: true });
      }
    }
  }

  return { matched: false, usedOwns: false, cycleDetected, limitExceeded };
}

/** Check caller-extracted aria-activedescendant relationships against explicit policies and Tier 0 mappings. */
export function checkAriaActiveDescendant(input: AriaActiveDescendantCheckInput): {
  readonly validatorVersion: typeof ARIA_ACTIVE_DESCENDANT_VERSION;
  readonly policyVersion: string;
  readonly mappingVersion: string;
  readonly diagnostics: readonly AriaActiveDescendantDiagnostic[];
} {
  if (
    !input ||
    !input.provenance ||
    !input.mappings ||
    !input.rolePolicies ||
    !versionIdentifier(input.rolePolicies.version) ||
    !Array.isArray(input.rolePolicies.policies) ||
    input.rolePolicies.policies.length > ARIA_ACTIVE_DESCENDANT_MAX_POLICIES ||
    !Array.isArray(input.documents) ||
    input.documents.length > ARIA_ACTIVE_DESCENDANT_MAX_DOCUMENTS ||
    !Array.isArray(input.nodes) ||
    input.nodes.length > ARIA_ACTIVE_DESCENDANT_MAX_NODES ||
    !Array.isArray(input.observations) ||
    input.observations.length > ARIA_ACTIVE_DESCENDANT_MAX_OBSERVATIONS
  )
    invalid();

  // Validate provenance and mappings upfront.
  mapAriaRuleEvidence(input.provenance, input.mappings, []);

  // Index explicit caller-supplied role policies.
  const policiesByRole = new Map<string, AriaActiveDescendantRolePolicy>();
  for (let i = 0; i < input.rolePolicies.policies.length; i++) {
    if (!Object.hasOwn(input.rolePolicies.policies, i)) invalid();
    const policy = input.rolePolicies.policies[i]!;
    if (
      !policy ||
      !roleIdentifier(policy.sourceRole) ||
      !identifier(policy.rule) ||
      !Array.isArray(policy.targetRoles) ||
      policy.targetRoles.length < 1 ||
      policy.targetRoles.length > ARIA_ACTIVE_DESCENDANT_MAX_RELATIONS ||
      !Array.isArray(policy.allowedRelationships) ||
      policy.allowedRelationships.length < 1 ||
      policy.allowedRelationships.length > 3 ||
      policiesByRole.has(policy.sourceRole)
    )
      invalid();
    const targetRoles = new Set<string>();
    for (const role of policy.targetRoles) {
      if (!roleIdentifier(role) || targetRoles.has(role)) invalid();
      targetRoles.add(role);
    }
    const relationships = new Set<string>();
    for (const rel of policy.allowedRelationships) {
      if (typeof rel !== 'string' || !RELATIONSHIPS.has(rel) || relationships.has(rel)) invalid();
      relationships.add(rel);
    }
    if (policy.allowedPopupRoles !== undefined) {
      if (
        !Array.isArray(policy.allowedPopupRoles) ||
        policy.allowedPopupRoles.length < 1 ||
        policy.allowedPopupRoles.length > ARIA_ACTIVE_DESCENDANT_MAX_RELATIONS
      )
        invalid();
      const popupRoles = new Set<string>();
      for (const role of policy.allowedPopupRoles) {
        if (!roleIdentifier(role) || popupRoles.has(role)) invalid();
        popupRoles.add(role);
      }
    }
    policiesByRole.set(policy.sourceRole, policy);
  }

  // Index documents.
  const documentsById = new Map<string, AriaActiveDescendantDocument>();
  for (let i = 0; i < input.documents.length; i++) {
    if (!Object.hasOwn(input.documents, i)) invalid();
    const document = input.documents[i]!;
    if (
      !document ||
      !identifier(document.documentId) ||
      typeof document.ownershipComplete !== 'boolean' ||
      (document.controlsComplete !== undefined && typeof document.controlsComplete !== 'boolean') ||
      documentsById.has(document.documentId)
    )
      invalid();
    documentsById.set(document.documentId, document);
  }

  // Index nodes strictly scoped by documentId.
  const nodesByKey = new Map<string, AriaActiveDescendantNode>();
  const childrenByKey = new Map<string, AriaActiveDescendantNode[]>();
  const nodesByDomId = new Map<string, AriaActiveDescendantNode[]>();

  for (let i = 0; i < input.nodes.length; i++) {
    if (!Object.hasOwn(input.nodes, i)) invalid();
    const raw = input.nodes[i]!;
    if (
      !raw ||
      !identifier(raw.nodeId) ||
      !identifier(raw.documentId) ||
      !documentsById.has(raw.documentId) ||
      (raw.id !== undefined && raw.id !== null && !domId(raw.id)) ||
      (raw.role !== null && !roleIdentifier(raw.role)) ||
      (raw.parentNodeId !== undefined &&
        raw.parentNodeId !== null &&
        !identifier(raw.parentNodeId)) ||
      typeof raw.connected !== 'boolean'
    )
      invalid();
    const ownsIds = validateIdList(raw.ownsIds);
    const controlsIds = validateIdList(raw.controlsIds);
    if (raw.location !== undefined) {
      sanitizeLocation(input.provenance, input.mappings, raw.location);
    }
    const key = docNodeKey(raw.documentId, raw.nodeId);
    if (nodesByKey.has(key)) invalid();

    const normalized: AriaActiveDescendantNode = {
      nodeId: raw.nodeId,
      documentId: raw.documentId,
      ...(raw.id === undefined ? {} : { id: raw.id }),
      role: raw.role,
      ...(raw.parentNodeId === undefined ? {} : { parentNodeId: raw.parentNodeId }),
      connected: raw.connected,
      ...(ownsIds.length > 0 ? { ownsIds } : {}),
      ...(controlsIds.length > 0 ? { controlsIds } : {}),
    };
    nodesByKey.set(key, normalized);

    if (normalized.parentNodeId) {
      const parentKey = docNodeKey(normalized.documentId, normalized.parentNodeId);
      let children = childrenByKey.get(parentKey);
      if (!children) {
        children = [];
        childrenByKey.set(parentKey, children);
      }
      children.push(normalized);
    }

    if (typeof normalized.id === 'string') {
      const domKey = docDomIdKey(normalized.documentId, normalized.id);
      let list = nodesByDomId.get(domKey);
      if (!list) {
        list = [];
        nodesByDomId.set(domKey, list);
      }
      list.push(normalized);
    }
  }

  const diagnostics: AriaActiveDescendantDiagnostic[] = [];

  for (let i = 0; i < input.observations.length; i++) {
    if (!Object.hasOwn(input.observations, i)) invalid();
    const observation = input.observations[i]!;
    if (
      !observation ||
      !identifier(observation.documentId) ||
      !documentsById.has(observation.documentId) ||
      !identifier(observation.sourceNodeId) ||
      !observation.targetId ||
      !['literal', 'dynamic'].includes(observation.targetId.kind) ||
      (observation.targetId.kind === 'literal' && !domId(observation.targetId.id)) ||
      !observation.location
    )
      invalid();

    const location = sanitizeLocation(input.provenance, input.mappings, observation.location);
    const source = nodesByKey.get(docNodeKey(observation.documentId, observation.sourceNodeId));
    const targetId = observation.targetId.kind === 'literal' ? observation.targetId.id : null;
    const base = {
      documentId: observation.documentId,
      sourceNodeId: observation.sourceNodeId,
      sourceRole: source ? source.role : null,
      targetId,
      location,
      evidenceLevel: 'static_tool' as const,
      evidence: { source: 'static_tool' as const, tier: 0 as const },
    };

    if (!source) {
      diagnostics.push({ ...base, status: 'inconclusive', reason: 'missing_source_node' });
      continue;
    }
    if (!source.connected) {
      diagnostics.push({ ...base, status: 'inconclusive', reason: 'detached_source' });
      continue;
    }
    if (source.role === null) {
      diagnostics.push({ ...base, status: 'inconclusive', reason: 'unresolved_source_role' });
      continue;
    }

    const policy = policiesByRole.get(source.role);
    if (!policy) {
      diagnostics.push({ ...base, status: 'inconclusive', reason: 'unknown_role_policy' });
      continue;
    }

    const mapped = mapAriaRuleEvidence(input.provenance, input.mappings, [
      { rule: policy.rule, location },
    ]).diagnostics[0]!;
    if (mapped.mapping !== 'mapped' || mapped.wcag.length === 0) {
      diagnostics.push({ ...base, status: 'inconclusive', reason: 'missing_wcag_mapping' });
      continue;
    }

    const matchedRuleMeta = {
      rule: policy.rule,
      mapping: 'mapped' as const,
      ...(mapped.findingType ? { findingType: mapped.findingType } : {}),
      wcag: mapped.wcag,
    };

    if (observation.targetId.kind !== 'literal') {
      diagnostics.push({ ...base, status: 'inconclusive', reason: 'dynamic_target' });
      continue;
    }

    const candidates =
      nodesByDomId.get(docDomIdKey(observation.documentId, observation.targetId.id)) ?? [];
    if (candidates.length === 0) {
      diagnostics.push({
        ...base,
        status: 'invalid',
        reason: 'missing_target',
        ...matchedRuleMeta,
      });
      continue;
    }
    if (candidates.length > 1) {
      const duplicateNodeIds = candidates.map((node) => node.nodeId).sort();
      diagnostics.push({
        ...base,
        status: 'inconclusive',
        reason: 'duplicate_id',
        duplicateNodeIds,
      });
      continue;
    }

    const target = candidates[0]!;
    const targetMeta = {
      targetNodeId: target.nodeId,
      targetRole: target.role,
    };

    if (!target.connected) {
      diagnostics.push({
        ...base,
        ...targetMeta,
        status: 'invalid',
        reason: 'detached_target',
        ...matchedRuleMeta,
      });
      continue;
    }

    const allowed = new Set(policy.allowedRelationships);
    let matchedRelationship: AriaActiveDescendantRelationship | undefined;
    let cycleDetected = false;
    let limitExceeded = false;

    if (allowed.has('descendant')) {
      const direct = isDirectDescendant(source, target, nodesByKey);
      cycleDetected ||= direct.cycleDetected;
      limitExceeded ||= direct.limitExceeded;
      if (direct.matched) matchedRelationship = 'descendant';
    }

    if (!matchedRelationship && allowed.has('owned_descendant')) {
      const owned = isReachableFromRoot(source, target, childrenByKey, nodesByDomId, true);
      cycleDetected ||= owned.cycleDetected;
      limitExceeded ||= owned.limitExceeded;
      if (owned.matched) {
        matchedRelationship = owned.usedOwns ? 'owned_descendant' : 'descendant';
      }
    }

    if (!matchedRelationship && allowed.has('controlled_popup') && source.controlsIds) {
      const allowOwnedInsidePopup = allowed.has('owned_descendant');
      for (const controlledId of source.controlsIds) {
        const popupCandidates =
          nodesByDomId.get(docDomIdKey(observation.documentId, controlledId)) ?? [];
        if (popupCandidates.length !== 1) continue;
        const popup = popupCandidates[0]!;
        if (!popup.connected) continue;
        if (policy.allowedPopupRoles) {
          if (popup.role === null || !policy.allowedPopupRoles.includes(popup.role)) continue;
        } else if (popup.role === null) {
          continue;
        }
        const viaPopup = isReachableFromRoot(
          popup,
          target,
          childrenByKey,
          nodesByDomId,
          allowOwnedInsidePopup,
        );
        cycleDetected ||= viaPopup.cycleDetected;
        limitExceeded ||= viaPopup.limitExceeded;
        if (viaPopup.matched) {
          matchedRelationship = 'controlled_popup';
          break;
        }
      }
    }

    if (matchedRelationship) {
      if (target.role === null) {
        diagnostics.push({
          ...base,
          ...targetMeta,
          relationship: matchedRelationship,
          status: 'inconclusive',
          reason: 'unresolved_target_role',
        });
        continue;
      }
      if (!policy.targetRoles.includes(target.role)) {
        diagnostics.push({
          ...base,
          ...targetMeta,
          relationship: matchedRelationship,
          status: 'invalid',
          reason: 'disallowed_target_role',
          ...matchedRuleMeta,
        });
        continue;
      }
      diagnostics.push({
        ...base,
        ...targetMeta,
        relationship: matchedRelationship,
        status: 'valid',
        ...matchedRuleMeta,
      });
      continue;
    }

    const docInfo = documentsById.get(observation.documentId)!;
    if (limitExceeded) {
      diagnostics.push({
        ...base,
        ...targetMeta,
        status: 'inconclusive',
        reason: 'traversal_limit_exceeded',
      });
      continue;
    }
    if (cycleDetected) {
      diagnostics.push({
        ...base,
        ...targetMeta,
        status: 'inconclusive',
        reason: 'cycle_detected',
      });
      continue;
    }
    if (allowed.has('owned_descendant') && !docInfo.ownershipComplete) {
      diagnostics.push({
        ...base,
        ...targetMeta,
        status: 'inconclusive',
        reason: 'incomplete_ownership',
      });
      continue;
    }
    if (allowed.has('controlled_popup') && docInfo.controlsComplete === false) {
      diagnostics.push({
        ...base,
        ...targetMeta,
        status: 'inconclusive',
        reason: 'incomplete_controls',
      });
      continue;
    }

    diagnostics.push({
      ...base,
      ...targetMeta,
      status: 'invalid',
      reason: 'outside_permitted_subtree',
      ...matchedRuleMeta,
    });
  }

  return {
    validatorVersion: ARIA_ACTIVE_DESCENDANT_VERSION,
    policyVersion: input.rolePolicies.version,
    mappingVersion: input.mappings.version,
    diagnostics,
  };
}
