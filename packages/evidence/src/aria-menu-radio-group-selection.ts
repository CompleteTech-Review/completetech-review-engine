import {
  mapAriaRuleEvidence,
  type AriaExecutionProvenance,
  type AriaLocation,
  type AriaObservation,
  type AriaRuleDiagnostic,
  type AriaRuleMapping,
} from './aria-rule-evidence.js';
import { repositoryRelativePath } from './changed-lines.js';

/**
 * Offline static comparator for newly introduced ARIA menuitemradio selection
 * conflicts across before and after snapshots. Resolves caller-normalized role
 * and ownership records only; runs no browser, parser, or runtime interaction.
 */
export const ARIA_MENU_RADIO_GROUP_SELECTION_VERSION = '1.0.0';
export const ARIA_MENU_RADIO_GROUP_SELECTION_RULE = 'aria/menu-radio-group-selection-conflict';
export const ARIA_MENU_RADIO_MAX_NODES = 1000;
export const ARIA_MENU_RADIO_MAX_OWNERSHIP = 2000;

const IDENTIFIER = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/u;
const ROLE = /^[a-z][a-z0-9-]{0,63}$/u;
const CHECKED_STATES = new Set(['true', 'false', 'mixed', 'unknown']);
const OWNERSHIP_SOURCES = new Set(['dom', 'aria-owns']);
const TRANSPARENT_ROLES = new Set(['none', 'presentation', 'generic']);

export type AriaMenuItemCheckedState = 'true' | 'false' | 'mixed' | 'unknown';
export type AriaOwnershipSource = 'dom' | 'aria-owns';
export type AriaMenuContainerRole = 'menu' | 'menubar';
export type AriaMenuRadioGroupKind = 'menu' | 'group';

export interface AriaMenuRadioNode {
  readonly id: string;
  readonly role: string;
  readonly ariaChecked?: AriaMenuItemCheckedState;
  readonly location: AriaLocation;
}

export interface AriaOwnershipRecord {
  readonly ownerId: string;
  readonly ownedId: string;
  readonly source?: AriaOwnershipSource;
}

export interface AriaMenuRadioSnapshot {
  readonly nodes: readonly AriaMenuRadioNode[];
  readonly ownership: readonly AriaOwnershipRecord[];
}

export interface AriaMenuRadioGroupSelectionInput {
  readonly rule?: string;
  readonly before: AriaMenuRadioSnapshot;
  readonly after: AriaMenuRadioSnapshot;
}

export interface AriaMenuRadioCheckedItem {
  readonly id: string;
  readonly location: AriaLocation;
}

export interface AriaMenuRadioGroupDiagnostic extends AriaRuleDiagnostic {
  readonly menuId: string;
  readonly menuRole: AriaMenuContainerRole;
  readonly menuLocation: AriaLocation;
  readonly groupId: string;
  readonly groupKind: AriaMenuRadioGroupKind;
  readonly checkedItemIds: readonly string[];
  readonly checkedItems: readonly AriaMenuRadioCheckedItem[];
  readonly beforeCheckedItemIds: readonly string[];
}

export type AriaMenuRadioOwnershipAnomalyKind =
  'duplicate_ownership' | 'ownership_cycle' | 'unowned_menu_group';

export interface AriaMenuRadioOwnershipAnomaly {
  readonly kind: AriaMenuRadioOwnershipAnomalyKind;
  readonly side: 'before' | 'after';
  readonly nodeId?: string;
  readonly ownerIds?: readonly string[];
  readonly nodeIds?: readonly string[];
  readonly location: AriaLocation;
}

export interface AriaMenuRadioGroupSummary {
  readonly beforeGroups: number;
  readonly afterGroups: number;
  readonly newConflicts: number;
  readonly preExistingConflicts: number;
  readonly unknownCheckedItemsBefore: number;
  readonly unknownCheckedItemsAfter: number;
  readonly ignoredCheckboxesBefore: number;
  readonly ignoredCheckboxesAfter: number;
  readonly deduplicatedEdgesBefore: number;
  readonly deduplicatedEdgesAfter: number;
}

