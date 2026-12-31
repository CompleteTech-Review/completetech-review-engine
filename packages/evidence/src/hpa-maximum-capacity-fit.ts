/** Offline comparison of HPA maximum replica resource demand with namespace budgets. */
export const HPA_MAXIMUM_CAPACITY_FIT_VERSION = '1.0.0';

const MAX_ENTRIES = 100;
const MAX_FILE_LENGTH = 1024;
const MAX_NAME_LENGTH = 253;
const MAX_TOTAL = BigInt(Number.MAX_SAFE_INTEGER);

export interface HpaMaximumCapacityWorkload {
  readonly namespace: string;
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly requests: { readonly cpu?: string; readonly memory?: string };
  readonly file: string;
  readonly line?: number;
}

export interface HpaMaximumCapacityController {
  readonly namespace: string;
  readonly name: string;
  readonly target: { readonly apiVersion: string; readonly kind: string; readonly name: string };
  readonly minReplicas?: number;
  readonly maxReplicas?: number;
  readonly file: string;
  readonly line?: number;
}

export interface HpaMaximumCapacitySnapshot {
  readonly complete: boolean;
  readonly workloads: readonly HpaMaximumCapacityWorkload[];
  readonly hpas: readonly HpaMaximumCapacityController[];
}

export interface HpaMaximumCapacityBudget {
  readonly namespace: string;
  readonly cpu: string;
  readonly memory: string;
}

export interface CompareHpaMaximumCapacityFitInput {
  readonly budgets: readonly HpaMaximumCapacityBudget[];
  readonly base: HpaMaximumCapacitySnapshot;
  readonly head: HpaMaximumCapacitySnapshot;
}

export interface HpaMaximumCapacityContribution {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly minReplicas: number;
  readonly maxReplicas: number;
  readonly perPod: number;
  readonly minTotal: number;
  readonly total: number;
  readonly file: string;
  readonly line?: number;
  readonly hpaFile: string;
  readonly hpaLine?: number;
}

export interface HpaMaximumCapacityFinding {
  readonly namespace: string;
  readonly resource: 'cpu' | 'memory';
  readonly before: number;
  readonly after: number;
  readonly beforeMin: number;
  readonly afterMin: number;
  readonly budget: number;
  readonly workloads: readonly HpaMaximumCapacityContribution[];
  readonly evidenceLevel: 'model_inferred';
}

export interface HpaMaximumCapacityMinExcess {
  readonly namespace: string;
  readonly resource: 'cpu' | 'memory';
  readonly before: number;
  readonly after: number;
  readonly afterMax: number;
  readonly budget: number;
  readonly evidenceLevel: 'model_inferred';
}

export type HpaMaximumCapacityFitStatus = 'within-budget' | 'newly-exceeded' | 'inconclusive';

interface Target {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
}

interface ParsedWorkload extends HpaMaximumCapacityWorkload {
  readonly cpu: number;
  readonly memory: number;
}

