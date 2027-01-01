import { describe, expect, it } from 'vitest';
import {
  compareHpaRolloutSurgeFit,
  HPA_ROLLOUT_SURGE_FIT_VERSION,
  type HpaRolloutSurgeInventory,
} from '../src/hpa-rollout-surge-fit.js';

const workload = (
  name: string,
  replicas = 1,
  namespace = 'prod',
  cpu = '500m',
  memory = '128Mi',
) => ({
  namespace,
  name,
  replicas,
  requests: { cpu, memory },
  file: `deploy/${name}.yaml`,
  line: 8,
});
const inventory = (workloads: HpaRolloutSurgeInventory['workloads'], complete = true) => ({
  complete,
  workloads,
});
const budget = (namespace = 'prod', cpu = '1500m', memory = '384Mi') => ({
  namespace,
  cpu,
  memory,
});
const compare = (
  workloads: HpaRolloutSurgeInventory['workloads'],
  rollingDeployments: { namespace: string; name: string; maxSurge: number | string }[],
  budgets = [budget()],
) => compareHpaRolloutSurgeFit({ budgets, inventory: inventory(workloads), rollingDeployments });

describe('compareHpaRolloutSurgeFit', () => {
  it('rounds percentage surge upward separately for each concurrently rolling deployment', () => {
    const result = compare(
      [workload('api'), workload('worker')],
      [
        { namespace: 'prod', name: 'api', maxSurge: '25%' },
        { namespace: 'prod', name: 'worker', maxSurge: '25%' },
      ],
      [budget('prod', '1500m', '384Mi')],
    );
    expect(result.validatorVersion).toBe(HPA_ROLLOUT_SURGE_FIT_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.status).toBe('newly-exceeded');
    expect(result.findings).toEqual([
      expect.objectContaining({
        resource: 'cpu',
        steady: 1000,
        duringRollout: 2000,
        budget: 1500,
        workloads: [
          expect.objectContaining({ name: 'api', maxSurge: 1 }),
          expect.objectContaining({ name: 'worker', maxSurge: 1 }),
        ],
      }),
      expect.objectContaining({
        resource: 'memory',
        steady: 268435456,
        duringRollout: 536870912,
        budget: 402653184,
      }),
    ]);
  });

  it('handles count surge, zero surge, exact fit, and mixed namespaces', () => {
    expect(
      compare([workload('api', 2)], [{ namespace: 'prod', name: 'api', maxSurge: 0 }]).status,
    ).toBe('within-budget');
    expect(
      compare(
        [workload('api', 2)],
        [{ namespace: 'prod', name: 'api', maxSurge: 1 }],
        [budget('prod', '1500m', '384Mi')],
      ).findings,
    ).toEqual([]);
    const mixed = compare(
      [workload('api', 1, 'prod'), workload('batch', 1, 'other')],
      [
        { namespace: 'prod', name: 'api', maxSurge: 3 },
        { namespace: 'other', name: 'batch', maxSurge: 0 },
      ],
      [budget('other'), budget('prod', '1500m', '384Mi')],
    );
    expect(mixed.findings.map(({ namespace, resource }) => [namespace, resource])).toEqual([
      ['prod', 'cpu'],
      ['prod', 'memory'],
    ]);
  });

  it('is deterministic when inventories, budgets, and rollout declarations are reordered', () => {
    const workloads = [workload('zeta'), workload('alpha')];
    const rolling = [
      { namespace: 'prod', name: 'zeta', maxSurge: '50%' },
      { namespace: 'prod', name: 'alpha', maxSurge: 1 },
    ];
    const budgets = [budget('zeta'), budget('prod')];
    const a = compare(workloads, rolling, budgets);
    const b = compare([...workloads].reverse(), [...rolling].reverse(), [...budgets].reverse());
    expect(b).toEqual(a);
  });

  it('keeps incomplete inventories inconclusive and rejects malformed or unresolved input', () => {
    expect(
      compareHpaRolloutSurgeFit({
        budgets: [budget()],
        inventory: inventory([workload('api')], false),
        rollingDeployments: [],
      }).status,
    ).toBe('inconclusive');
    expect(() =>
      compare([workload('api')], [{ namespace: 'prod', name: 'missing', maxSurge: 1 }]),
    ).toThrow('invalid HPA rollout surge fit input');
    expect(() =>
      compare([workload('api')], [{ namespace: 'prod', name: 'api', maxSurge: '101%' }]),
    ).toThrow('invalid HPA rollout surge fit input');
    expect(() => compare([workload('api'), workload('api')], [])).toThrow(
      'invalid HPA rollout surge fit input',
    );
    expect(() => compare([workload('api', 1, 'prod', 'unknown')], [])).not.toThrow();
  });
});
