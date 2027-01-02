/** Offline combined retry bound for explicitly declared disjoint counters. */
export const RETRY_SHARED_COUNTER_GROUPS_VERSION = '1.0.0';
const LIMIT = 1000;

export interface RetrySharedCounterGroupSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface RetrySharedCounterErrorClass {
  readonly error: string;
  readonly kind: 'retryable' | 'terminal';
}

export interface RetrySharedCounterGroup {
  readonly group: string;
  readonly members: readonly string[];
  /** Retry count accumulated by this counter, after the shared initial attempt. */
  readonly maxRetries: number;
}

export interface RetrySharedCounterGroupsInput {
  readonly source?: RetrySharedCounterGroupSource;
  /** Declared total attempts, including the one shared initial attempt. */
  readonly maxTotalAttempts?: number;
  readonly errorClasses?: readonly RetrySharedCounterErrorClass[];
  readonly counterGroups?: readonly RetrySharedCounterGroup[];
  readonly sharedInitialAttemptConfirmed?: boolean;
  /** Explicitly false is required; true means an enforced global clamp exists. */
  readonly globalClampEnforced?: boolean;
  readonly resetSemantics?: 'no-reset' | 'unsupported';
}

export type RetrySharedCounterGroupsStatus = 'within-budget' | 'exceeds-budget' | 'inconclusive';
export type RetrySharedCounterGroupsDiagnosticCode =
  | 'unknown'
  | 'invalid-attempt-limit'
  | 'invalid-error-class'
  | 'invalid-counter-group'
  | 'duplicate-error-class'
  | 'duplicate-counter-group'
  | 'duplicate-membership'
  | 'unassigned-error-class'
  | 'unknown-group-member'
  | 'incoherent-terminal-classification'
  | 'terminal-error-retry'
  | 'global-clamp-enforced'
  | 'unsupported-reset-semantics'
  | 'unsafe-arithmetic'
  | 'combined-bound-exceeds-limit';

export interface RetrySharedCounterGroupsDiagnostic {
  readonly code: RetrySharedCounterGroupsDiagnosticCode;
  readonly sources: readonly RetrySharedCounterGroupSource[];
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_SHARED_COUNTER_GROUPS_VERSION;
}

export interface RetrySharedCounterGroupsResult {
  readonly status: RetrySharedCounterGroupsStatus;
  readonly totalAttemptLimit: number | null;
  /** Total worst-case attempts: one shared initial attempt plus each disjoint counter allowance. */
  readonly combinedAttemptBound: number | null;
  /** Sum of counter allowances, excluding the initial attempt. */
  readonly retryBound: number | null;
  readonly sharedInitialAttempts: 1 | null;
  readonly diagnostics: readonly RetrySharedCounterGroupsDiagnostic[];
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_SHARED_COUNTER_GROUPS_VERSION;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function validSource(value: unknown): value is RetrySharedCounterGroupSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as RetrySharedCounterGroupSource;
  return (
    identifier(source.repository) &&
    identifier(source.revision) &&
    typeof source.path === 'string' &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0
  );
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function retryCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** Caller declarations must be bound to a reviewed snapshot; this function does not inspect policy files. */
export function assessRetrySharedCounterGroups(
  input: RetrySharedCounterGroupsInput,
): RetrySharedCounterGroupsResult {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    (input.source !== undefined && !validSource(input.source)) ||
    (input.errorClasses !== undefined &&
      (!Array.isArray(input.errorClasses) || input.errorClasses.length > LIMIT)) ||
    (input.counterGroups !== undefined &&
      (!Array.isArray(input.counterGroups) || input.counterGroups.length > LIMIT))
  )
    throw new Error('invalid normalized input');

