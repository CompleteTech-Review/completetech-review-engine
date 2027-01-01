/** Offline comparison of aggregate minimum HPA pod demand against namespace pod-count quotas. */
export const HPA_NAMESPACE_POD_COUNT_FIT_VERSION = '1.0.0';

const MAX_ENTRIES = 100;
const MAX_FILE_LENGTH = 1024;
const MAX_NAME_LENGTH = 253;
const MAX_TOTAL = BigInt(Number.MAX_SAFE_INTEGER);

export interface HpaNamespacePodCountWorkload {
  readonly namespace: string;
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  /** Must be explicitly 1 to count the workload as one pod per replica. */
  readonly podsPerReplica?: number;
  readonly file: string;
  readonly line?: number;
}

export interface HpaNamespacePodCountController {
  readonly namespace: string;
  readonly name: string;
  readonly target: { readonly apiVersion: string; readonly kind: string; readonly name: string };
  readonly minReplicas?: number;
  readonly file: string;
  readonly line?: number;
}

export interface HpaNamespacePodReservation {
  readonly namespace: string;
  readonly pods: number;
}

export interface HpaNamespacePodCountSnapshot {
  readonly complete: boolean;
  readonly workloads: readonly HpaNamespacePodCountWorkload[];
  readonly hpas: readonly HpaNamespacePodCountController[];
  /** Explicit non-target pod reservations per namespace for this snapshot. */
  readonly reservations?: readonly HpaNamespacePodReservation[];
}

export interface HpaNamespacePodCountQuota {
  readonly namespace: string;
  readonly maxPods: number;
  /** Optional fallback non-target pod reservation when a snapshot does not supply one. */
  readonly reservedPods?: number;
}

export interface CompareHpaNamespacePodCountFitInput {
  readonly quotas: readonly HpaNamespacePodCountQuota[];
  readonly base: HpaNamespacePodCountSnapshot;
  readonly head: HpaNamespacePodCountSnapshot;
}

export interface HpaNamespacePodCountContribution {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly minReplicas: number;
  readonly podsPerReplica: 1;
  readonly pods: number;
  readonly file: string;
  readonly line?: number;
  readonly hpaName: string;
  readonly hpaFile: string;
  readonly hpaLine?: number;
}

export interface HpaNamespacePodCountFinding {
  readonly namespace: string;
  readonly quota: number;
  readonly reservedBefore: number;
  readonly reservedAfter: number;
  readonly availableBefore: number;
  readonly availableAfter: number;
  readonly demandBefore: number;
  readonly demandAfter: number;
  readonly totalBefore: number;
  readonly totalAfter: number;
  readonly remainingSlots: number;
  readonly missingSlots: number;
  readonly workloads: readonly HpaNamespacePodCountContribution[];
  readonly evidenceLevel: 'model_inferred';
}

export type HpaNamespacePodCountInconclusiveReason =
  | 'incomplete-snapshot'
  | 'missing-reservation'
  | 'duplicate-workload'
  | 'unmodeled-workload'
  | 'missing-target'
  | 'duplicate-controller-target'
  | 'invalid-min-replicas'
  | 'overflow';

export interface HpaNamespacePodCountSummary {
  readonly namespace: string;
  readonly status: 'within-budget' | 'newly-exceeded' | 'already-exceeded' | 'inconclusive';
  readonly quota: number;
  readonly reservedBefore?: number;
  readonly reservedAfter?: number;
  readonly availableBefore?: number;
  readonly availableAfter?: number;
  readonly demandBefore?: number;
  readonly demandAfter?: number;
  readonly totalBefore?: number;
  readonly totalAfter?: number;
  readonly remainingSlots?: number;
  readonly missingSlots?: number;
  readonly reason?: HpaNamespacePodCountInconclusiveReason;
}

export type HpaNamespacePodCountFitStatus = 'within-budget' | 'newly-exceeded' | 'inconclusive';

interface Target {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
}

interface ResolvedSnapshot {
  readonly demand: bigint;
  readonly reserved: bigint;
  readonly total: bigint;
  readonly contributions: readonly HpaNamespacePodCountContribution[];
}

type EvaluationResult =
  | { readonly ok: true; readonly value: ResolvedSnapshot }
  | { readonly ok: false; readonly reason: HpaNamespacePodCountInconclusiveReason };

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const nonempty = (value: unknown, max = MAX_NAME_LENGTH): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const isNonNegativeSafeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const targetKey = (namespace: string, target: Target): string =>
  JSON.stringify([namespace, target.apiVersion, target.kind, target.name]);