interface EvaluatedNamespace {
  readonly workloads: Map<string, ParsedWorkload>;
  readonly owners: Map<string, HpaMaximumCapacityController>;
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const nonempty = (value: unknown, max = MAX_NAME_LENGTH): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const targetKey = (namespace: string, target: Target): string =>
  JSON.stringify([namespace, target.apiVersion, target.kind, target.name]);

function quantity(value: unknown, resource: 'cpu' | 'memory'): number | null {
  if (typeof value !== 'string' || value.length > 64) return null;
  const match = /^([0-9]+(?:\.[0-9]+)?)(n|u|m|k|K|M|G|T|P|E|Ki|Mi|Gi|Ti|Pi|Ei)?$/.exec(value);
  if (!match) return null;
  const numeric = match[1]!;
  const suffix = match[2] ?? '';
  const [whole, fraction = ''] = numeric.split('.');
  const digits = BigInt(`${whole}${fraction}`);
  const denominator = 10n ** BigInt(fraction.length);
  let numerator: bigint;
  if (resource === 'cpu') {
    const factors: Record<string, bigint> = {
      '': 1000n,
      n: 0n,
      u: 0n,
      m: 1n,
      k: 1_000_000n,
      K: 1_000_000n,
      M: 1_000_000_000n,
      G: 1_000_000_000_000n,
      T: 1_000_000_000_000_000n,
      P: 1_000_000_000_000_000_000n,
      E: 1_000_000_000_000_000_000_000n,
      Ki: 0n,
      Mi: 0n,
      Gi: 0n,
      Ti: 0n,
      Pi: 0n,
      Ei: 0n,
    };
    const factor = factors[suffix];
    if (factor === undefined || factor === 0n) return null;
    numerator = digits * factor;
  } else {
    const factors: Record<string, bigint> = {
      '': 1n,
      n: 0n,
      u: 0n,
      m: 0n,
      k: 1000n,
      K: 1000n,
      M: 1_000_000n,
      G: 1_000_000_000n,
      T: 1_000_000_000_000n,
      P: 1_000_000_000_000_000n,
      E: 1_000_000_000_000_000_000n,
      Ki: 1024n,
      Mi: 1_048_576n,
      Gi: 1_073_741_824n,
      Ti: 1_099_511_627_776n,
      Pi: 1_125_899_906_842_624n,
      Ei: 1_152_921_504_606_846_976n,
    };
    const factor = factors[suffix];
    if (factor === undefined || factor === 0n) return null;
    numerator = digits * factor;
  }
  if (numerator % denominator !== 0n) return null;
  const result = numerator / denominator;
  return result < 0n || result > MAX_TOTAL ? null : Number(result);
}

function validate(input: unknown): asserts input is CompareHpaMaximumCapacityFitInput {
  const root = asRecord(input);
  if (!root || !Array.isArray(root.budgets) || root.budgets.length > MAX_ENTRIES) {
    throw new Error('invalid HPA maximum capacity fit input');
  }
  for (const budget of root.budgets) {
    const item = asRecord(budget);
    if (
      !item ||
      !nonempty(item.namespace) ||
      quantity(item.cpu, 'cpu') === null ||
      quantity(item.memory, 'memory') === null
    ) {
      throw new Error('invalid HPA maximum capacity fit input');
    }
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
      throw new Error('invalid HPA maximum capacity fit input');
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
        throw new Error('invalid HPA maximum capacity fit input');
      }
      if ('apiVersion' in item && (!nonempty(item.apiVersion) || !nonempty(item.kind))) {
        throw new Error('invalid HPA maximum capacity fit input');
      }
      if ('target' in item) {
        const target = asRecord(item.target);
        if (
          !target ||
          !nonempty(target.apiVersion) ||
          !nonempty(target.kind) ||
          !nonempty(target.name)
        ) {
          throw new Error('invalid HPA maximum capacity fit input');
        }
      } else {
        const requests = asRecord(item.requests);
        if (item.requests !== undefined && !requests)
          throw new Error('invalid HPA maximum capacity fit input');
      }
    }
  }
  const namespaces = new Set<string>();
  for (const budget of root.budgets as HpaMaximumCapacityBudget[]) {
    if (namespaces.has(budget.namespace)) throw new Error('invalid HPA maximum capacity fit input');
    namespaces.add(budget.namespace);
  }
}

function evaluate(
  snapshot: HpaMaximumCapacitySnapshot,
  namespace: string,
): EvaluatedNamespace | null {
  if (!snapshot.complete) return null;
  const workloads = new Map<string, ParsedWorkload>();
  for (const workload of snapshot.workloads) {
    if (workload.namespace !== namespace) continue;
    const key = targetKey(namespace, workload);
    if (workloads.has(key)) return null;
    const cpu = quantity(workload.requests?.cpu, 'cpu');
    const memory = quantity(workload.requests?.memory, 'memory');
    if (cpu === null || memory === null) return null;
    workloads.set(key, { ...workload, cpu, memory });
  }
  const owners = new Map<string, HpaMaximumCapacityController>();
  for (const hpa of snapshot.hpas) {
    if (hpa.namespace !== namespace) continue;
    const key = targetKey(namespace, hpa.target);
    if (
      owners.has(key) ||
      !workloads.has(key) ||
      !Number.isSafeInteger(hpa.minReplicas) ||
      hpa.minReplicas! < 0 ||
      !Number.isSafeInteger(hpa.maxReplicas) ||
      hpa.maxReplicas! < 1 ||
      hpa.minReplicas! > hpa.maxReplicas!
    ) {
      return null;
    }
    owners.set(key, hpa);
  }
  return {
    workloads: new Map([...owners.keys()].map((key) => [key, workloads.get(key)!])),
    owners,
  };
}

