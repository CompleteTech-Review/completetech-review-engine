/** Offline comparison of deployment rollout surge demand with namespace budgets. */
export const HPA_ROLLOUT_SURGE_FIT_VERSION = '1.0.0';

const MAX_ENTRIES = 100;
const MAX_FILE_LENGTH = 1024;
const MAX_NAME_LENGTH = 253;
const MAX_TOTAL = BigInt(Number.MAX_SAFE_INTEGER);

export interface HpaRolloutSurgeWorkload {
  readonly namespace: string;
  readonly name: string;
  readonly replicas: number;
  readonly requests: { readonly cpu?: string; readonly memory?: string };
  readonly file: string;
  readonly line?: number;
}

export interface HpaRolloutSurgeInventory {
  readonly complete: boolean;
  readonly workloads: readonly HpaRolloutSurgeWorkload[];
}

export interface HpaRolloutSurgeDeployment {
  readonly namespace: string;
  readonly name: string;
  /** A nonnegative integer pod count or a Kubernetes percentage such as "25%". */
  readonly maxSurge: number | string;
}

export interface HpaRolloutSurgeBudget {
  readonly namespace: string;
  readonly cpu: string;
  readonly memory: string;
}

export interface CompareHpaRolloutSurgeFitInput {
  readonly budgets: readonly HpaRolloutSurgeBudget[];
  readonly inventory: HpaRolloutSurgeInventory;
  readonly rollingDeployments: readonly HpaRolloutSurgeDeployment[];
}

export interface HpaRolloutSurgeContribution {
  readonly name: string;
  readonly replicas: number;
  readonly maxSurge: number;
  readonly perPod: number;
  readonly total: number;
  readonly file: string;
  readonly line?: number;
}

export interface HpaRolloutSurgeFinding {
  readonly namespace: string;
  readonly resource: 'cpu' | 'memory';
  readonly steady: number;
  readonly duringRollout: number;
  readonly budget: number;
  readonly workloads: readonly HpaRolloutSurgeContribution[];
  readonly evidenceLevel: 'model_inferred';
}

export type HpaRolloutSurgeFitStatus = 'within-budget' | 'newly-exceeded' | 'inconclusive';

