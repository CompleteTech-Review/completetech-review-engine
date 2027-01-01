import {
  ARIA_RELATIONSHIP_MAX_DOCUMENTS,
  ARIA_RELATIONSHIP_MAX_NODES,
  ARIA_RELATIONSHIP_MAX_TOKENS,
  type AriaRelationshipLocation,
} from './aria-relationship-targets.js';
import {
  mapAriaRuleEvidence,
  type AriaExecutionProvenance,
  type AriaRuleDiagnostic,
  type AriaRuleMapping,
} from './aria-rule-evidence.js';
import { repositoryRelativePath } from './changed-lines.js';

/** Bounded offline comparison of listbox aria-activedescendant resolution across revisions. */
export const ARIA_LISTBOX_ACTIVE_OPTION_VERSION = '1.0.0';
export const ARIA_LISTBOX_ACTIVE_OPTION_RULE = 'aria/listbox-activedescendant';

const MAX_INPUT_CHARACTERS = 1_000_000;
const MAX_OBSERVATIONS = 1000;
const MAX_OWNERSHIP_DEPTH = 64;

export type AriaListboxVisibility = 'visible' | 'hidden' | 'unknown';

export type AriaListboxTargetStatus =
  | 'valid'
  | 'missing-target'
  | 'moved-to-other-listbox'
  | 'target-outside-listbox'
  | 'hidden-option'
  | 'ambiguous-id'
  | 'unavailable';

export type AriaListboxUnavailableReason =
  | 'ambiguous-listbox'
  | 'incomplete-document'
  | 'invalid-activedescendant'
  | 'invalid-listbox-role'
  | 'missing-listbox'
  | 'ownership-cycle'
  | 'ownership-depth-exceeded'
  | 'target-not-option'
  | 'unknown-target-role'
  | 'unknown-visibility';

export type AriaListboxComparisonChange =
  'unchanged' | 'regressed' | 'resolved' | 'changed-defect' | 'indeterminate';

export interface AriaListboxNode {
  /** Unique node identifier within the document, used for explicit DOM membership. */
  readonly nodeId: string;
  /** Optional caller-supplied stable widget key used to pair widgets across revisions. */
  readonly widgetKey?: string;
  readonly treeScope: string;
  readonly location: AriaRelationshipLocation;
  readonly id?: string;
  readonly parentNodeId?: string;
  readonly role?: string;
  readonly ariaActivedescendant?: string;
  readonly ariaControls?: string;
  readonly ariaOwns?: string;
  readonly ariaMultiselectable?: string;
  readonly ariaSelected?: string;
  readonly visibility: AriaListboxVisibility;
}

export interface AriaListboxDocument {
  readonly id: string;
  readonly complete: boolean;
  readonly dynamicContent: boolean;
  readonly nodes: readonly AriaListboxNode[];
}

export interface AriaListboxRevision {
  readonly documents: readonly AriaListboxDocument[];
}

export interface AriaListboxActiveOptionInput {
  readonly before: AriaListboxRevision;
  readonly after: AriaListboxRevision;
}

export interface AriaListboxRuleMappings {
  readonly version: string;
  readonly rules: readonly AriaRuleMapping[];
}

export interface AriaListboxSnapshotResult {
  readonly widgetKey: string;
  readonly document: string;
  readonly treeScope: string;
  readonly hostNodeId: string;
  readonly hostRole: string;
  readonly location: AriaRelationshipLocation;
  readonly listboxNodeId?: string;
  readonly listboxId?: string;
  readonly activeDescendant: string;
  readonly targetNodeId?: string;
  readonly targetLocation?: AriaRelationshipLocation;
  readonly actualListboxNodeId?: string;
  readonly actualListboxId?: string;
  readonly multiselectable: boolean;
  readonly activeSelected: 'true' | 'false' | 'unknown';
  readonly ownedVia: 'dom' | 'aria-owns' | 'none';
  readonly popupReused: boolean;
  readonly controlledByWidgetKeys: readonly string[];
  readonly status: AriaListboxTargetStatus;
  readonly reason?: AriaListboxUnavailableReason;
}

export interface AriaListboxComparisonResult {
  readonly widgetKey: string;
  readonly change: AriaListboxComparisonChange;
  readonly before: AriaListboxSnapshotResult;
  readonly after: AriaListboxSnapshotResult;
  readonly popupReused: boolean;
  readonly popupControlSetChanged: boolean;
}

