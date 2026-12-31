import { describe, expect, it } from 'vitest';
import {
  compareHpaMinimumCapacityFit,
  HPA_MINIMUM_CAPACITY_FIT_VERSION,
  type HpaMinimumCapacitySnapshot,
} from '../src/hpa-minimum-capacity-fit.js';

const target = (name: string) => ({ apiVersion: 'apps/v1', kind: 'Deployment', name });
const workload = (name: string, cpu = '500m', memory = '128Mi', namespace = 'prod') => ({
  namespace,
  ...target(name),
  requests: { cpu, memory },
  file: `deploy/${name}.yaml`,
  line: 8,
});
const hpa = (name: string, minReplicas = 2, namespace = 'prod') => ({
  namespace,
  name: `${name}-hpa`,
  target: target(name),
  minReplicas,
  file: `deploy/${name}-hpa.yaml`,
  line: 4,
});
const snapshot = (
  workloads: HpaMinimumCapacitySnapshot['workloads'],
  hpas: HpaMinimumCapacitySnapshot['hpas'],
  complete = true,
): HpaMinimumCapacitySnapshot => ({ complete, workloads, hpas });
const compare = (
  base: HpaMinimumCapacitySnapshot,
  head: HpaMinimumCapacitySnapshot,
  budget = { namespace: 'prod', cpu: '1500m', memory: '384Mi' },
) => compareHpaMinimumCapacityFit({ budgets: [budget], base, head });

describe('compareHpaMinimumCapacityFit', () => {
  it('reports two individually fitting workloads whose combined minimum floor exceeds budget', () => {
    const result = compare(
      snapshot([workload('api'), workload('worker')], [hpa('api', 1), hpa('worker', 1)]),
      snapshot([workload('api'), workload('worker')], [hpa('api', 2), hpa('worker', 2)]),
    );
    expect(result.validatorVersion).toBe(HPA_MINIMUM_CAPACITY_FIT_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.findings).toEqual([
      expect.objectContaining({
        namespace: 'prod',
        resource: 'cpu',
        before: 1000,
        after: 2000,
        budget: 1500,
        workloads: [
          expect.objectContaining({ name: 'api', file: 'deploy/api.yaml' }),
          expect.objectContaining({ name: 'worker', file: 'deploy/worker.yaml' }),
        ],
      }),
      expect.objectContaining({
        namespace: 'prod',
        resource: 'memory',
        before: 268435456,
        after: 536870912,
        budget: 402653184,
      }),
    ]);
  });

  it('isolates namespaces and accepts an exact fit', () => {
    const result = compare(
      snapshot([workload('api', '500m', '128Mi', 'other')], [hpa('api', 2, 'other')]),
      snapshot([workload('api', '500m', '128Mi', 'other')], [hpa('api', 3, 'other')]),
    );
    expect(result.findings).toEqual([]);

    const exactFit = compare(
      snapshot([workload('api')], [hpa('api', 1)]),
      snapshot([workload('api')], [hpa('api', 3)]),
      { namespace: 'prod', cpu: '1500m', memory: '384Mi' },
    );
    expect(exactFit.findings).toEqual([]);
  });

  it('detects changed requests even when replica counts do not change', () => {
    const result = compare(
      snapshot([workload('api', '500m', '128Mi')], [hpa('api', 2)]),
      snapshot([workload('api', '800m', '200Mi')], [hpa('api', 2)]),
    );
    expect(result.findings).toEqual([
      expect.objectContaining({ resource: 'cpu', before: 1000, after: 1600 }),
      expect.objectContaining({ resource: 'memory', before: 268435456, after: 419430400 }),
    ]);
  });

  it('keeps incomplete inventories, unknown requests, and ambiguous targets inconclusive', () => {
    const workloadWithUnknownRequest = { ...workload('api'), requests: { cpu: '500m' } };
    expect(
      compare(
        snapshot([workload('api')], [hpa('api', 1)]),
        snapshot([workload('api')], [hpa('api', 3)], false),
      ).status,
    ).toBe('inconclusive');
    expect(
      compare(
        snapshot([workload('api')], [hpa('api', 1)]),
        snapshot([workloadWithUnknownRequest], [hpa('api', 3)]),
      ).status,
    ).toBe('inconclusive');
    expect(
      compare(
        snapshot([workload('api')], [hpa('api', 1)]),
        snapshot([workload('api')], [hpa('api', 3), hpa('api', 4)]),
      ).status,
    ).toBe('inconclusive');
  });

  it('keeps normalized-unit overflow inconclusive', () => {
    const result = compare(
      snapshot([workload('api', '9000000000000000')], [hpa('api', 1)]),
      snapshot([workload('api', '9000000000000000')], [hpa('api', 2)]),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.inconclusiveNamespaces).toEqual(['prod']);
    expect(result.findings).toEqual([]);
  });
});
