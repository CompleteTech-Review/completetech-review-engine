/** Offline comparison of declared sequential Velero hook timeouts and workload allowances. */
export const VELERO_BACKUP_HOOK_BUDGET_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const MAX_SECONDS = Number.MAX_SAFE_INTEGER;

export interface VeleroHookWorkload {
  readonly clusterId: string;
  readonly revision: string;
  readonly namespace: string;
  readonly workloadId: string;
}

export interface VeleroHookBudgetTarget extends VeleroHookWorkload {
  readonly allowanceSeconds: number;
}

export interface VeleroBackupHookObservation extends VeleroHookWorkload {
  readonly hookId: string;
  readonly phase: 'pre' | 'post';
  readonly sequential: boolean;
  readonly selection: 'explicit-match' | 'unknown';
  readonly timeoutSeconds: number | null;
}

export interface VeleroBackupHookBudgetInput {
  readonly targets: readonly VeleroHookBudgetTarget[];
  readonly hooks: readonly VeleroBackupHookObservation[];
}

export interface VeleroHookBudgetAssessment extends VeleroHookWorkload {
  readonly allowanceSeconds: number;
  readonly preTimeoutSeconds: number;
  readonly postTimeoutSeconds: number;
  readonly totalTimeoutSeconds: number;
  readonly status: 'within-allowance' | 'possible-overrun' | 'unknown';
  readonly contributingHooks: readonly {
    readonly hookId: string;
    readonly phase: 'pre' | 'post';
    readonly timeoutSeconds: number;
  }[];
  readonly uncertaintyReasons: readonly ('unknown-selection' | 'missing-duration')[];
  readonly evidence: { readonly source: 'model_inferred'; readonly attribution: string };
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroBackupHookBudgetReport {
  readonly checkerVersion: typeof VELERO_BACKUP_HOOK_BUDGET_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly assessments: readonly VeleroHookBudgetAssessment[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Targets, workload identities, allowances, hook selection, sequence declarations, and timeout values are caller supplied and unauthenticated.',
  'Only hooks explicitly matched to a target and declared sequential contribute; parallel hooks and unknown matches are not summed.',
  'A possible overrun compares declared timeout budgets only; it does not establish that a hook ran or timed out.',
  'No cluster is contacted, no hook command or credential is accepted or retained, and no external evidence is produced.',
]);

const fail = (): never => {
  throw new Error('invalid normalized input');
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const isDenseArray = (value: unknown): value is readonly unknown[] => {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) if (!(i in value)) return false;
  return true;
};
const isIdentifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
const isSeconds = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_SECONDS;
const scopeKey = (v: VeleroHookWorkload): string =>
  JSON.stringify([v.clusterId, v.revision, v.namespace, v.workloadId]);
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Compare explicit sequential hook timeout totals with caller allowances per workload. */
export function reviewVeleroBackupHookBudget(
  input: VeleroBackupHookBudgetInput,
): VeleroBackupHookBudgetReport {
  if (!isRecord(input) || !isDenseArray(input.targets) || !isDenseArray(input.hooks)) return fail();
  if (input.targets.length > ITEM_LIMIT || input.hooks.length > ITEM_LIMIT) return fail();

  const targets = new Map<string, VeleroHookBudgetTarget>();
  for (const target of input.targets) {
    if (
      !isRecord(target) ||
      !isIdentifier(target.clusterId) ||
      !isIdentifier(target.revision) ||
      !isIdentifier(target.namespace) ||
      !isIdentifier(target.workloadId) ||
      !isSeconds(target.allowanceSeconds)
    )
      return fail();
    const key = scopeKey(target);
    if (targets.has(key)) return fail();
    targets.set(key, {
      clusterId: target.clusterId,
      revision: target.revision,
      namespace: target.namespace,
      workloadId: target.workloadId,
      allowanceSeconds: target.allowanceSeconds,
    });
  }

  const buckets = new Map<string, VeleroBackupHookObservation[]>();
  const seenHooks = new Set<string>();
  for (const hook of input.hooks) {
    if (
      !isRecord(hook) ||
      !isIdentifier(hook.clusterId) ||
      !isIdentifier(hook.revision) ||
      !isIdentifier(hook.namespace) ||
      !isIdentifier(hook.workloadId) ||
      !isIdentifier(hook.hookId) ||
      (hook.phase !== 'pre' && hook.phase !== 'post') ||
      typeof hook.sequential !== 'boolean' ||
      (hook.selection !== 'explicit-match' && hook.selection !== 'unknown') ||
      (hook.timeoutSeconds !== null && !isSeconds(hook.timeoutSeconds))
    )
      return fail();
    const key = scopeKey(hook);
    const hookKey = JSON.stringify([key, hook.phase, hook.hookId]);
    if (seenHooks.has(hookKey)) return fail();
    seenHooks.add(hookKey);
    if (!targets.has(key)) continue;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(hook);
    else buckets.set(key, [hook]);
  }

  const assessments = [...targets.entries()]
    .map(([key, target]): VeleroHookBudgetAssessment => {
      let preTimeoutSeconds = 0;
      let postTimeoutSeconds = 0;
      let unknownSelection = false;
      let missingDuration = false;
      const contributingHooks: { hookId: string; phase: 'pre' | 'post'; timeoutSeconds: number }[] =
        [];
      for (const hook of buckets.get(key) ?? []) {
        if (!hook.sequential) continue;
        if (hook.selection === 'unknown') {
          unknownSelection = true;
          continue;
        }
        if (hook.timeoutSeconds === null) {
          missingDuration = true;
          continue;
        }
        const next =
          hook.phase === 'pre'
            ? preTimeoutSeconds + hook.timeoutSeconds
            : postTimeoutSeconds + hook.timeoutSeconds;
        if (!Number.isSafeInteger(next)) fail();
        if (hook.phase === 'pre') preTimeoutSeconds = next;
        else postTimeoutSeconds = next;
        contributingHooks.push({
          hookId: hook.hookId,
          phase: hook.phase,
          timeoutSeconds: hook.timeoutSeconds,
        });
      }
      const totalTimeoutSeconds = preTimeoutSeconds + postTimeoutSeconds;
      if (!Number.isSafeInteger(totalTimeoutSeconds)) fail();
      const uncertaintyReasons: ('unknown-selection' | 'missing-duration')[] = [];
      if (unknownSelection) uncertaintyReasons.push('unknown-selection');
      if (missingDuration) uncertaintyReasons.push('missing-duration');
      const status = uncertaintyReasons.length
        ? 'unknown'
        : totalTimeoutSeconds > target.allowanceSeconds
          ? 'possible-overrun'
          : 'within-allowance';
      contributingHooks.sort(
        (a, b) => compareText(a.phase, b.phase) || compareText(a.hookId, b.hookId),
      );
      return {
        clusterId: target.clusterId,
        revision: target.revision,
        namespace: target.namespace,
        workloadId: target.workloadId,
        allowanceSeconds: target.allowanceSeconds,
        preTimeoutSeconds,
        postTimeoutSeconds,
        totalTimeoutSeconds,
        status,
        contributingHooks,
        uncertaintyReasons,
        evidence: {
          source: 'model_inferred',
          attribution: 'Caller-supplied normalized declarations for this exact workload target.',
        },
        evidenceLevel: 'model_inferred',
      };
    })
    .sort((a, b) => compareText(scopeKey(a), scopeKey(b)));

  return {
    checkerVersion: VELERO_BACKUP_HOOK_BUDGET_VERSION,
    evidenceLevel: 'model_inferred',
    assessments,
    limitations: [...LIMITATIONS],
  };
}
