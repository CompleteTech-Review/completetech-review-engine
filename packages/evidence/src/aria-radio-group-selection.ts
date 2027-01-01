/** Caller-supplied, normalized ARIA radiogroup selection check. Offline and static only. */
export const ARIA_RADIO_GROUP_SELECTION_VERSION = '1.0.0';

const LIMIT = 1000;
const MAX_MEMBERSHIP_EDGES = 10_000;
const MAX_DIAGNOSTICS = 1000;

export interface AriaSourceLocation {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}

export type AriaCheckedState = 'true' | 'false' | 'mixed' | 'unset' | 'dynamic';

export interface AriaRadioGroupInput {
  readonly id: string;
  readonly location: AriaSourceLocation;
  readonly memberIds: readonly string[];
  readonly membershipComplete: boolean;
  readonly parentGroupId?: string | null;
}

export interface AriaControlNodeInput {
  readonly id: string;
  readonly role: string;
  readonly location: AriaSourceLocation;
  readonly checked: AriaCheckedState;
  readonly groupId: string | null;
}

export interface AriaRadioGroupSelectionInput {
  readonly groups: readonly AriaRadioGroupInput[];
  readonly controls: readonly AriaControlNodeInput[];
}

export interface AriaRadioGroupMemberLocation {
  readonly id: string;
  readonly location: AriaSourceLocation;
}

