/** Offline scale-up comparison for one retained autoscaling/v2 HPA. */
export const HPA_SCALE_STEP_REACHABILITY_VERSION = '1.0.0';

const MAX_INT32 = 2_147_483_647;
const MAX_PERIODS = 1_000;
const MAX_POLICIES = 100;
const evidence = {
  validatorVersion: HPA_SCALE_STEP_REACHABILITY_VERSION,
  evidenceLevel: 'model_inferred',
} as const;

interface Policy {
  readonly type: 'Pods' | 'Percent';
  readonly value: number;
  readonly periodSeconds: number;
}

export interface HpaScaleStepSnapshot {
  readonly complete: boolean;
  readonly namespace: string;
  readonly name: string;
  readonly target: { readonly apiVersion: string; readonly kind: string; readonly name: string };
  readonly file: string;
  readonly line?: number;
  readonly maxReplicas: number;
  readonly stabilizationWindowSeconds: number;
  readonly selectPolicy: 'Max' | 'Min' | 'Disabled';
  readonly policies: readonly Policy[];
}

export interface CompareHpaScaleStepReachabilityInput {
  readonly base: HpaScaleStepSnapshot;
  readonly head: HpaScaleStepSnapshot;
  readonly objective: {
    readonly initialReplicas: number | null;
    readonly targetReplicas: number;
    readonly periods: number;
  };
}

type Limit =
  | { readonly type: 'Disabled' }
  | { readonly type: 'Pods' | 'Percent' | 'maxReplicas'; readonly value: number };

interface LimitingStep {
  readonly step: number;
  readonly baseReplicas: number;
  readonly headBefore: number;
  readonly headReplicas: number;
  readonly limit: Limit;
}

function integer(value: unknown, min: number, max = MAX_INT32): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function nonblank(value: unknown, max = 253): boolean {
  return typeof value === 'string' && value.length <= max && value.trim().length > 0;
}

function validSnapshot(snapshot: HpaScaleStepSnapshot, initial: number): boolean {
  if (
    snapshot?.complete !== true ||
    !nonblank(snapshot.namespace) ||
    !nonblank(snapshot.name) ||
    !nonblank(snapshot.target?.apiVersion) ||
    !nonblank(snapshot.target?.kind) ||
    !nonblank(snapshot.target?.name) ||
    !nonblank(snapshot.file, 1024) ||
    (snapshot.line !== undefined && !integer(snapshot.line, 1, Number.MAX_SAFE_INTEGER)) ||
    !integer(snapshot.maxReplicas, 1) ||
    snapshot.maxReplicas < initial ||
    snapshot.stabilizationWindowSeconds !== 0 ||
    !['Min', 'Max', 'Disabled'].includes(snapshot.selectPolicy) ||
    !Array.isArray(snapshot.policies) ||
    snapshot.policies.length === 0 ||
    snapshot.policies.length > MAX_POLICIES
  )
    return false;

  for (const policy of snapshot.policies) {
    if (
      (policy?.type !== 'Pods' && policy?.type !== 'Percent') ||
      !integer(policy.value, 1) ||
      !integer(policy.periodSeconds, 1, 1800)
    )
      return false;
  }
  return true;
}

function advance(
  snapshot: HpaScaleStepSnapshot,
  current: number,
): { replicas: number; limit: Limit } {
  if (snapshot.selectPolicy === 'Disabled')
    return { replicas: current, limit: { type: 'Disabled' } };

  // The product of two int32 values can exceed the safe integer range.
  const increment = (policy: Policy) =>
    policy.type === 'Pods'
      ? BigInt(policy.value)
      : (BigInt(current) * BigInt(policy.value) + 99n) / 100n;

  let selected = snapshot.policies[0]!;
  let growth = increment(selected);
  for (const policy of snapshot.policies) {
    const candidate = increment(policy);
    const better = snapshot.selectPolicy === 'Min' ? candidate < growth : candidate > growth;
    // Resolve rounded ties independently of declaration order.
    const preferTie =
      policy.type === selected.type ? policy.value < selected.value : policy.type === 'Pods';
    if (better || (candidate === growth && preferTie)) {
      selected = policy;
      growth = candidate;
    }
  }

  const next = BigInt(current) + growth;
  if (next > BigInt(snapshot.maxReplicas)) {
    return {
      replicas: snapshot.maxReplicas,
      limit: { type: 'maxReplicas', value: snapshot.maxReplicas },
    };
  }
  return { replicas: Number(next), limit: { type: selected.type, value: selected.value } };
}