function validate(input: unknown): asserts input is CompareHpaNamespacePodCountFitInput {
  const root = asRecord(input);
  if (!root || !Array.isArray(root.quotas) || root.quotas.length > MAX_ENTRIES) {
    throw new Error('invalid HPA namespace pod count fit input');
  }
  const quotaNamespaces = new Set<string>();
  for (const quota of root.quotas) {
    const item = asRecord(quota);
    if (
      !item ||
      !nonempty(item.namespace) ||
      !isNonNegativeSafeInteger(item.maxPods) ||
      (item.reservedPods !== undefined && !isNonNegativeSafeInteger(item.reservedPods)) ||
      quotaNamespaces.has(item.namespace)
    ) {
      throw new Error('invalid HPA namespace pod count fit input');
    }
    quotaNamespaces.add(item.namespace);
  }
  for (const snapshotValue of [root.base, root.head]) {
    const snapshot = asRecord(snapshotValue);
    if (
      !snapshot ||
      typeof snapshot.complete !== 'boolean' ||
      !Array.isArray(snapshot.workloads) ||
      snapshot.workloads.length > MAX_ENTRIES ||
      !Array.isArray(snapshot.hpas) ||
      snapshot.hpas.length > MAX_ENTRIES
    ) {
      throw new Error('invalid HPA namespace pod count fit input');
    }
    if (snapshot.reservations !== undefined) {
      if (!Array.isArray(snapshot.reservations) || snapshot.reservations.length > MAX_ENTRIES) {
        throw new Error('invalid HPA namespace pod count fit input');
      }
      const reservationNamespaces = new Set<string>();
      for (const reservation of snapshot.reservations) {
        const item = asRecord(reservation);
        if (
          !item ||
          !nonempty(item.namespace) ||
          !isNonNegativeSafeInteger(item.pods) ||
          reservationNamespaces.has(item.namespace)
        ) {
          throw new Error('invalid HPA namespace pod count fit input');
        }
        reservationNamespaces.add(item.namespace);
      }
    }
    for (const entry of [...snapshot.workloads, ...snapshot.hpas]) {
      const item = asRecord(entry);
      if (
        !item ||
        !nonempty(item.namespace) ||
        !nonempty(item.name) ||
        !nonempty(item.file, MAX_FILE_LENGTH) ||
        (item.line !== undefined && (!Number.isSafeInteger(item.line) || (item.line as number) < 1))
      ) {
        throw new Error('invalid HPA namespace pod count fit input');
      }
      if ('target' in item) {
        const target = asRecord(item.target);
        if (
          !target ||
          !nonempty(target.apiVersion) ||
          !nonempty(target.kind) ||
          !nonempty(target.name)
        ) {
          throw new Error('invalid HPA namespace pod count fit input');
        }
      } else if (!nonempty(item.apiVersion) || !nonempty(item.kind)) {
        throw new Error('invalid HPA namespace pod count fit input');
      }
    }
  }
}

function resolveReservation(
  snapshot: HpaNamespacePodCountSnapshot,
  quota: HpaNamespacePodCountQuota,
): number | null {
  const explicit = snapshot.reservations?.find((item) => item.namespace === quota.namespace);
  if (explicit !== undefined) return explicit.pods;
  if (quota.reservedPods !== undefined) return quota.reservedPods;
  return null;
}