export interface AriaRadioGroupSelectionDiagnostic {
  readonly code: 'multiple_checked_radios';
  readonly groupId: string;
  readonly location: AriaSourceLocation;
  readonly conflictingMembers: readonly AriaRadioGroupMemberLocation[];
  readonly wcag: readonly string[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export interface AriaRadioGroupSelectionResult {
  readonly validatorVersion: string;
  readonly status: 'complete' | 'incomplete';
  readonly diagnostics: readonly AriaRadioGroupSelectionDiagnostic[];
  readonly incompleteGroups: number;
  readonly ambiguousGroups: number;
  readonly unresolvedControls: number;
  readonly dynamicControls: number;
  readonly truncated: boolean;
  readonly evidenceCeiling: 'static_tool';
}

const CHECKED_STATES = new Set<string>(['true', 'false', 'mixed', 'unset', 'dynamic']);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(value);
const nodeId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const validPath = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  value.length > 0 &&
  !value.startsWith('/') &&
  !value.includes('\\') &&
  value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

function invalid(): never {
  throw new Error('invalid normalized input');
}

function validateLocation(location: unknown): asserts location is AriaSourceLocation {
  if (
    !isRecord(location) ||
    !validPath(location.path) ||
    !positive(location.line) ||
    (location.column !== undefined && !positive(location.column))
  )
    invalid();
}

function copyLocation(location: AriaSourceLocation): AriaSourceLocation {
  return location.column === undefined
    ? { path: location.path, line: location.line }
    : { path: location.path, line: location.line, column: location.column };
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareLocation(left: AriaSourceLocation, right: AriaSourceLocation): number {
  return (
    compareStrings(left.path, right.path) ||
    left.line - right.line ||
    (left.column ?? 0) - (right.column ?? 0)
  );
}

function validateParentChain(groupById: ReadonlyMap<string, AriaRadioGroupInput>): void {
  const state = new Map<string, 'visiting' | 'visited'>();
  for (const [id, group] of groupById) {
    if (group.parentGroupId !== undefined && group.parentGroupId !== null) {
      if (!nodeId(group.parentGroupId) || !groupById.has(group.parentGroupId)) invalid();
    }
    if (state.has(id)) continue;
    let current: string | null | undefined = id;
    const path: string[] = [];
    let steps = 0;
    while (current !== undefined && current !== null) {
      if (++steps > groupById.size + 1) invalid();
      const mark = state.get(current);
      if (mark === 'visiting') invalid();
      if (mark === 'visited') break;
      state.set(current, 'visiting');
      path.push(current);
      const nextGroup = groupById.get(current);
      if (!nextGroup) invalid();
      const parent = nextGroup.parentGroupId;
      if (parent !== undefined && parent !== null) {
        if (!nodeId(parent) || !groupById.has(parent)) invalid();
      }
      current = parent;
    }
    for (const visitedId of path) state.set(visitedId, 'visited');
  }
}

/**
 * Evaluate explicit mutually exclusive selection inside normalized ARIA radiogroups.
 * Does not infer ownership from DOM proximity, require a default choice, or model
 * native browser normalization.
 */
export function evaluateAriaRadioGroupSelection(
  input: AriaRadioGroupSelectionInput,
): AriaRadioGroupSelectionResult {
  if (
    !isRecord(input) ||
    !Array.isArray(input.groups) ||
    input.groups.length > LIMIT ||
    !Array.isArray(input.controls) ||
    input.controls.length > LIMIT
  )
    invalid();

  const groupById = new Map<string, AriaRadioGroupInput>();
  const memberSetByGroup = new Map<string, Set<string>>();
  const duplicateInGroup = new Set<string>();
  const memberToGroups = new Map<string, Set<string>>();
  let totalEdges = 0;

  for (let i = 0; i < input.groups.length; i++) {
    if (!Object.hasOwn(input.groups, i)) invalid();
    const group = input.groups[i];
    if (
      !isRecord(group) ||
      !nodeId(group.id) ||
      !Array.isArray(group.memberIds) ||
      group.memberIds.length > LIMIT ||
      typeof group.membershipComplete !== 'boolean' ||
      (group.parentGroupId !== undefined &&
        group.parentGroupId !== null &&
        !nodeId(group.parentGroupId))
    )
      invalid();
    validateLocation(group.location);
    if (groupById.has(group.id)) invalid();

    totalEdges += group.memberIds.length;
    if (totalEdges > MAX_MEMBERSHIP_EDGES) invalid();

    const members = new Set<string>();
    for (let j = 0; j < group.memberIds.length; j++) {
      if (!Object.hasOwn(group.memberIds, j)) invalid();
      const memberId = group.memberIds[j];
      if (!nodeId(memberId)) invalid();
      if (members.has(memberId)) duplicateInGroup.add(group.id);
      members.add(memberId);
      let owners = memberToGroups.get(memberId);
      if (!owners) {
        owners = new Set<string>();
        memberToGroups.set(memberId, owners);
      }
      owners.add(group.id);
    }

    groupById.set(group.id, group as unknown as AriaRadioGroupInput);
    memberSetByGroup.set(group.id, members);
  }

  validateParentChain(groupById);

  const controlById = new Map<string, AriaControlNodeInput>();
  for (let i = 0; i < input.controls.length; i++) {
    if (!Object.hasOwn(input.controls, i)) invalid();
    const control = input.controls[i];
    if (
      !isRecord(control) ||
      !nodeId(control.id) ||
      !identifier(control.role) ||
      typeof control.checked !== 'string' ||
      !CHECKED_STATES.has(control.checked) ||
      !(control.groupId === null || nodeId(control.groupId))
    )
      invalid();
    validateLocation(control.location);
    if (controlById.has(control.id)) invalid();
    controlById.set(control.id, control as unknown as AriaControlNodeInput);
  }

  const incompleteGroupIds = new Set<string>();
  const ambiguousGroupIds = new Set<string>();

  for (const group of groupById.values()) {
    if (!group.membershipComplete) incompleteGroupIds.add(group.id);
    if (duplicateInGroup.has(group.id)) ambiguousGroupIds.add(group.id);
    const members = memberSetByGroup.get(group.id)!;
    for (const memberId of members) {
      if ((memberToGroups.get(memberId)?.size ?? 0) > 1) ambiguousGroupIds.add(group.id);
      const control = controlById.get(memberId);
      if (!control) {
        incompleteGroupIds.add(group.id);
        continue;
      }
      if (control.groupId === null) {
        incompleteGroupIds.add(group.id);
      } else if (control.groupId !== group.id) {
        ambiguousGroupIds.add(group.id);
        if (groupById.has(control.groupId)) ambiguousGroupIds.add(control.groupId);
      }
    }
  }

  let unresolvedControls = 0;
  let dynamicControls = 0;
  for (const control of controlById.values()) {
    if (control.role !== 'radio') continue;
    if (control.checked === 'dynamic') dynamicControls++;
    if (control.groupId === null) {
      unresolvedControls++;
      continue;
    }
    const ownerMembers = memberSetByGroup.get(control.groupId);
    if (!ownerMembers) {
      unresolvedControls++;
      continue;
    }
    if (!ownerMembers.has(control.id)) ambiguousGroupIds.add(control.groupId);
  }

  const diagnostics: AriaRadioGroupSelectionDiagnostic[] = [];
  for (const group of groupById.values()) {
    if (incompleteGroupIds.has(group.id) || ambiguousGroupIds.has(group.id)) continue;
    const members = memberSetByGroup.get(group.id)!;
    const checkedMembers: AriaRadioGroupMemberLocation[] = [];
    for (const memberId of members) {
      const control = controlById.get(memberId);
      if (control && control.role === 'radio' && control.checked === 'true') {
        checkedMembers.push({ id: control.id, location: copyLocation(control.location) });
      }
    }
    if (checkedMembers.length > 1) {
      checkedMembers.sort(
        (left, right) =>
          compareLocation(left.location, right.location) || compareStrings(left.id, right.id),
      );
      diagnostics.push({
        code: 'multiple_checked_radios',
        groupId: group.id,
        location: copyLocation(group.location),
        conflictingMembers: checkedMembers,
        wcag: [],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      });
    }
  }

  diagnostics.sort(
    (left, right) =>
      compareLocation(left.location, right.location) ||
      compareStrings(left.groupId, right.groupId) ||
      compareStrings(left.code, right.code),
  );

  const truncated = diagnostics.length > MAX_DIAGNOSTICS;
  const boundedDiagnostics = truncated ? diagnostics.slice(0, MAX_DIAGNOSTICS) : diagnostics;
  const incompleteGroups = incompleteGroupIds.size;
  const ambiguousGroups = ambiguousGroupIds.size;
  const complete =
    incompleteGroups === 0 &&
    ambiguousGroups === 0 &&
    unresolvedControls === 0 &&
    dynamicControls === 0 &&
    !truncated;

  return {
    validatorVersion: ARIA_RADIO_GROUP_SELECTION_VERSION,
    status: complete ? 'complete' : 'incomplete',
    diagnostics: boundedDiagnostics,
    incompleteGroups,
    ambiguousGroups,
    unresolvedControls,
    dynamicControls,
    truncated,
    evidenceCeiling: 'static_tool',
  };
}