export interface AriaListboxUnpairedWidget {
  readonly widgetKey: string;
  readonly side: 'before' | 'after';
  readonly snapshot: AriaListboxSnapshotResult;
}

export interface AriaListboxObservation {
  readonly rule: typeof ARIA_LISTBOX_ACTIVE_OPTION_RULE;
  readonly location: AriaRelationshipLocation;
}

export interface AriaListboxActiveOptionReport {
  readonly validatorVersion: typeof ARIA_LISTBOX_ACTIVE_OPTION_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly results: readonly AriaListboxComparisonResult[];
  readonly regressions: readonly AriaListboxComparisonResult[];
  readonly indeterminate: readonly AriaListboxComparisonResult[];
  readonly unpairedWidgets: readonly AriaListboxUnpairedWidget[];
  readonly observations: readonly AriaListboxObservation[];
  readonly mappingVersion?: string;
  readonly diagnostics: readonly AriaRuleDiagnostic[];
}

const DEFINITE_DEFECTS = new Set<AriaListboxTargetStatus>([
  'missing-target',
  'moved-to-other-listbox',
  'target-outside-listbox',
  'hidden-option',
  'ambiguous-id',
]);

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

function hasNonWhitespaceControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if ((code < 32 && code !== 9 && code !== 10 && code !== 12 && code !== 13) || code === 127)
      return true;
  }
  return false;
}

function label(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    !hasControlCharacter(value)
  );
}

function optionalAttr(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 512 && !hasControlCharacter(value);
}

function reference(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= 100_000 && !hasNonWhitespaceControlCharacter(value)
  );
}

function locationIsValid(value: unknown): value is AriaRelationshipLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as AriaRelationshipLocation;
  if (
    typeof candidate.path !== 'string' ||
    candidate.path.length > 512 ||
    !Number.isSafeInteger(candidate.line) ||
    candidate.line < 1 ||
    (candidate.column !== undefined &&
      (!Number.isSafeInteger(candidate.column) || candidate.column < 1))
  )
    return false;
  try {
    repositoryRelativePath(candidate.path, 'invalid_input');
    return true;
  } catch {
    return false;
  }
}

function copyLocation(location: AriaRelationshipLocation): AriaRelationshipLocation {
  return {
    path: location.path,
    line: location.line,
    ...(location.column === undefined ? {} : { column: location.column }),
  };
}

function normalizeSingleRole(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim().toLowerCase();
  if (trimmed.length === 0 || /[\t\n\f\r ]/.test(trimmed)) return undefined;
  return trimmed;
}

function normalizeTriState(value: string | undefined): 'true' | 'false' | 'unknown' {
  if (value === undefined) return 'unknown';
  switch (value.trim().toLowerCase()) {
    case 'true':
      return 'true';
    case 'false':
      return 'false';
    default:
      return 'unknown';
  }
}

function splitTokens(value: string): string[] {
  return value.split(/[\t\n\f\r ]+/).filter(Boolean);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sameStringSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const setB = new Set(b);
  return a.every((value) => setB.has(value));
}

interface OwnershipEdge {
  readonly child: AriaListboxNode;
  readonly via: 'dom' | 'aria-owns';
}

interface ParentEdge {
  readonly parent: AriaListboxNode;
  readonly via: 'dom' | 'aria-owns';
}

interface DocumentIndex {
  readonly document: AriaListboxDocument;
  readonly byNodeId: Map<string, AriaListboxNode>;
  readonly idsByScope: Map<string, Map<string, AriaListboxNode[]>>;
  readonly children: Map<string, OwnershipEdge[]>;
  readonly parents: Map<string, ParentEdge[]>;
  readonly controlsByListboxNodeId: Map<string, string[]>;
}

