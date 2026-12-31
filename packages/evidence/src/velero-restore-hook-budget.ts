/** Offline estimate of caller-declared sequential Velero restore-hook timeout budgets. */
export const VELERO_RESTORE_HOOK_BUDGET_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const HOOK_LIMIT = 10000;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const PATH_PATTERN = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]{1,256}$/;

export interface VeleroRestoreHookSource {
  readonly file: string;
  readonly line: number;
}

export interface VeleroRestoreHook {
  readonly name: string;
  /** Explicit normalized upper bound in milliseconds. Omit when unavailable. */
  readonly timeoutMs?: number;
  readonly source: VeleroRestoreHookSource;
}

export interface VeleroRestoreHookGroup {
  readonly scheduling: 'sequential' | 'parallel';
  /** Array order is the caller-declared execution order for sequential groups. */
  readonly hooks: readonly VeleroRestoreHook[];
}

export interface VeleroRestoreWorkload {
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly scope: 'resolved' | 'unresolved';
  /** Explicit available restore time in milliseconds. */
  readonly deadlineMs: number;
  /** Groups are consumed in supplied order; hook order is preserved within each group. */
  readonly groups: readonly VeleroRestoreHookGroup[];
}

export interface VeleroRestoreHookBudgetInput {
  readonly workloads: readonly VeleroRestoreWorkload[];
}

export type VeleroRestoreHookBudgetUncertaintyReason =
  | 'duration-overflow'
  | 'missing-hook-timeout'
  | 'unresolved-workload-scope'
  | 'unsupported-parallel-scheduling';

export interface VeleroRestoreFirstExceedingHook {
  readonly name: string;
  readonly timeoutMs: number;
  readonly remainingBeforeHookMs: number;
  readonly source: VeleroRestoreHookSource;
}

export interface VeleroRestoreHookBudgetAssessment {
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly status: 'within-budget' | 'possible-overrun' | 'unknown';
  readonly deadlineMs: number;
  readonly declaredUpperBoundMs?: string;
  readonly remainingMs?: number;
  readonly excessMs?: number;
  readonly firstExceedingHook?: VeleroRestoreFirstExceedingHook;
  readonly uncertaintyReasons: readonly VeleroRestoreHookBudgetUncertaintyReason[];
  /** This is a declared upper-bound comparison, never an observed restore outcome. */
  readonly observedRestoreFailure: false;
  readonly evidenceLevel: 'static_tool';
}

export interface VeleroRestoreHookBudgetReport {
  readonly checkerVersion: typeof VELERO_RESTORE_HOOK_BUDGET_VERSION;
  readonly assessments: readonly VeleroRestoreHookBudgetAssessment[];
  readonly evidenceCeiling: 'static_tool';
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const isDenseArray = (value: unknown): value is readonly unknown[] => {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i += 1) if (!(i in value)) return false;
  return true;
};
const isId = (value: unknown): value is string =>
  typeof value === 'string' && ID_PATTERN.test(value);
const isDuration = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
function fail(): never {
  throw new Error('invalid normalized input');
}

function workloadKey(workload: Pick<VeleroRestoreWorkload, 'kind' | 'namespace' | 'name'>): string {
  return JSON.stringify([workload.kind, workload.namespace ?? null, workload.name]);
}

function validateHook(hook: unknown): asserts hook is VeleroRestoreHook {
  if (!isRecord(hook) || !isId(hook.name) || !isRecord(hook.source)) fail();
  if (hook.timeoutMs !== undefined && !isDuration(hook.timeoutMs)) fail();
  if (
    typeof hook.source.file !== 'string' ||
    !PATH_PATTERN.test(hook.source.file) ||
    !Number.isSafeInteger(hook.source.line) ||
    (hook.source.line as number) < 1
  )
    fail();
}