/** Compare summed HPA maximum replica requests against budgets, separate from minimum-floor excess. */
export function compareHpaMaximumCapacityFit(input: CompareHpaMaximumCapacityFitInput): {
  readonly validatorVersion: typeof HPA_MAXIMUM_CAPACITY_FIT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly status: HpaMaximumCapacityFitStatus;
  readonly findings: readonly HpaMaximumCapacityFinding[];
  readonly alreadyExceededAtMin: readonly HpaMaximumCapacityMinExcess[];
  readonly inconclusiveNamespaces: readonly string[];
} {
  validate(input);
  const findings: HpaMaximumCapacityFinding[] = [];
  const alreadyExceededAtMin: HpaMaximumCapacityMinExcess[] = [];
  const inconclusiveNamespaces: string[] = [];
  for (const budget of [...input.budgets].sort((a, b) => cmp(a.namespace, b.namespace))) {
    const base = evaluate(input.base, budget.namespace);
    const head = evaluate(input.head, budget.namespace);
    if (!base || !head) {
      inconclusiveNamespaces.push(budget.namespace);
      continue;
    }
    const beforeMin = { cpu: 0, memory: 0 };
    const beforeMax = { cpu: 0, memory: 0 };
    const afterMin = { cpu: 0, memory: 0 };
    const afterMax = { cpu: 0, memory: 0 };
    for (const [key, workload] of base.workloads) {
      const owner = base.owners.get(key)!;
      beforeMin.cpu += workload.cpu * owner.minReplicas!;
      beforeMin.memory += workload.memory * owner.minReplicas!;
      beforeMax.cpu += workload.cpu * owner.maxReplicas!;
      beforeMax.memory += workload.memory * owner.maxReplicas!;
    }
    for (const [key, workload] of head.workloads) {
      const owner = head.owners.get(key)!;
      afterMin.cpu += workload.cpu * owner.minReplicas!;
      afterMin.memory += workload.memory * owner.minReplicas!;
      afterMax.cpu += workload.cpu * owner.maxReplicas!;
      afterMax.memory += workload.memory * owner.maxReplicas!;
    }
    if (
      [
        beforeMin.cpu,
        beforeMin.memory,
        beforeMax.cpu,
        beforeMax.memory,
        afterMin.cpu,
        afterMin.memory,
        afterMax.cpu,
        afterMax.memory,
      ].some((value) => !Number.isSafeInteger(value))
    ) {
      inconclusiveNamespaces.push(budget.namespace);
      continue;
    }
    for (const resource of ['cpu', 'memory'] as const) {
      const limit = quantity(budget[resource], resource)!;
      if (afterMin[resource] > limit) {
        alreadyExceededAtMin.push({
          namespace: budget.namespace,
          resource,
          before: beforeMin[resource],
          after: afterMin[resource],
          afterMax: afterMax[resource],
          budget: limit,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      if (beforeMax[resource] <= limit && afterMax[resource] > limit) {
        const workloads: HpaMaximumCapacityContribution[] = [...head.workloads.entries()]
          .map(([key, value]) => {
            const hpa = head.owners.get(key)!;
            const perPod = value[resource];
            const minReplicas = hpa.minReplicas!;
            const maxReplicas = hpa.maxReplicas!;
            return {
              apiVersion: value.apiVersion,
              kind: value.kind,
              name: value.name,
              minReplicas,
              maxReplicas,
              perPod,
              minTotal: perPod * minReplicas,
              total: perPod * maxReplicas,
              file: value.file,
              ...(value.line === undefined ? {} : { line: value.line }),
              hpaFile: hpa.file,
              ...(hpa.line === undefined ? {} : { hpaLine: hpa.line }),
            };
          })
          .filter((contribution) => contribution.total > 0)
          .sort((a, b) => cmp(a.name, b.name) || cmp(a.file, b.file));
        findings.push({
          namespace: budget.namespace,
          resource,
          before: beforeMax[resource],
          after: afterMax[resource],
          beforeMin: beforeMin[resource],
          afterMin: afterMin[resource],
          budget: limit,
          workloads,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  return {
    validatorVersion: HPA_MAXIMUM_CAPACITY_FIT_VERSION,
    evidenceLevel: 'model_inferred',
    status:
      inconclusiveNamespaces.length > 0
        ? 'inconclusive'
        : findings.length > 0
          ? 'newly-exceeded'
          : 'within-budget',
    findings,
    alreadyExceededAtMin,
    inconclusiveNamespaces,
  };
}