function buildDocumentIndex(
  document: AriaListboxDocument,
  counts: { nodeCount: number; tokenCount: number; characters: number },
): DocumentIndex {
  const byNodeId = new Map<string, AriaListboxNode>();
  const idsByScope = new Map<string, Map<string, AriaListboxNode[]>>();

  for (const node of document.nodes) {
    if (
      !node ||
      !label(node.nodeId) ||
      byNodeId.has(node.nodeId) ||
      !label(node.treeScope) ||
      !locationIsValid(node.location) ||
      (node.widgetKey !== undefined && !label(node.widgetKey)) ||
      (node.id !== undefined && !label(node.id)) ||
      (node.parentNodeId !== undefined && !label(node.parentNodeId)) ||
      (node.role !== undefined && !optionalAttr(node.role)) ||
      (node.ariaActivedescendant !== undefined && !reference(node.ariaActivedescendant)) ||
      (node.ariaControls !== undefined && !reference(node.ariaControls)) ||
      (node.ariaOwns !== undefined && !reference(node.ariaOwns)) ||
      (node.ariaMultiselectable !== undefined && !optionalAttr(node.ariaMultiselectable)) ||
      (node.ariaSelected !== undefined && !optionalAttr(node.ariaSelected)) ||
      (node.visibility !== 'visible' &&
        node.visibility !== 'hidden' &&
        node.visibility !== 'unknown')
    )
      invalid();

    counts.characters +=
      document.id.length +
      node.nodeId.length +
      node.treeScope.length +
      node.location.path.length +
      (node.widgetKey?.length ?? 0) +
      (node.id?.length ?? 0) +
      (node.parentNodeId?.length ?? 0) +
      (node.role?.length ?? 0) +
      (node.ariaActivedescendant?.length ?? 0) +
      (node.ariaControls?.length ?? 0) +
      (node.ariaOwns?.length ?? 0) +
      (node.ariaMultiselectable?.length ?? 0) +
      (node.ariaSelected?.length ?? 0) +
      node.visibility.length;
    if (counts.characters > MAX_INPUT_CHARACTERS) invalid();

    byNodeId.set(node.nodeId, node);

    if (node.id !== undefined) {
      const scope = idsByScope.get(node.treeScope) ?? new Map<string, AriaListboxNode[]>();
      const matches = scope.get(node.id) ?? [];
      matches.push(node);
      scope.set(node.id, matches);
      idsByScope.set(node.treeScope, scope);
    }
  }

  const children = new Map<string, OwnershipEdge[]>();
  const parents = new Map<string, ParentEdge[]>();
  const controlsByListboxNodeId = new Map<string, string[]>();

  const addEdge = (parent: AriaListboxNode, child: AriaListboxNode, via: 'dom' | 'aria-owns') => {
    const childList = children.get(parent.nodeId) ?? [];
    childList.push({ child, via });
    children.set(parent.nodeId, childList);

    const parentList = parents.get(child.nodeId) ?? [];
    parentList.push({ parent, via });
    parents.set(child.nodeId, parentList);
  };

  for (const node of document.nodes) {
    if (node.parentNodeId !== undefined) {
      const parent = byNodeId.get(node.parentNodeId);
      if (!parent) invalid();
      addEdge(parent, node, 'dom');
    }
  }

  for (const node of document.nodes) {
    if (node.ariaOwns !== undefined) {
      for (const token of splitTokens(node.ariaOwns)) {
        if (++counts.tokenCount > ARIA_RELATIONSHIP_MAX_TOKENS || token.length > 512) invalid();
        const matches = idsByScope.get(node.treeScope)?.get(token) ?? [];
        if (matches.length === 1) {
          addEdge(node, matches[0]!, 'aria-owns');
        }
      }
    }

    if (normalizeSingleRole(node.role) === 'combobox' && node.ariaControls !== undefined) {
      const controllerKey = node.widgetKey ?? node.nodeId;
      for (const token of splitTokens(node.ariaControls)) {
        if (++counts.tokenCount > ARIA_RELATIONSHIP_MAX_TOKENS || token.length > 512) invalid();
        const matches = idsByScope.get(node.treeScope)?.get(token) ?? [];
        if (matches.length === 1 && normalizeSingleRole(matches[0]!.role) === 'listbox') {
          const list = controlsByListboxNodeId.get(matches[0]!.nodeId) ?? [];
          if (!list.includes(controllerKey)) list.push(controllerKey);
          controlsByListboxNodeId.set(matches[0]!.nodeId, list);
        }
      }
    }
  }

  for (const list of controlsByListboxNodeId.values()) {
    list.sort(compareStrings);
  }

  return { document, byNodeId, idsByScope, children, parents, controlsByListboxNodeId };
}

