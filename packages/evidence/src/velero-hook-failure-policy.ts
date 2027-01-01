/** Offline comparison of normalized Velero backup hook failure policies. */
export const VELERO_HOOK_FAILURE_POLICY_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;

export interface VeleroHookBinding {
  readonly namespace: string;
  readonly resourceKind: string;
  readonly resourceName: string;
  readonly containerName: string;
}

export interface VeleroFailurePolicyHook extends VeleroHookBinding {
  readonly hookId: string;
  readonly phase: 'pre' | 'post';
  readonly failurePolicy: 'fail' | 'continue' | 'unknown';
  readonly selectorCoverage: 'complete' | 'partial' | 'unknown';
}

export interface VeleroHookInventory {
  readonly revision: string;
  readonly complete: boolean;
  readonly hooks: readonly VeleroFailurePolicyHook[];
}

export interface VeleroHookFailurePolicyInput {
  readonly base: VeleroHookInventory;
  readonly head: VeleroHookInventory;
}

export interface VeleroHookFailurePolicyWitness extends VeleroHookBinding {
  readonly hookId: string;
  readonly phase: 'pre';
  readonly before: 'fail';
  readonly after: 'continue';
}

export interface VeleroHookFailurePolicyAssessment {
  readonly status: 'changed' | 'vanished' | 'unknown';
  readonly witness?: VeleroHookFailurePolicyWitness;
  readonly reason?:
    | 'incomplete-inventory'
    | 'incomplete-selector-coverage'
    | 'unknown-default'
    | 'ambiguous-identity'
    | 'binding-changed';
  readonly hookId: string;
  readonly phase: 'pre' | 'post';
  readonly namespace: string;
  readonly resourceKind: string;
  readonly resourceName: string;
  readonly containerName: string;
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroHookFailurePolicyReport {
  readonly checkerVersion: typeof VELERO_HOOK_FAILURE_POLICY_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly assessments: readonly VeleroHookFailurePolicyAssessment[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Inventories, identities, policies, and selector coverage are caller-supplied normalized observations and are not authenticated.',
  'A changed policy is configuration evidence only; it does not establish hook failure, backup inconsistency, or restore success.',
  'No cluster is contacted and no backup or restore is executed.',
]);
function fail(): never {
  throw new Error('invalid normalized input');
}
const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const isDenseArray = (v: unknown): v is readonly unknown[] => {
  if (!Array.isArray(v)) return false;
  for (let i = 0; i < v.length; i++) if (!(i in v)) return false;
  return true;
};
const isId = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(v);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const identity = (h: VeleroFailurePolicyHook): string =>
  JSON.stringify([h.hookId, h.phase, h.namespace, h.resourceKind, h.resourceName, h.containerName]);

/** Compare retained pre-backup hooks and attribute confirmed fail-to-continue changes per container. */
export function reviewVeleroHookFailurePolicy(
  input: VeleroHookFailurePolicyInput,
): VeleroHookFailurePolicyReport {
  if (!isRecord(input) || !isRecord(input.base) || !isRecord(input.head)) fail();
  const read = (value: unknown): VeleroHookInventory => {
    if (!isRecord(value)) fail();
    const raw = value;
    const rawHooks = raw.hooks;
    if (
      !isId(raw.revision) ||
      typeof raw.complete !== 'boolean' ||
      !isDenseArray(rawHooks) ||
      rawHooks.length > ITEM_LIMIT
    )
      fail();
    const hooks = rawHooks.map((entry: unknown): VeleroFailurePolicyHook => {
      if (
        !isRecord(entry) ||
        !isId(entry.hookId) ||
        (entry.phase !== 'pre' && entry.phase !== 'post') ||
        !isId(entry.namespace) ||
        !isId(entry.resourceKind) ||
        !isId(entry.resourceName) ||
        !isId(entry.containerName) ||
        !(['fail', 'continue', 'unknown'] as const).includes(
          entry.failurePolicy as 'fail' | 'continue' | 'unknown',
        ) ||
        !(['complete', 'partial', 'unknown'] as const).includes(
          entry.selectorCoverage as 'complete' | 'partial' | 'unknown',
        )
      )
        fail();
      return {
        hookId: entry.hookId,
        phase: entry.phase,
        namespace: entry.namespace,
        resourceKind: entry.resourceKind,
        resourceName: entry.resourceName,
        containerName: entry.containerName,
        failurePolicy: entry.failurePolicy as VeleroFailurePolicyHook['failurePolicy'],
        selectorCoverage: entry.selectorCoverage as VeleroFailurePolicyHook['selectorCoverage'],
      };
    });
    return { revision: raw.revision, complete: raw.complete, hooks };
  };
  const base = read(input.base);
  const head = read(input.head);
  const groups = (hooks: readonly VeleroFailurePolicyHook[]) => {
    const map = new Map<string, VeleroFailurePolicyHook[]>();
    for (const h of hooks) map.set(identity(h), [...(map.get(identity(h)) ?? []), h]);
    return map;
  };
  const before = groups(base.hooks);
  const after = groups(head.hooks);
  const keys = [...before.keys()].filter((key) => before.get(key)![0]!.phase === 'pre').sort(cmp);
  const assessments: VeleroHookFailurePolicyAssessment[] = [];
  for (const key of keys) {
    const prior = before.get(key)!;
    const next = after.get(key) ?? [];
    const h = prior[0]!;
    const common = {
      hookId: h.hookId,
      phase: h.phase,
      namespace: h.namespace,
      resourceKind: h.resourceKind,
      resourceName: h.resourceName,
      containerName: h.containerName,
      evidenceLevel: 'model_inferred' as const,
    };
    let reason: VeleroHookFailurePolicyAssessment['reason'];
    if (prior.length > 1 || next.length > 1) reason = 'ambiguous-identity';
    else if (!base.complete || !head.complete) reason = 'incomplete-inventory';
    else if (
      next.length === 0 &&
      head.hooks.some((candidate) => candidate.hookId === h.hookId && candidate.phase === h.phase)
    )
      reason = 'binding-changed';
    else if (next.length === 0) {
      assessments.push({ ...common, status: 'vanished' });
      continue;
    } else if (h.selectorCoverage !== 'complete' || next[0]!.selectorCoverage !== 'complete')
      reason = 'incomplete-selector-coverage';
    else if (h.failurePolicy === 'unknown' || next[0]!.failurePolicy === 'unknown')
      reason = 'unknown-default';
    if (reason) {
      assessments.push({ ...common, status: 'unknown', reason });
      continue;
    }
    const current = next[0]!;
    if (h.failurePolicy === 'fail' && current.failurePolicy === 'continue') {
      assessments.push({
        ...common,
        status: 'changed',
        witness: {
          hookId: h.hookId,
          phase: 'pre',
          namespace: h.namespace,
          resourceKind: h.resourceKind,
          resourceName: h.resourceName,
          containerName: h.containerName,
          before: 'fail',
          after: 'continue',
        },
      });
    }
  }
  // Hook identities that were duplicated in the base remain explicit unknowns, never silently matched.
  assessments.sort(
    (a, b) =>
      cmp(
        JSON.stringify([
          a.hookId,
          a.phase,
          a.namespace,
          a.resourceKind,
          a.resourceName,
          a.containerName,
        ]),
        JSON.stringify([
          b.hookId,
          b.phase,
          b.namespace,
          b.resourceKind,
          b.resourceName,
          b.containerName,
        ]),
      ) || cmp(a.status, b.status),
  );
  return {
    checkerVersion: VELERO_HOOK_FAILURE_POLICY_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    assessments,
    limitations: [...LIMITATIONS],
  };
}