function projection(snapshot: HpaScaleStepSnapshot, initial: number, target: number) {
  return {
    file: snapshot.file,
    ...(snapshot.line === undefined ? {} : { line: snapshot.line }),
    maxReplicas: snapshot.maxReplicas,
    selectPolicy: snapshot.selectPolicy,
    deadlineReplicas: initial,
    firstReachedStep: initial >= target ? 0 : null,
  };
}

/** Assume sustained demand and a fresh policy allowance each period. No controller timing is inferred. */
export function compareHpaScaleStepReachability(input: CompareHpaScaleStepReachabilityInput) {
  const objective = input?.objective;
  if (
    !integer(objective?.initialReplicas, 0) ||
    !integer(objective.targetReplicas, 1) ||
    !integer(objective.periods, 0, MAX_PERIODS)
  )
    return { ...evidence, status: 'inconclusive', reason: 'invalid-objective' } as const;

  const { initialReplicas, targetReplicas, periods } = objective;
  const { base, head } = input;
  if (!validSnapshot(base, initialReplicas) || !validSnapshot(head, initialReplicas)) {
    return { ...evidence, status: 'inconclusive', reason: 'unsupported-snapshot' } as const;
  }
  if (
    base.namespace !== head.namespace ||
    base.name !== head.name ||
    base.target.apiVersion !== head.target.apiVersion ||
    base.target.kind !== head.target.kind ||
    base.target.name !== head.target.name
  )
    return { ...evidence, status: 'inconclusive', reason: 'identity-mismatch' } as const;

  const periodSeconds = base.policies[0]!.periodSeconds;
  if ([base, head].some((side) => side.policies.some((p) => p.periodSeconds !== periodSeconds))) {
    return { ...evidence, status: 'inconclusive', reason: 'incomparable-periods' } as const;
  }

  const before = projection(base, initialReplicas, targetReplicas);
  const after = projection(head, initialReplicas, targetReplicas);
  let firstLimitingStep: LimitingStep | undefined;
  for (let step = 1; step <= periods; step++) {
    const headBefore = after.deadlineReplicas;
    const next = advance(head, headBefore);
    before.deadlineReplicas = advance(base, before.deadlineReplicas).replicas;
    after.deadlineReplicas = next.replicas;
    if (before.deadlineReplicas >= targetReplicas) before.firstReachedStep ??= step;
    if (after.deadlineReplicas >= targetReplicas) after.firstReachedStep ??= step;
    if (!firstLimitingStep && next.replicas < before.deadlineReplicas) {
      firstLimitingStep = {
        step,
        baseReplicas: before.deadlineReplicas,
        headBefore,
        headReplicas: next.replicas,
        limit: next.limit,
      };
    }
  }

  const comparison = {
    ...evidence,
    namespace: head.namespace,
    name: head.name,
    objective: { initialReplicas, targetReplicas, periods },
    periodSeconds,
    base: before,
    head: after,
  };
  if (after.firstReachedStep !== null) return { ...comparison, status: 'reachable' } as const;
  if (before.firstReachedStep === null)
    return { ...comparison, status: 'already-unreachable' } as const;
  // A reachable base and a missed head necessarily differ by the deadline.
  return {
    ...comparison,
    status: 'newly-unreachable',
    firstLimitingStep: firstLimitingStep!,
  } as const;
}