function hasOwnershipCycle(
  startNodeId: string,
  children: Map<string, OwnershipEdge[]>,
): 'cycle' | 'depth-exceeded' | 'ok' {
  const visiting = new Set<string>();
  const visited = new Set<string>();

  const dfs = (nodeId: string, depth: number): 'cycle' | 'depth-exceeded' | 'ok' => {
    if (depth > MAX_OWNERSHIP_DEPTH) return 'depth-exceeded';
    if (visiting.has(nodeId)) return 'cycle';
    if (visited.has(nodeId)) return 'ok';
    visiting.add(nodeId);
    for (const edge of children.get(nodeId) ?? []) {
      const result = dfs(edge.child.nodeId, depth + 1);
      if (result !== 'ok') return result;
    }
    visiting.delete(nodeId);
    visited.add(nodeId);
    return 'ok';
  };

  return dfs(startNodeId, 0);
}

interface ContainmentResult {
  readonly status: 'found' | 'not-found' | 'cycle' | 'depth-exceeded';
  readonly via?: 'dom' | 'aria-owns';
  readonly pathVisibility?: AriaListboxVisibility;
}

/**
 * Checks whether `targetNodeId` is owned by `listboxNodeId` via DOM membership or valid
 * explicit aria-owns references, traversing nested groups while stopping at nested listboxes.
 */
function checkListboxOwnership(
  listboxNodeId: string,
  targetNodeId: string,
  index: DocumentIndex,
): ContainmentResult {
  const visiting = new Set<string>();

  const combineVisibility = (
    a: AriaListboxVisibility,
    b: AriaListboxVisibility,
  ): AriaListboxVisibility => {
    if (a === 'hidden' || b === 'hidden') return 'hidden';
    if (a === 'unknown' || b === 'unknown') return 'unknown';
    return 'visible';
  };

  const dfs = (
    currentId: string,
    depth: number,
    usedAriaOwns: boolean,
    inheritedVisibility: AriaListboxVisibility,
  ): ContainmentResult => {
    if (depth > MAX_OWNERSHIP_DEPTH) return { status: 'depth-exceeded' };
    if (visiting.has(currentId)) return { status: 'cycle' };
    visiting.add(currentId);

    const edges = index.children.get(currentId) ?? [];
    let bestNotFound: ContainmentResult = { status: 'not-found' };

    for (const edge of edges) {
      const child = edge.child;
      const edgeUsesAriaOwns = usedAriaOwns || edge.via === 'aria-owns';
      const currentVisibility = combineVisibility(inheritedVisibility, child.visibility);

      if (child.nodeId === targetNodeId) {
        visiting.delete(currentId);
        return {
          status: 'found',
          via: edgeUsesAriaOwns ? 'aria-owns' : 'dom',
          pathVisibility: currentVisibility,
        };
      }

      if (normalizeSingleRole(child.role) === 'listbox') {
        continue;
      }

      const sub = dfs(child.nodeId, depth + 1, edgeUsesAriaOwns, currentVisibility);
      if (sub.status === 'found') {
        visiting.delete(currentId);
        return sub;
      }
      if (sub.status === 'cycle' || sub.status === 'depth-exceeded') {
        bestNotFound = sub;
      }
    }

    visiting.delete(currentId);
    return bestNotFound;
  };

  const listboxNode = index.byNodeId.get(listboxNodeId);
  if (!listboxNode) return { status: 'not-found' };
  return dfs(listboxNodeId, 0, false, listboxNode.visibility);
}

/** Finds the nearest owning listbox(es) for a node, respecting DOM and explicit aria-owns. */
function findOwningListboxes(
  node: AriaListboxNode,
  index: DocumentIndex,
): { readonly listboxes: AriaListboxNode[]; readonly cycle: boolean } {
  const visiting = new Set<string>();
  const found = new Map<string, AriaListboxNode>();
  let cycle = false;

  const walkUp = (currentId: string, depth: number): void => {
    if (depth > MAX_OWNERSHIP_DEPTH) return;
    if (visiting.has(currentId)) {
      cycle = true;
      return;
    }
    visiting.add(currentId);
    for (const edge of index.parents.get(currentId) ?? []) {
      const parent = edge.parent;
      if (normalizeSingleRole(parent.role) === 'listbox') {
        found.set(parent.nodeId, parent);
        continue;
      }
      walkUp(parent.nodeId, depth + 1);
    }
    visiting.delete(currentId);
  };

  walkUp(node.nodeId, 0);
  return { listboxes: [...found.values()], cycle };
}