/** Compare caller-declared hook timeout bounds to each workload's explicit restore deadline. */
export function assessVeleroRestoreHookBudgets(
  input: VeleroRestoreHookBudgetInput,
): VeleroRestoreHookBudgetReport {
  if (!isRecord(input) || !isDenseArray(input.workloads) || input.workloads.length > ITEM_LIMIT)
    fail();

  const seen = new Set<string>();
  let hookCount = 0;
  const normalized: VeleroRestoreWorkload[] = [];
  for (const value of input.workloads) {
    if (
      !isRecord(value) ||
      !isId(value.kind) ||
      !isId(value.name) ||
      (value.namespace !== undefined && !isId(value.namespace)) ||
      (value.scope !== 'resolved' && value.scope !== 'unresolved') ||
      !isDuration(value.deadlineMs) ||
      !isDenseArray(value.groups) ||
      value.groups.length > ITEM_LIMIT
    )
      fail();
    const identity = {
      kind: value.kind,
      name: value.name,
      ...(value.namespace === undefined ? {} : { namespace: value.namespace }),
    };
    const key = workloadKey(identity);
    if (seen.has(key)) fail();
    seen.add(key);
    for (const group of value.groups) {
      if (
        !isRecord(group) ||
        (group.scheduling !== 'sequential' && group.scheduling !== 'parallel') ||
        !isDenseArray(group.hooks) ||
        group.hooks.length > HOOK_LIMIT
      )
        fail();
      hookCount += group.hooks.length;
      if (hookCount > HOOK_LIMIT) fail();
      for (const hook of group.hooks as readonly unknown[]) validateHook(hook);
    }
    normalized.push(value as unknown as VeleroRestoreWorkload);
  }

  normalized.sort((a, b) => compareText(workloadKey(a), workloadKey(b)));
  const assessments = normalized.map((workload): VeleroRestoreHookBudgetAssessment => {
    const reasons = new Set<VeleroRestoreHookBudgetUncertaintyReason>();
    if (workload.scope === 'unresolved') reasons.add('unresolved-workload-scope');
    let elapsed = 0n;
    let firstExceedingHook: VeleroRestoreFirstExceedingHook | undefined;

    for (const group of workload.groups) {
      if (group.scheduling === 'parallel') {
        reasons.add('unsupported-parallel-scheduling');
        break;
      }
      for (const hook of group.hooks) {
        if (hook.timeoutMs === undefined) {
          reasons.add('missing-hook-timeout');
          break;
        }
        const next = elapsed + BigInt(hook.timeoutMs);
        if (next > BigInt(Number.MAX_SAFE_INTEGER)) {
          reasons.add('duration-overflow');
          break;
        }
        if (next > BigInt(workload.deadlineMs)) {
          firstExceedingHook = {
            name: hook.name,
            timeoutMs: hook.timeoutMs,
            remainingBeforeHookMs: workload.deadlineMs - Number(elapsed),
            source: { file: hook.source.file, line: hook.source.line },
          };
          elapsed = next;
          break;
        }
        elapsed = next;
      }
      if (reasons.size || firstExceedingHook) break;
    }

    const uncertaintyReasons = [...reasons].sort(compareText);
    const status = uncertaintyReasons.length
      ? 'unknown'
      : firstExceedingHook
        ? 'possible-overrun'
        : 'within-budget';
    return {
      kind: workload.kind,
      name: workload.name,
      ...(workload.namespace === undefined ? {} : { namespace: workload.namespace }),
      status,
      deadlineMs: workload.deadlineMs,
      ...(status === 'unknown' ? {} : { declaredUpperBoundMs: elapsed.toString() }),
      ...(status === 'within-budget' ? { remainingMs: workload.deadlineMs - Number(elapsed) } : {}),
      ...(firstExceedingHook && status === 'possible-overrun'
        ? {
            firstExceedingHook,
            excessMs: Number(elapsed) - workload.deadlineMs,
          }
        : {}),
      uncertaintyReasons,
      observedRestoreFailure: false,
      evidenceLevel: 'static_tool',
    };
  });

  return {
    checkerVersion: VELERO_RESTORE_HOOK_BUDGET_VERSION,
    assessments,
    evidenceCeiling: 'static_tool',
  };
}
