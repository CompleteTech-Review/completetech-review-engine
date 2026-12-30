/** Offline comparison of caller-normalized JourneyWise transition branches. */
export const JOURNEY_UNREACHABLE_TRANSITIONS_VERSION = '1.0.0';

export interface JourneyTransitionSourceLocation {
  readonly path: string;
  readonly line: number;
  readonly column: number;
}

export type JourneyTransitionGuard =
  | { readonly kind: 'always' }
  | { readonly kind: 'equals'; readonly field: string; readonly value: string }
  | { readonly kind: 'opaque' };

export interface JourneyGuardDomain {
  readonly field: string;
  readonly values: readonly string[];
  readonly complete: boolean;
}

export interface JourneyBranch {
  readonly id: string;
  readonly sourceState: string;
  readonly eventId: string;
  readonly targetState: string;
  readonly guard: JourneyTransitionGuard;
  readonly source: JourneyTransitionSourceLocation;
}

export interface JourneyTransitionInventory {
  readonly complete: boolean;
  readonly firstMatchSemantics: boolean;
  readonly branches: readonly JourneyBranch[];
  readonly domains: readonly JourneyGuardDomain[];
}

export interface JourneyUnreachableTransitionsInput {
  readonly before: JourneyTransitionInventory;
  readonly after: JourneyTransitionInventory;
}

export type JourneyUnreachableTransitionsDiagnostic =
  | {
      readonly code: 'transition-shadowed';
      readonly transitionId: string;
      readonly sourceState: string;
      readonly eventId: string;
      readonly targetState: string;
      readonly beforeSource: JourneyTransitionSourceLocation;
      readonly afterSource: JourneyTransitionSourceLocation;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

export interface JourneyUnreachableTransitionsResult {
  readonly validatorVersion: typeof JOURNEY_UNREACHABLE_TRANSITIONS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly JourneyUnreachableTransitionsDiagnostic[];
}

const LIMIT_ITEMS = 10_000;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const tuple = (...parts: string[]) => JSON.stringify(parts);
const validLocation = (value: JourneyTransitionSourceLocation) =>
  !!value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  typeof value.path === 'string' &&
  value.path.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value.path) &&
  Number.isSafeInteger(value.line) &&
  value.line > 0 &&
  Number.isSafeInteger(value.column) &&
  value.column > 0;

function readInventory(value: JourneyTransitionInventory) {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.complete !== 'boolean' ||
    typeof value.firstMatchSemantics !== 'boolean' ||
    !Array.isArray(value.branches) ||
    !Array.isArray(value.domains) ||
    value.branches.length + value.domains.length > LIMIT_ITEMS
  )
    throw new Error('invalid or oversized journey transition inventory');

  const domains = new Map<string, Set<string>>();
  let unknown = !value.complete || !value.firstMatchSemantics;
  for (const domain of value.domains) {
    if (
      !domain ||
      typeof domain !== 'object' ||
      !IDENTIFIER.test(domain.field) ||
      typeof domain.complete !== 'boolean' ||
      !Array.isArray(domain.values) ||
      domain.values.length === 0 ||
      domains.has(domain.field)
    ) {
      throw new Error('invalid journey guard domain');
    }
    const values = new Set<string>();
    for (const item of domain.values) {
      if (typeof item !== 'string' || item.length === 0 || item.length > 128 || values.has(item))
        throw new Error('invalid journey guard domain value');
      values.add(item);
    }
    if (!domain.complete) unknown = true;
    domains.set(domain.field, values);
  }

  const branches = new Map<string, JourneyBranch>();
  const groups = new Map<string, JourneyBranch[]>();
  for (const branch of value.branches) {
    if (
      !branch ||
      typeof branch !== 'object' ||
      ![branch.id, branch.sourceState, branch.eventId, branch.targetState].every(
        (part) => typeof part === 'string' && IDENTIFIER.test(part),
      ) ||
      !validLocation(branch.source)
    ) {
      throw new Error('invalid journey branch');
    }
    if (branches.has(branch.id)) throw new Error('duplicate journey branch identity');
    if (!branch.guard || typeof branch.guard !== 'object') throw new Error('invalid journey guard');
    if (branch.guard.kind === 'opaque') unknown = true;
    else if (branch.guard.kind === 'equals') {
      if (
        !IDENTIFIER.test(branch.guard.field) ||
        typeof branch.guard.value !== 'string' ||
        branch.guard.value.length === 0 ||
        branch.guard.value.length > 128
      )
        throw new Error('invalid journey equality guard');
      const domain = domains.get(branch.guard.field);
      if (!domain || !domain.has(branch.guard.value)) unknown = true;
    } else if (branch.guard.kind !== 'always') throw new Error('invalid journey guard');
    const normalized = { ...branch, source: { ...branch.source } };
    branches.set(branch.id, normalized);
    const groupKey = tuple(branch.sourceState, branch.eventId);
    const group = groups.get(groupKey) ?? [];
    group.push(normalized);
    groups.set(groupKey, group);
  }
  for (const group of groups.values()) {
    const fields = new Set(
      group.flatMap((branch) => (branch.guard.kind === 'equals' ? [branch.guard.field] : [])),
    );
    if (fields.size === 0 && domains.size === 1) fields.add([...domains.keys()][0]!);
    if (fields.size !== 1) unknown = true;
    else {
      const field = [...fields][0]!;
      if (!domains.has(field)) unknown = true;
      if (group.some((branch) => branch.guard.kind === 'equals' && branch.guard.field !== field))
        unknown = true;
    }
  }
  return { branches, groups, domains, unknown };
}