export interface AriaMenuRadioGroupSelectionResult {
  readonly validatorVersion: typeof ARIA_MENU_RADIO_GROUP_SELECTION_VERSION;
  readonly mappingVersion: string;
  readonly rule: string;
  readonly status: 'complete' | 'incomplete';
  readonly diagnostics: readonly AriaMenuRadioGroupDiagnostic[];
  readonly anomalies: readonly AriaMenuRadioOwnershipAnomaly[];
  readonly summary: AriaMenuRadioGroupSummary;
  readonly evidenceCeiling: 'static_tool';
  readonly evidenceClaims: {
    readonly conformance: false;
    readonly browserExecuted: false;
    readonly runtimeInteraction: false;
  };
}

interface ResolvedGroup {
  readonly menuId: string;
  readonly menuRole: AriaMenuContainerRole;
  readonly menuLocation: AriaLocation;
  readonly groupId: string;
  readonly groupKind: AriaMenuRadioGroupKind;
  readonly groupLocation: AriaLocation;
  readonly checkedItems: AriaMenuRadioCheckedItem[];
  readonly uncheckedItemIds: string[];
  readonly unknownItemIds: string[];
}

interface AnalyzedSnapshot {
  readonly groups: ReadonlyMap<string, ResolvedGroup>;
  readonly excludedNodeIds: ReadonlySet<string>;
  readonly anomalies: readonly AriaMenuRadioOwnershipAnomaly[];
  readonly unknownCheckedItems: number;
  readonly ignoredCheckboxes: number;
  readonly deduplicatedEdges: number;
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function validIdentifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}