function resolveListboxForHost(
  host: AriaListboxNode,
  index: DocumentIndex,
):
  | { readonly ok: true; readonly listbox: AriaListboxNode }
  | { readonly ok: false; readonly reason: AriaListboxUnavailableReason } {
  const role = normalizeSingleRole(host.role);
  if (role === 'listbox') {
    return { ok: true, listbox: host };
  }
  if (role === 'combobox') {
    if (host.ariaControls === undefined) {
      return { ok: false, reason: 'missing-listbox' };
    }
    const tokens = splitTokens(host.ariaControls);
    if (tokens.length !== 1) {
      return { ok: false, reason: 'ambiguous-listbox' };
    }
    const matches = index.idsByScope.get(host.treeScope)?.get(tokens[0]!) ?? [];
    if (matches.length > 1) {
      return { ok: false, reason: 'ambiguous-listbox' };
    }
    if (matches.length === 0) {
      return {
        ok: false,
        reason:
          !index.document.complete || index.document.dynamicContent
            ? 'incomplete-document'
            : 'missing-listbox',
      };
    }
    const target = matches[0]!;
    if (normalizeSingleRole(target.role) !== 'listbox') {
      return { ok: false, reason: 'invalid-listbox-role' };
    }
    return { ok: true, listbox: target };
  }
  return { ok: false, reason: 'invalid-listbox-role' };
}