function evaluate(
  snapshot: HpaNamespacePodCountSnapshot,
  quota: HpaNamespacePodCountQuota,
): EvaluationResult {
  if (!snapshot.complete) return { ok: false, reason: 'incomplete-snapshot' };
  const reservedPods = resolveReservation(snapshot, quota);
  if (reservedPods === null) return { ok: false, reason: 'missing-reservation' };

  const workloads = new Map<string, HpaNamespacePodCountWorkload>();
  for (const workload of snapshot.workloads) {
    if (workload.namespace !== quota.namespace) continue;
    const key = targetKey(quota.namespace, workload);
    if (workloads.has(key)) return { ok: false, reason: 'duplicate-workload' };
    if (workload.podsPerReplica !== 1) return { ok: false, reason: 'unmodeled-workload' };
    workloads.set(key, workload);
  }

  const owners = new Map<string, HpaNamespacePodCountController>();
  for (const hpa of snapshot.hpas) {
    if (hpa.namespace !== quota.namespace) continue;
    const key = targetKey(quota.namespace, hpa.target);
    if (owners.has(key)) return { ok: false, reason: 'duplicate-controller-target' };
    if (!workloads.has(key)) return { ok: false, reason: 'missing-target' };
    if (!isNonNegativeSafeInteger(hpa.minReplicas)) {
      return { ok: false, reason: 'invalid-min-replicas' };
    }
    owners.set(key, hpa);
  }

  let demand = 0n;
  const contributions: HpaNamespacePodCountContribution[] = [];
  for (const [key, hpa] of owners) {
    const workload = workloads.get(key)!;
    const minReplicas = hpa.minReplicas!;
    demand += BigInt(minReplicas);
    if (minReplicas > 0) {
      contributions.push({
        apiVersion: workload.apiVersion,
        kind: workload.kind,
        name: workload.name,
        minReplicas,
        podsPerReplica: 1,
        pods: minReplicas,
        file: workload.file,
        ...(workload.line === undefined ? {} : { line: workload.line }),
        hpaName: hpa.name,
        hpaFile: hpa.file,
        ...(hpa.line === undefined ? {} : { hpaLine: hpa.line }),
      });
    }
  }

  const reserved = BigInt(reservedPods);
  const total = demand + reserved;
  if (demand > MAX_TOTAL || total > MAX_TOTAL) {
    return { ok: false, reason: 'overflow' };
  }

  contributions.sort(
    (a, b) =>
      cmp(a.name, b.name) ||
      cmp(a.apiVersion, b.apiVersion) ||
      cmp(a.kind, b.kind) ||
      cmp(a.file, b.file) ||
      cmp(a.hpaName, b.hpaName),
  );

  return { ok: true, value: { demand, reserved, total, contributions } };
}

/** Compare aggregate minimum HPA pod demand against namespace pod-count quotas and reservations. */
export function compareHpaNamespacePodCountFit(input: CompareHpaNamespacePodCountFitInput): {
  readonly validatorVersion: typeof HPA_NAMESPACE_POD_COUNT_FIT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly status: HpaNamespacePodCountFitStatus;
  readonly findings: readonly HpaNamespacePodCountFinding[];
  readonly namespaces: readonly HpaNamespacePodCountSummary[];
  readonly inconclusiveNamespaces: readonly string[];
} {
  validate(input);
  const findings: HpaNamespacePodCountFinding[] = [];
  const namespaces: HpaNamespacePodCountSummary[] = [];
  const inconclusiveNamespaces: string[] = [];

  for (const quota of [...input.quotas].sort((a, b) => cmp(a.namespace, b.namespace))) {
    const base = evaluate(input.base, quota);
    const head = evaluate(input.head, quota);
    if (!base.ok || !head.ok) {
      inconclusiveNamespaces.push(quota.namespace);
      namespaces.push({
        namespace: quota.namespace,
        status: 'inconclusive',
        quota: quota.maxPods,
        reason: !base.ok ? base.reason : head.ok ? 'incomplete-snapshot' : head.reason,
      });
      continue;
    }

    const limit = BigInt(quota.maxPods);
    const availableBefore = limit - base.value.reserved;
    const availableAfter = limit - head.value.reserved;
    const remaining = availableAfter - head.value.demand;
    const remainingSlots = remaining >= 0n ? Number(remaining) : 0;
    const missingSlots = remaining < 0n ? Number(-remaining) : 0;
    const exceededBefore = base.value.total > limit;
    const exceededAfter = head.value.total > limit;

    const common = {
      namespace: quota.namespace,
      quota: quota.maxPods,
      reservedBefore: Number(base.value.reserved),
      reservedAfter: Number(head.value.reserved),
      availableBefore: Number(availableBefore),
      availableAfter: Number(availableAfter),
      demandBefore: Number(base.value.demand),
      demandAfter: Number(head.value.demand),
      totalBefore: Number(base.value.total),
      totalAfter: Number(head.value.total),
      remainingSlots,
      missingSlots,
    };

    if (!exceededBefore && exceededAfter) {
      findings.push({
        ...common,
        workloads: head.value.contributions,
        evidenceLevel: 'model_inferred',
      });
      namespaces.push({ ...common, status: 'newly-exceeded' });
    } else if (exceededAfter) {
      namespaces.push({ ...common, status: 'already-exceeded' });
    } else {
      namespaces.push({ ...common, status: 'within-budget' });
    }
  }

  return {
    validatorVersion: HPA_NAMESPACE_POD_COUNT_FIT_VERSION,
    evidenceLevel: 'model_inferred',
    status:
      inconclusiveNamespaces.length > 0
        ? 'inconclusive'
        : findings.length > 0
          ? 'newly-exceeded'
          : 'within-budget',
    findings,
    namespaces,
    inconclusiveNamespaces,
  };
}