function selection(
  group: readonly JourneyBranch[],
  domains: Map<string, Set<string>>,
): Map<string, boolean> | undefined {
  const field =
    group.find((item) => item.guard.kind === 'equals')?.guard.kind === 'equals'
      ? (
          group.find((item) => item.guard.kind === 'equals')!.guard as Extract<
            JourneyTransitionGuard,
            { kind: 'equals' }
          >
        ).field
      : domains.size === 1
        ? [...domains.keys()][0]
        : undefined;
  const domain = field ? domains.get(field) : undefined;
  if (!domain) return undefined;
  const claimed = new Set<string>();
  const result = new Map<string, boolean>();
  for (const branch of group) {
    let selectable = false;
    for (const value of domain) {
      const matches =
        branch.guard.kind === 'always' ||
        (branch.guard.kind === 'equals' &&
          branch.guard.field === field &&
          branch.guard.value === value);
      if (!matches) continue;
      if (!claimed.has(value)) selectable = true;
      claimed.add(value);
    }
    result.set(branch.id, selectable);
  }
  return result;
}

/** Finds retained branch identities that lose every value under ordered first-match selection. */
export function compareJourneyUnreachableTransitions(
  input: JourneyUnreachableTransitionsInput,
): JourneyUnreachableTransitionsResult {
  if (!input || typeof input !== 'object') throw new Error('invalid input');
  const before = readInventory(input.before);
  const after = readInventory(input.after);
  const base = {
    validatorVersion:
      JOURNEY_UNREACHABLE_TRANSITIONS_VERSION as typeof JOURNEY_UNREACHABLE_TRANSITIONS_VERSION,
    evidenceLevel: 'model_inferred' as const,
  };
  if (before.unknown || after.unknown)
    return {
      ...base,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    };

  const diagnostics: JourneyUnreachableTransitionsDiagnostic[] = [];
  for (const [id, previous] of [...before.branches].sort(([a], [b]) => compare(a, b))) {
    const current = after.branches.get(id);
    if (!current) continue;
    if (
      previous.sourceState !== current.sourceState ||
      previous.eventId !== current.eventId ||
      previous.targetState !== current.targetState
    )
      continue;
    const group = after.groups.get(tuple(current.sourceState, current.eventId))!;
    const beforeGroup = before.groups.get(tuple(previous.sourceState, previous.eventId))!;
    const afterSelection = selection(group, after.domains);
    const beforeSelection = selection(beforeGroup, before.domains);
    if (!afterSelection || !beforeSelection)
      return {
        ...base,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      };
    const field =
      current.guard.kind === 'equals'
        ? current.guard.field
        : group.find((item) => item.guard.kind === 'equals')?.guard.kind === 'equals'
          ? (
              group.find((item) => item.guard.kind === 'equals')!.guard as Extract<
                JourneyTransitionGuard,
                { kind: 'equals' }
              >
            ).field
          : [...after.domains.keys()][0];
    const beforeValues = field ? before.domains.get(field) : undefined;
    const afterValues = field ? after.domains.get(field) : undefined;
    if (
      !beforeValues ||
      !afterValues ||
      beforeValues.size !== afterValues.size ||
      [...beforeValues].some((value) => !afterValues.has(value))
    )
      return {
        ...base,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      };
    if (beforeSelection.get(id) && !afterSelection.get(id))
      diagnostics.push({
        code: 'transition-shadowed',
        transitionId: id,
        sourceState: current.sourceState,
        eventId: current.eventId,
        targetState: current.targetState,
        beforeSource: previous.source,
        afterSource: current.source,
        evidenceLevel: 'model_inferred',
      });
  }
  return { ...base, status: 'complete', diagnostics };
}