function extractRevision(revision: AriaListboxRevision): Map<string, AriaListboxSnapshotResult> {
  if (
    !revision ||
    typeof revision !== 'object' ||
    Array.isArray(revision) ||
    !Array.isArray(revision.documents) ||
    revision.documents.length > ARIA_RELATIONSHIP_MAX_DOCUMENTS
  )
    invalid();

  const counts = { nodeCount: 0, tokenCount: 0, characters: 0 };
  const documentIds = new Set<string>();
  const widgets = new Map<string, AriaListboxSnapshotResult>();

  for (const document of revision.documents) {
    if (
      !document ||
      !label(document.id) ||
      typeof document.complete !== 'boolean' ||
      typeof document.dynamicContent !== 'boolean' ||
      !Array.isArray(document.nodes) ||
      documentIds.has(document.id)
    )
      invalid();
    documentIds.add(document.id);
    counts.nodeCount += document.nodes.length;
    if (counts.nodeCount > ARIA_RELATIONSHIP_MAX_NODES) invalid();

    const index = buildDocumentIndex(document, counts);

    for (const node of document.nodes) {
      if (node.ariaActivedescendant === undefined) continue;

      const role = normalizeSingleRole(node.role);
      if (role !== 'listbox' && role !== 'combobox') continue;

      if (node.widgetKey === undefined) continue;
      if (widgets.has(node.widgetKey)) invalid();

      const location = copyLocation(node.location);
      const rawActive = node.ariaActivedescendant;
      const tokens = splitTokens(rawActive);
      const listboxResolution = resolveListboxForHost(node, index);

      const base = {
        widgetKey: node.widgetKey,
        document: document.id,
        treeScope: node.treeScope,
        hostNodeId: node.nodeId,
        hostRole: role,
        location,
        activeDescendant: rawActive.trim(),
      };

      if (!listboxResolution.ok) {
        widgets.set(node.widgetKey, {
          ...base,
          multiselectable: normalizeTriState(node.ariaMultiselectable) === 'true',
          activeSelected: 'unknown',
          ownedVia: 'none',
          popupReused: false,
          controlledByWidgetKeys: [],
          status: 'unavailable',
          reason: listboxResolution.reason,
        });
        continue;
      }

      const listbox = listboxResolution.listbox;
      const controlledBy = index.controlsByListboxNodeId.get(listbox.nodeId) ?? [];
      const popupReused = controlledBy.length > 1;
      const multiselectable = normalizeTriState(listbox.ariaMultiselectable) === 'true';

      const listboxFields = {
        ...base,
        listboxNodeId: listbox.nodeId,
        ...(listbox.id === undefined ? {} : { listboxId: listbox.id }),
        multiselectable,
        popupReused,
        controlledByWidgetKeys: [...controlledBy],
      };

      const cycleCheck = hasOwnershipCycle(listbox.nodeId, index.children);
      if (cycleCheck !== 'ok') {
        widgets.set(node.widgetKey, {
          ...listboxFields,
          activeSelected: 'unknown',
          ownedVia: 'none',
          status: 'unavailable',
          reason: cycleCheck === 'cycle' ? 'ownership-cycle' : 'ownership-depth-exceeded',
        });
        continue;
      }

      if (tokens.length !== 1) {
        widgets.set(node.widgetKey, {
          ...listboxFields,
          activeSelected: 'unknown',
          ownedVia: 'none',
          status: 'unavailable',
          reason: 'invalid-activedescendant',
        });
        continue;
      }

      const token = tokens[0]!;
      if (++counts.tokenCount > ARIA_RELATIONSHIP_MAX_TOKENS || token.length > 512) invalid();

      const matches = index.idsByScope.get(node.treeScope)?.get(token) ?? [];
      if (matches.length > 1) {
        widgets.set(node.widgetKey, {
          ...listboxFields,
          activeDescendant: token,
          activeSelected: 'unknown',
          ownedVia: 'none',
          status: 'ambiguous-id',
        });
        continue;
      }

      if (matches.length === 0) {
        if (!document.complete || document.dynamicContent) {
          widgets.set(node.widgetKey, {
            ...listboxFields,
            activeDescendant: token,
            activeSelected: 'unknown',
            ownedVia: 'none',
            status: 'unavailable',
            reason: 'incomplete-document',
          });
        } else {
          widgets.set(node.widgetKey, {
            ...listboxFields,
            activeDescendant: token,
            activeSelected: 'unknown',
            ownedVia: 'none',
            status: 'missing-target',
          });
        }
        continue;
      }

      const target = matches[0]!;
      const targetLocation = copyLocation(target.location);
      const activeSelected = normalizeTriState(target.ariaSelected);
      const ownership = checkListboxOwnership(listbox.nodeId, target.nodeId, index);

      if (ownership.status === 'cycle' || ownership.status === 'depth-exceeded') {
        widgets.set(node.widgetKey, {
          ...listboxFields,
          activeDescendant: token,
          targetNodeId: target.nodeId,
          targetLocation,
          activeSelected,
          ownedVia: 'none',
          status: 'unavailable',
          reason: ownership.status === 'cycle' ? 'ownership-cycle' : 'ownership-depth-exceeded',
        });
        continue;
      }

      if (ownership.status === 'not-found') {
        const owners = findOwningListboxes(target, index);
        if (owners.cycle) {
          widgets.set(node.widgetKey, {
            ...listboxFields,
            activeDescendant: token,
            targetNodeId: target.nodeId,
            targetLocation,
            activeSelected,
            ownedVia: 'none',
            status: 'unavailable',
            reason: 'ownership-cycle',
          });
          continue;
        }
        const otherListbox = owners.listboxes.find(
          (candidate) => candidate.nodeId !== listbox.nodeId,
        );
        if (otherListbox) {
          widgets.set(node.widgetKey, {
            ...listboxFields,
            activeDescendant: token,
            targetNodeId: target.nodeId,
            targetLocation,
            actualListboxNodeId: otherListbox.nodeId,
            ...(otherListbox.id === undefined ? {} : { actualListboxId: otherListbox.id }),
            activeSelected,
            ownedVia: 'none',
            status: 'moved-to-other-listbox',
          });
        } else {
          widgets.set(node.widgetKey, {
            ...listboxFields,
            activeDescendant: token,
            targetNodeId: target.nodeId,
            targetLocation,
            activeSelected,
            ownedVia: 'none',
            status: 'target-outside-listbox',
          });
        }
        continue;
      }

      const targetRole = normalizeSingleRole(target.role);
      if (targetRole === undefined) {
        widgets.set(node.widgetKey, {
          ...listboxFields,
          activeDescendant: token,
          targetNodeId: target.nodeId,
          targetLocation,
          activeSelected,
          ownedVia: ownership.via ?? 'none',
          status: 'unavailable',
          reason: 'unknown-target-role',
        });
        continue;
      }

      if (targetRole !== 'option') {
        widgets.set(node.widgetKey, {
          ...listboxFields,
          activeDescendant: token,
          targetNodeId: target.nodeId,
          targetLocation,
          activeSelected,
          ownedVia: ownership.via ?? 'none',
          status: 'unavailable',
          reason: 'target-not-option',
        });
        continue;
      }

      const pathVisibility = ownership.pathVisibility ?? target.visibility;
      if (pathVisibility === 'hidden') {
        widgets.set(node.widgetKey, {
          ...listboxFields,
          activeDescendant: token,
          targetNodeId: target.nodeId,
          targetLocation,
          activeSelected,
          ownedVia: ownership.via ?? 'none',
          status: 'hidden-option',
        });
        continue;
      }

      if (pathVisibility === 'unknown') {
        widgets.set(node.widgetKey, {
          ...listboxFields,
          activeDescendant: token,
          targetNodeId: target.nodeId,
          targetLocation,
          activeSelected,
          ownedVia: ownership.via ?? 'none',
          status: 'unavailable',
          reason: 'unknown-visibility',
        });
        continue;
      }

      widgets.set(node.widgetKey, {
        ...listboxFields,
        activeDescendant: token,
        targetNodeId: target.nodeId,
        targetLocation,
        activeSelected,
        ownedVia: ownership.via ?? 'none',
        status: 'valid',
      });
    }
  }

  return widgets;
}