interface ParsedWorkload extends HpaRolloutSurgeWorkload {
  readonly cpu: number;
  readonly memory: number;
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const nonempty = (value: unknown, max = MAX_NAME_LENGTH): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const key = (namespace: string, name: string): string => JSON.stringify([namespace, name]);

function quantity(value: unknown, resource: 'cpu' | 'memory'): number | null {
  if (typeof value !== 'string' || value.length > 64) return null;
  const match = /^([0-9]+(?:\.[0-9]+)?)(n|u|m|k|K|M|G|T|P|E|Ki|Mi|Gi|Ti|Pi|Ei)?$/.exec(value);
  if (!match) return null;
  const [whole, fraction = ''] = match[1]!.split('.');
  const digits = BigInt(`${whole}${fraction}`);
  const denominator = 10n ** BigInt(fraction.length);
  const suffix = match[2] ?? '';
  const cpuFactors: Record<string, bigint> = {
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
  const memoryFactors: Record<string, bigint> = {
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
  const factor = (resource === 'cpu' ? cpuFactors : memoryFactors)[suffix];
  if (factor === undefined || factor === 0n) return null;
  const numerator = digits * factor;
  if (numerator % denominator !== 0n) return null;
  const result = numerator / denominator;
  return result <= MAX_TOTAL ? Number(result) : null;
}

function surge(value: number | string, replicas: number): number | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (typeof value !== 'string' || value.length > 16) return null;
  const match = /^(0|[1-9][0-9]*)%$/.exec(value);
  if (!match) return null;
  const percent = Number(match[1]);
  if (!Number.isSafeInteger(percent) || percent > 100) return null;
  return Math.ceil((replicas * percent) / 100);
}

function validate(input: unknown): asserts input is CompareHpaRolloutSurgeFitInput {
  const root = asRecord(input);
  const inventory = root && asRecord(root.inventory);
  if (
    !root ||
    !Array.isArray(root.budgets) ||
    root.budgets.length > MAX_ENTRIES ||
    !inventory ||
    typeof inventory.complete !== 'boolean' ||
    !Array.isArray(inventory.workloads) ||
    inventory.workloads.length > MAX_ENTRIES ||
    !Array.isArray(root.rollingDeployments) ||
    root.rollingDeployments.length > MAX_ENTRIES
  ) {
    throw new Error('invalid HPA rollout surge fit input');
  }
  const namespaces = new Set<string>();
  for (const value of root.budgets) {
    const item = asRecord(value);
    if (
      !item ||
      !nonempty(item.namespace) ||
      namespaces.has(item.namespace) ||
      quantity(item.cpu, 'cpu') === null ||
      quantity(item.memory, 'memory') === null
    ) {
      throw new Error('invalid HPA rollout surge fit input');
    }
    namespaces.add(item.namespace);
  }
  const workloads = new Set<string>();
  for (const value of inventory.workloads) {
    const item = asRecord(value);
    const requests = item && asRecord(item.requests);
    if (
      !item ||
      !nonempty(item.namespace) ||
      !nonempty(item.name) ||
      !Number.isSafeInteger(item.replicas) ||
      (item.replicas as number) < 0 ||
      !nonempty(item.file, MAX_FILE_LENGTH) ||
      (item.line !== undefined &&
        (!Number.isSafeInteger(item.line) || (item.line as number) < 1)) ||
      !requests
    ) {
      throw new Error('invalid HPA rollout surge fit input');
    }
    const id = key(item.namespace, item.name);
    if (workloads.has(id)) throw new Error('invalid HPA rollout surge fit input');
    workloads.add(id);
  }
  const rolling = new Set<string>();
  for (const value of root.rollingDeployments) {
    const item = asRecord(value);
    if (
      !item ||
      !nonempty(item.namespace) ||
      !nonempty(item.name) ||
      (typeof item.maxSurge !== 'number' && typeof item.maxSurge !== 'string')
    ) {
      throw new Error('invalid HPA rollout surge fit input');
    }
    if (typeof item.maxSurge === 'number') {
      if (!Number.isSafeInteger(item.maxSurge) || item.maxSurge < 0) {
        throw new Error('invalid HPA rollout surge fit input');
      }
    } else if (
      !/^(0|[1-9][0-9]*)%$/.test(item.maxSurge) ||
      Number(item.maxSurge.slice(0, -1)) > 100
    ) {
      throw new Error('invalid HPA rollout surge fit input');
    }
    const id = key(item.namespace, item.name);
    if (!workloads.has(id) || rolling.has(id))
      throw new Error('invalid HPA rollout surge fit input');
    rolling.add(id);
  }
}

/** Reports only newly exceeded budgets caused by the explicitly supplied concurrent rollouts. */
export function compareHpaRolloutSurgeFit(input: CompareHpaRolloutSurgeFitInput): {
  readonly validatorVersion: typeof HPA_ROLLOUT_SURGE_FIT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly status: HpaRolloutSurgeFitStatus;
  readonly findings: readonly HpaRolloutSurgeFinding[];
  readonly inconclusiveNamespaces: readonly string[];
} {
  validate(input);
  const findings: HpaRolloutSurgeFinding[] = [];
  const inconclusiveNamespaces: string[] = [];
  for (const budget of [...input.budgets].sort((a, b) => cmp(a.namespace, b.namespace))) {
    if (!input.inventory.complete) {
      inconclusiveNamespaces.push(budget.namespace);
      continue;
    }
    const workloads = input.inventory.workloads.filter(
      (item) => item.namespace === budget.namespace,
    );
    const steady = { cpu: 0, memory: 0 };
    const during = { cpu: 0, memory: 0 };
    const contributors: Array<{ workload: ParsedWorkload; maxSurge: number }> = [];
    let invalid = false;
    for (const item of workloads) {
      const cpu = quantity(item.requests?.cpu, 'cpu');
      const memory = quantity(item.requests?.memory, 'memory');
      if (cpu === null || memory === null) {
        invalid = true;
        break;
      }
      const rollout = input.rollingDeployments.find(
        (candidate) => candidate.namespace === item.namespace && candidate.name === item.name,
      );
      const maxSurge = rollout ? surge(rollout.maxSurge, item.replicas) : 0;
      if (maxSurge === null) {
        invalid = true;
        break;
      }
      steady.cpu += cpu * item.replicas;
      steady.memory += memory * item.replicas;
      during.cpu += cpu * (item.replicas + maxSurge);
      during.memory += memory * (item.replicas + maxSurge);
      if (rollout) contributors.push({ workload: { ...item, cpu, memory }, maxSurge });
    }
    if (
      invalid ||
      [steady.cpu, steady.memory, during.cpu, during.memory].some((n) => !Number.isSafeInteger(n))
    ) {
      inconclusiveNamespaces.push(budget.namespace);
      continue;
    }
    for (const resource of ['cpu', 'memory'] as const) {
      const limit = quantity(budget[resource], resource)!;
      if (steady[resource] <= limit && during[resource] > limit) {
        findings.push({
          namespace: budget.namespace,
          resource,
          steady: steady[resource],
          duringRollout: during[resource],
          budget: limit,
          workloads: contributors
            .map(({ workload, maxSurge }) => ({
              name: workload.name,
              replicas: workload.replicas,
              maxSurge,
              perPod: workload[resource],
              total: workload[resource] * (workload.replicas + maxSurge),
              file: workload.file,
              ...(workload.line === undefined ? {} : { line: workload.line }),
            }))
            .sort((a, b) => cmp(a.name, b.name) || cmp(a.file, b.file)),
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  return {
    validatorVersion: HPA_ROLLOUT_SURGE_FIT_VERSION,
    evidenceLevel: 'model_inferred',
    status: inconclusiveNamespaces.length
      ? 'inconclusive'
      : findings.length
        ? 'newly-exceeded'
        : 'within-budget',
    findings,
    inconclusiveNamespaces,
  };
}