function validRole(value: unknown): value is string {
  return typeof value === 'string' && ROLE.test(value);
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

function copyLocation(location: AriaLocation): AriaLocation {
  return {
    path: location.path,
    line: location.line,
    ...(location.column === undefined ? {} : { column: location.column }),
    ...(location.endLine === undefined ? {} : { endLine: location.endLine }),
    ...(location.endColumn === undefined ? {} : { endColumn: location.endColumn }),
  };
}

function groupKey(menuId: string, groupId: string): string {
  return JSON.stringify([menuId, groupId]);
}

function isMenuRole(role: string): role is AriaMenuContainerRole {
  return role === 'menu' || role === 'menubar';
}

/** Iterative Tarjan SCC plus self-loop detection; stack-safe at bounded input sizes. */
function findCyclicComponents(adjacency: readonly (readonly number[])[]): number[][] {
  const count = adjacency.length;
  const indices = new Int32Array(count).fill(-1);
  const lowlink = new Int32Array(count);
  const onStack = new Uint8Array(count);
  const sccStack: number[] = [];
  const callStack: Array<{ node: number; next: number }> = [];
  const components: number[][] = [];
  let nextIndex = 0;

  for (let root = 0; root < count; root++) {
    if (indices[root] !== -1) continue;
    indices[root] = nextIndex;
    lowlink[root] = nextIndex;
    nextIndex++;
    sccStack.push(root);
    onStack[root] = 1;
    callStack.push({ node: root, next: 0 });

    while (callStack.length > 0) {
      const frame = callStack[callStack.length - 1]!;
      const u = frame.node;
      const neighbors = adjacency[u]!;
      if (frame.next < neighbors.length) {
        const v = neighbors[frame.next++]!;
        if (indices[v] === -1) {
          indices[v] = nextIndex;
          lowlink[v] = nextIndex;
          nextIndex++;
          sccStack.push(v);
          onStack[v] = 1;
          callStack.push({ node: v, next: 0 });
        } else if (onStack[v] === 1 && indices[v]! < lowlink[u]!) {
          lowlink[u] = indices[v]!;
        }
      } else {
        callStack.pop();
        if (callStack.length > 0) {
          const parent = callStack[callStack.length - 1]!.node;
          if (lowlink[u]! < lowlink[parent]!) lowlink[parent] = lowlink[u]!;
        }
        if (lowlink[u] === indices[u]) {
          const component: number[] = [];
          while (true) {
            const member = sccStack.pop()!;
            onStack[member] = 0;
            component.push(member);
            if (member === u) break;
          }
          const isSelfLoop = component.length === 1 && adjacency[u]!.includes(u);
          if (component.length >= 2 || isSelfLoop) {
            component.sort((a, b) => a - b);
            components.push(component);
          }
        }
      }
    }
  }

  components.sort((left, right) => left[0]! - right[0]!);
  return components;
}

function analyzeSnapshot(
  side: 'before' | 'after',
  snapshot: AriaMenuRadioSnapshot,
): AnalyzedSnapshot {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    !Array.isArray(snapshot.nodes) ||
    snapshot.nodes.length > ARIA_MENU_RADIO_MAX_NODES ||
    !Array.isArray(snapshot.ownership) ||
    snapshot.ownership.length > ARIA_MENU_RADIO_MAX_OWNERSHIP
  )
    invalid();

  const nodesById = new Map<string, AriaMenuRadioNode>();
  for (let i = 0; i < snapshot.nodes.length; i++) {
    if (!Object.hasOwn(snapshot.nodes, i)) invalid();
    const raw = snapshot.nodes[i];
    if (
      !raw ||
      typeof raw !== 'object' ||
      Array.isArray(raw) ||
      !validIdentifier(raw.id) ||
      nodesById.has(raw.id) ||
      !validRole(raw.role) ||
      (raw.ariaChecked !== undefined && !CHECKED_STATES.has(raw.ariaChecked))
    )
      invalid();
    const location = normalizeLocation(raw.location);
    nodesById.set(raw.id, {
      id: raw.id,
      role: raw.role,
      ...(raw.ariaChecked === undefined ? {} : { ariaChecked: raw.ariaChecked }),
      location,
    });
  }

  const sortedNodeIds = [...nodesById.keys()].sort(compareText);
  const indexById = new Map<string, number>();
  for (let i = 0; i < sortedNodeIds.length; i++) {
    indexById.set(sortedNodeIds[i]!, i);
  }

  const childrenById = new Map<string, string[]>();
  const ownersById = new Map<string, Set<string>>();
  const seenEdges = new Set<string>();
  let deduplicatedEdges = 0;

  for (let i = 0; i < snapshot.ownership.length; i++) {
    if (!Object.hasOwn(snapshot.ownership, i)) invalid();
    const record = snapshot.ownership[i];
    if (
      !record ||
      typeof record !== 'object' ||
      Array.isArray(record) ||
      !validIdentifier(record.ownerId) ||
      !validIdentifier(record.ownedId) ||
      !nodesById.has(record.ownerId) ||
      !nodesById.has(record.ownedId) ||
      (record.source !== undefined && !OWNERSHIP_SOURCES.has(record.source))
    )
      invalid();

    const edgeKey = JSON.stringify([record.ownerId, record.ownedId]);
    if (seenEdges.has(edgeKey)) {
      deduplicatedEdges++;
      continue;
    }
    seenEdges.add(edgeKey);

    const children = childrenById.get(record.ownerId) ?? [];
    children.push(record.ownedId);
    childrenById.set(record.ownerId, children);

    const owners = ownersById.get(record.ownedId) ?? new Set<string>();
    owners.add(record.ownerId);
    ownersById.set(record.ownedId, owners);
  }

  const adjacency: number[][] = Array.from({ length: sortedNodeIds.length }, () => []);
  for (let i = 0; i < sortedNodeIds.length; i++) {
    const id = sortedNodeIds[i]!;
    const children = childrenById.get(id);
    if (!children) continue;
    children.sort(compareText);
    adjacency[i] = children.map((childId) => indexById.get(childId)!);
  }

  const anomalies: AriaMenuRadioOwnershipAnomaly[] = [];
  const excludedNodeIds = new Set<string>();
  const cycleGroupByNode = new Map<string, number>();

  const cyclicComponents = findCyclicComponents(adjacency);
  for (let cycleIndex = 0; cycleIndex < cyclicComponents.length; cycleIndex++) {
    const component = cyclicComponents[cycleIndex]!;
    const memberIds = component.map((idx) => sortedNodeIds[idx]!);
    for (const memberId of memberIds) {
      excludedNodeIds.add(memberId);
      cycleGroupByNode.set(memberId, cycleIndex);
    }
    anomalies.push({
      kind: 'ownership_cycle',
      side,
      nodeIds: memberIds,
      location: copyLocation(nodesById.get(memberIds[0]!)!.location),
    });
  }

  for (const nodeId of sortedNodeIds) {
    const owners = ownersById.get(nodeId);
    if (!owners || owners.size <= 1) continue;
    const nodeCycle = cycleGroupByNode.get(nodeId);
    const nonCycleOwners =
      nodeCycle === undefined
        ? [...owners]
        : [...owners].filter((ownerId) => cycleGroupByNode.get(ownerId) !== nodeCycle);
    if (nonCycleOwners.length <= 1) continue;
    excludedNodeIds.add(nodeId);
    anomalies.push({
      kind: 'duplicate_ownership',
      side,
      nodeId,
      ownerIds: nonCycleOwners.sort(compareText),
      location: copyLocation(nodesById.get(nodeId)!.location),
    });
  }

  const groups = new Map<string, ResolvedGroup>();
  const visitedGroups = new Set<string>();
  let unknownCheckedItems = 0;
  let ignoredCheckboxes = 0;

  const ensureGroup = (
    menuNode: AriaMenuRadioNode,
    menuRole: AriaMenuContainerRole,
    groupNode: AriaMenuRadioNode,
    groupKind: AriaMenuRadioGroupKind,
  ): ResolvedGroup => {
    const key = groupKey(menuNode.id, groupNode.id);
    let group = groups.get(key);
    if (!group) {
      group = {
        menuId: menuNode.id,
        menuRole,
        menuLocation: copyLocation(menuNode.location),
        groupId: groupNode.id,
        groupKind,
        groupLocation: copyLocation(groupNode.location),
        checkedItems: [],
        uncheckedItemIds: [],
        unknownItemIds: [],
      };
      groups.set(key, group);
    }
    return group;
  };

  for (const menuId of sortedNodeIds) {
    if (excludedNodeIds.has(menuId)) continue;
    const menuNode = nodesById.get(menuId)!;
    if (!isMenuRole(menuNode.role)) continue;
    const menuRole = menuNode.role;

    const visitedInMenu = new Set<string>([menuId]);
    const queue: Array<{
      readonly currentId: string;
      readonly groupNode: AriaMenuRadioNode;
      readonly groupKind: AriaMenuRadioGroupKind;
    }> = [{ currentId: menuId, groupNode: menuNode, groupKind: 'menu' }];

    for (let head = 0; head < queue.length; head++) {
      const { currentId, groupNode, groupKind } = queue[head]!;
      const children = childrenById.get(currentId);
      if (!children) continue;

      for (const childId of children) {
        if (excludedNodeIds.has(childId) || visitedInMenu.has(childId)) continue;
        const child = nodesById.get(childId)!;

        if (isMenuRole(child.role)) {
          // Nested submenu defines an independent menu boundary; resolved in outer loop.
          continue;
        }
        if (child.role === 'group') {
          visitedInMenu.add(childId);
          visitedGroups.add(childId);
          queue.push({ currentId: childId, groupNode: child, groupKind: 'group' });
          continue;
        }
        if (child.role === 'menuitemradio') {
          visitedInMenu.add(childId);
          const group = ensureGroup(menuNode, menuRole, groupNode, groupKind);
          if (child.ariaChecked === 'true') {
            group.checkedItems.push({ id: child.id, location: copyLocation(child.location) });
          } else if (child.ariaChecked === 'false') {
            group.uncheckedItemIds.push(child.id);
          } else {
            group.unknownItemIds.push(child.id);
            unknownCheckedItems++;
          }
          continue;
        }
        if (child.role === 'menuitemcheckbox') {
          visitedInMenu.add(childId);
          ignoredCheckboxes++;
          continue;
        }
        if (TRANSPARENT_ROLES.has(child.role)) {
          visitedInMenu.add(childId);
          queue.push({ currentId: childId, groupNode, groupKind });
        }
      }
    }
  }

  // Flag explicit groups outside any menu/menubar only when they directly own radio menu items.
  for (const nodeId of sortedNodeIds) {
    if (excludedNodeIds.has(nodeId) || visitedGroups.has(nodeId)) continue;
    const node = nodesById.get(nodeId)!;
    if (node.role !== 'group') continue;

    const visited = new Set<string>([nodeId]);
    const queue: string[] = [nodeId];
    let ownsRadioItem = false;

    for (let head = 0; head < queue.length && !ownsRadioItem; head++) {
      const currentId = queue[head]!;
      const children = childrenById.get(currentId);
      if (!children) continue;
      for (const childId of children) {
        if (excludedNodeIds.has(childId) || visited.has(childId)) continue;
        const child = nodesById.get(childId)!;
        if (isMenuRole(child.role) || child.role === 'group') continue;
        if (child.role === 'menuitemradio') {
          ownsRadioItem = true;
          break;
        }
        if (TRANSPARENT_ROLES.has(child.role)) {
          visited.add(childId);
          queue.push(childId);
        }
      }
    }

    if (ownsRadioItem) {
      anomalies.push({
        kind: 'unowned_menu_group',
        side,
        nodeId,
        location: copyLocation(node.location),
      });
    }
  }

  for (const group of groups.values()) {
    group.checkedItems.sort((left, right) => compareText(left.id, right.id));
    group.uncheckedItemIds.sort(compareText);
    group.unknownItemIds.sort(compareText);
  }

  return {
    groups,
    excludedNodeIds,
    anomalies,
    unknownCheckedItems,
    ignoredCheckboxes,
    deduplicatedEdges,
  };
}