function classifyComparison(
  before: AriaListboxSnapshotResult,
  after: AriaListboxSnapshotResult,
): AriaListboxComparisonChange {
  if (before.status === 'unavailable' || after.status === 'unavailable') {
    return 'indeterminate';
  }
  if (before.status === after.status) {
    return 'unchanged';
  }
  if (before.status === 'valid' && DEFINITE_DEFECTS.has(after.status)) {
    return 'regressed';
  }
  if (DEFINITE_DEFECTS.has(before.status) && after.status === 'valid') {
    return 'resolved';
  }
  return 'changed-defect';
}

/**
 * Compares bounded normalized listbox aria-activedescendant observations across two revisions.
 * Performs no keyboard execution, browser behavior analysis, or runtime verification.
 * When provenance and mappings are both supplied, observations are mapped through
 * mapAriaRuleEvidence from the existing accessibility rule mapping module.
 */
export function compareAriaListboxActiveOptions(
  input: AriaListboxActiveOptionInput,
  provenance?: AriaExecutionProvenance,
  mappings?: AriaListboxRuleMappings,
): AriaListboxActiveOptionReport {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    (provenance === undefined) !== (mappings === undefined)
  )
    invalid();

  const beforeWidgets = extractRevision(input.before);
  const afterWidgets = extractRevision(input.after);

  const allKeys = [...new Set([...beforeWidgets.keys(), ...afterWidgets.keys()])].sort(
    compareStrings,
  );

  const results: AriaListboxComparisonResult[] = [];
  const unpairedWidgets: AriaListboxUnpairedWidget[] = [];
  const observations: AriaListboxObservation[] = [];

  for (const widgetKey of allKeys) {
    const before = beforeWidgets.get(widgetKey);
    const after = afterWidgets.get(widgetKey);
    if (before && after) {
      const change = classifyComparison(before, after);
      const popupControlSetChanged = !sameStringSet(
        before.controlledByWidgetKeys,
        after.controlledByWidgetKeys,
      );
      results.push({
        widgetKey,
        change,
        before,
        after,
        popupReused: after.popupReused,
        popupControlSetChanged,
      });
      if (DEFINITE_DEFECTS.has(after.status) && observations.length < MAX_OBSERVATIONS) {
        observations.push({
          rule: ARIA_LISTBOX_ACTIVE_OPTION_RULE,
          location: copyLocation(after.location),
        });
      }
    } else if (before) {
      unpairedWidgets.push({ widgetKey, side: 'before', snapshot: before });
    } else if (after) {
      unpairedWidgets.push({ widgetKey, side: 'after', snapshot: after });
    }
  }

  const regressions = results.filter((result) => result.change === 'regressed');
  const indeterminate = results.filter((result) => result.change === 'indeterminate');

  if (provenance !== undefined && mappings !== undefined) {
    const mapped = mapAriaRuleEvidence(provenance, mappings, observations);
    return {
      validatorVersion: ARIA_LISTBOX_ACTIVE_OPTION_VERSION,
      evidenceLevel: 'static_tool',
      results,
      regressions,
      indeterminate,
      unpairedWidgets,
      observations,
      mappingVersion: mapped.mappingVersion,
      diagnostics: mapped.diagnostics,
    };
  }

  return {
    validatorVersion: ARIA_LISTBOX_ACTIVE_OPTION_VERSION,
    evidenceLevel: 'static_tool',
    results,
    regressions,
    indeterminate,
    unpairedWidgets,
    observations,
    diagnostics: [],
  };
}