  const classes: readonly RetrySharedCounterErrorClass[] = input.errorClasses ?? [];
  const groups: readonly RetrySharedCounterGroup[] = input.counterGroups ?? [];
  for (let i = 0; i < classes.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(classes, i))
      throw new Error('invalid normalized input');
    const item = classes[i];
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      !identifier(item.error) ||
      !['retryable', 'terminal'].includes(item.kind)
    )
      throw new Error('invalid normalized input');
  }
  for (let i = 0; i < groups.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(groups, i))
      throw new Error('invalid normalized input');
    const group = groups[i];
    if (
      !group ||
      typeof group !== 'object' ||
      Array.isArray(group) ||
      !identifier(group.group) ||
      !Array.isArray(group.members) ||
      group.members.length === 0 ||
      group.members.length > LIMIT ||
      !retryCount(group.maxRetries)
    )
      throw new Error('invalid normalized input');
    for (let j = 0; j < group.members.length; j++) {
      if (!Object.prototype.hasOwnProperty.call(group.members, j) || !identifier(group.members[j]))
        throw new Error('invalid normalized input');
    }
  }

  const diagnostics: RetrySharedCounterGroupsDiagnostic[] = [];
  const sources = input.source
    ? [
        {
          repository: input.source.repository,
          revision: input.source.revision,
          path: input.source.path,
          line: input.source.line,
        },
      ]
    : [];
  const emit = (code: RetrySharedCounterGroupsDiagnosticCode) =>
    diagnostics.push({
      code,
      sources,
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_SHARED_COUNTER_GROUPS_VERSION,
    });

  if (input.maxTotalAttempts === undefined) emit('unknown');
  else if (!positiveInteger(input.maxTotalAttempts)) emit('invalid-attempt-limit');
  if (
    !input.source ||
    input.errorClasses === undefined ||
    classes.length === 0 ||
    input.counterGroups === undefined ||
    groups.length === 0
  )
    emit('unknown');
  if (input.sharedInitialAttemptConfirmed !== true) emit('unknown');
  if (input.globalClampEnforced === undefined) emit('unknown');
  else if (input.globalClampEnforced === true) emit('global-clamp-enforced');
  else if (input.globalClampEnforced !== false) throw new Error('invalid normalized input');
  if (input.resetSemantics === undefined) emit('unknown');
  else if (input.resetSemantics === 'unsupported') emit('unsupported-reset-semantics');
  else if (input.resetSemantics !== 'no-reset') throw new Error('invalid normalized input');

  const classByError = new Map<string, RetrySharedCounterErrorClass>();
  for (const item of classes) {
    if (classByError.has(item.error)) emit('duplicate-error-class');
    classByError.set(item.error, item);
  }
  const seenGroups = new Set<string>();
  const memberships = new Map<string, number>();
  for (const group of groups) {
    if (seenGroups.has(group.group)) emit('duplicate-counter-group');
    seenGroups.add(group.group);
    const memberClasses = group.members.map((member) => {
      memberships.set(member, (memberships.get(member) ?? 0) + 1);
      return classByError.get(member);
    });
    if (memberClasses.some((item) => item === undefined)) emit('unknown-group-member');
    if (new Set(memberClasses.filter(Boolean).map((item) => item!.kind)).size > 1)
      emit('incoherent-terminal-classification');
    if (memberClasses.some((item) => item?.kind === 'terminal') && group.maxRetries > 0)
      emit('terminal-error-retry');
  }
  for (const item of classes) {
    const count = memberships.get(item.error) ?? 0;
    if (count === 0) emit('unassigned-error-class');
    if (count > 1) emit('duplicate-membership');
  }

  const unresolved = diagnostics.length > 0;
  const emptyResult = (): RetrySharedCounterGroupsResult => ({
    status: 'inconclusive',
    totalAttemptLimit: positiveInteger(input.maxTotalAttempts) ? input.maxTotalAttempts : null,
    combinedAttemptBound: null,
    retryBound: null,
    sharedInitialAttempts: null,
    diagnostics,
    evidenceLevel: 'static_tool',
    validatorVersion: RETRY_SHARED_COUNTER_GROUPS_VERSION,
  });
  if (unresolved) return emptyResult();

  let retries = 0;
  for (const group of groups) {
    retries += group.maxRetries;
    if (!Number.isSafeInteger(retries) || retries >= Number.MAX_SAFE_INTEGER) {
      emit('unsafe-arithmetic');
      return emptyResult();
    }
  }
  const combinedAttemptBound = retries + 1;
  const status =
    combinedAttemptBound <= input.maxTotalAttempts! ? 'within-budget' : 'exceeds-budget';
  if (status === 'exceeds-budget') emit('combined-bound-exceeds-limit');
  return {
    status,
    totalAttemptLimit: input.maxTotalAttempts!,
    combinedAttemptBound,
    retryBound: retries,
    sharedInitialAttempts: 1,
    diagnostics,
    evidenceLevel: 'static_tool',
    validatorVersion: RETRY_SHARED_COUNTER_GROUPS_VERSION,
  };
}