function anomalySortKey(anomaly: AriaMenuRadioOwnershipAnomaly): string {
  const identity = anomaly.nodeId ?? anomaly.nodeIds?.[0] ?? '';
  return JSON.stringify([
    anomaly.side,
    anomaly.kind,
    identity,
    anomaly.location.path,
    anomaly.location.line,
    anomaly.location.column ?? 0,
  ]);
}

/**
 * Compares before and after caller-normalized role and ownership snapshots to
 * report menu or explicit radio groups that newly contain multiple checked
 * `menuitemradio` items. Uses `mapAriaRuleEvidence` for Tier 0 `static_tool`
 * provenance and WCAG mapping and makes no runtime interaction claims.
 */
export function evaluateAriaMenuRadioGroupSelection(
  provenance: AriaExecutionProvenance,
  mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] },
  input: AriaMenuRadioGroupSelectionInput,
): AriaMenuRadioGroupSelectionResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid();
  const rule = input.rule === undefined ? ARIA_MENU_RADIO_GROUP_SELECTION_RULE : input.rule;
  if (!validIdentifier(rule)) invalid();

  // Validate execution provenance and versioned mappings upfront even with zero findings.
  const baselineMapping = mapAriaRuleEvidence(provenance, mappings, []);

  const before = analyzeSnapshot('before', input.before);
  const after = analyzeSnapshot('after', input.after);

  const candidates: Array<{
    readonly afterGroup: ResolvedGroup;
    readonly beforeCheckedItemIds: readonly string[];
  }> = [];
  let preExistingConflicts = 0;

  for (const [key, afterGroup] of after.groups.entries()) {
    if (afterGroup.checkedItems.length <= 1) continue;

    // Suppress new-conflict claim if the group or its menu could not be resolved in `before`.
    if (
      before.excludedNodeIds.has(afterGroup.menuId) ||
      before.excludedNodeIds.has(afterGroup.groupId)
    )
      continue;

    const beforeGroup = before.groups.get(key);
    const beforeCheckedItemIds = beforeGroup ? beforeGroup.checkedItems.map((item) => item.id) : [];

    if (beforeCheckedItemIds.length > 1) {
      preExistingConflicts++;
      continue;
    }

    candidates.push({ afterGroup, beforeCheckedItemIds });
  }

  candidates.sort((left, right) => {
    const a = JSON.stringify([
      left.afterGroup.menuId,
      left.afterGroup.groupId,
      left.afterGroup.groupLocation.path,
      left.afterGroup.groupLocation.line,
      left.afterGroup.groupLocation.column ?? 0,
    ]);
    const b = JSON.stringify([
      right.afterGroup.menuId,
      right.afterGroup.groupId,
      right.afterGroup.groupLocation.path,
      right.afterGroup.groupLocation.line,
      right.afterGroup.groupLocation.column ?? 0,
    ]);
    return compareText(a, b);
  });

  const observations: AriaObservation[] = candidates.map(({ afterGroup }) => ({
    rule,
    location: copyLocation(afterGroup.groupLocation),
  }));
  const mapped =
    observations.length === 0
      ? baselineMapping
      : mapAriaRuleEvidence(provenance, mappings, observations);

  const diagnostics: AriaMenuRadioGroupDiagnostic[] = mapped.diagnostics.map(
    (diagnostic, index) => {
      const candidate = candidates[index]!;
      const { afterGroup, beforeCheckedItemIds } = candidate;
      return {
        ...diagnostic,
        menuId: afterGroup.menuId,
        menuRole: afterGroup.menuRole,
        menuLocation: copyLocation(afterGroup.menuLocation),
        groupId: afterGroup.groupId,
        groupKind: afterGroup.groupKind,
        checkedItemIds: afterGroup.checkedItems.map((item) => item.id),
        checkedItems: afterGroup.checkedItems.map((item) => ({
          id: item.id,
          location: copyLocation(item.location),
        })),
        beforeCheckedItemIds,
      };
    },
  );

  const anomalies = [...before.anomalies, ...after.anomalies].sort((left, right) =>
    compareText(anomalySortKey(left), anomalySortKey(right)),
  );

  const incomplete =
    anomalies.length > 0 || before.unknownCheckedItems > 0 || after.unknownCheckedItems > 0;

  return {
    validatorVersion: ARIA_MENU_RADIO_GROUP_SELECTION_VERSION,
    mappingVersion: mapped.mappingVersion,
    rule,
    status: incomplete ? 'incomplete' : 'complete',
    diagnostics,
    anomalies,
    summary: {
      beforeGroups: before.groups.size,
      afterGroups: after.groups.size,
      newConflicts: diagnostics.length,
      preExistingConflicts,
      unknownCheckedItemsBefore: before.unknownCheckedItems,
      unknownCheckedItemsAfter: after.unknownCheckedItems,
      ignoredCheckboxesBefore: before.ignoredCheckboxes,
      ignoredCheckboxesAfter: after.ignoredCheckboxes,
      deduplicatedEdgesBefore: before.deduplicatedEdges,
      deduplicatedEdgesAfter: after.deduplicatedEdges,
    },
    evidenceCeiling: 'static_tool',
    evidenceClaims: {
      conformance: false,
      browserExecuted: false,
      runtimeInteraction: false,
    },
  };
}
