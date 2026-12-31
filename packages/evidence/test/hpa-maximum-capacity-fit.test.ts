import { describe, expect, it } from 'vitest';
import {
  compareHpaMaximumCapacityFit,
  HPA_MAXIMUM_CAPACITY_FIT_VERSION,
  type HpaMaximumCapacitySnapshot,
} from '../src/hpa-maximum-capacity-fit.js';

const target = (name: string) => ({ apiVersion: 'apps/v1', kind: 'Deployment', name });
const workload = (name: string, cpu = '500m', memory = '128Mi', namespace = 'prod') => ({
  namespace,
  ...target(name),
  requests: { cpu, memory },
  file: `deploy/${name}.yaml`,
  line: 8,
});
const hpa = (
  name: string,
  minReplicas: number | undefined = 1,
  maxReplicas: number | undefined = 2,
  namespace = 'prod',
) => ({
  namespace,
  name: `${name}-hpa`,
  target: target(name),
  ...(minReplicas === undefined ? {} : { minReplicas }),
  ...(maxReplicas === undefined ? {} : { maxReplicas }),
  file: `deploy/${name}-hpa.yaml`,
  line: 4,
});
const snapshot = (
  workloads: HpaMaximumCapacitySnapshot['workloads'],
  hpas: HpaMaximumCapacitySnapshot['hpas'],
  complete = true,
): HpaMaximumCapacitySnapshot => ({ complete, workloads, hpas });
const compare = (
  base: HpaMaximumCapacitySnapshot,
  head: HpaMaximumCapacitySnapshot,
  budget = { namespace: 'prod', cpu: '1500m', memory: '384Mi' },
) => compareHpaMaximumCapacityFit({ budgets: [budget], base, head });

describe('compareHpaMaximumCapacityFit', () => {
  it('flags a raised maxReplicas ceiling with an unchanged minimum floor', () => {
    const result = compare(
      snapshot([workload('api')], [hpa('api', 1, 2)]),
      snapshot([workload('api')], [hpa('api', 1, 4)]),
    );
    expect(result.validatorVersion).toBe(HPA_MAXIMUM_CAPACITY_FIT_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.status).toBe('newly-exceeded');
    expect(result.inconclusiveNamespaces).toEqual([]);
    expect(result.alreadyExceededAtMin).toEqual([]);
    expect(result.findings).toEqual([
      expect.objectContaining({
        namespace: 'prod',
        resource: 'cpu',
        before: 1000,
        after: 2000,
        beforeMin: 500,
        afterMin: 500,
        budget: 1500,
        evidenceLevel: 'model_inferred',
        workloads: [
          expect.objectContaining({
            name: 'api',
            minReplicas: 1,
            maxReplicas: 4,
            perPod: 500,
            minTotal: 500,
            total: 2000,
            file: 'deploy/api.yaml',
            line: 8,
            hpaFile: 'deploy/api-hpa.yaml',
            hpaLine: 4,
          }),
        ],
      }),
      expect.objectContaining({
        namespace: 'prod',
        resource: 'memory',
        before: 268435456,
        after: 536870912,
        beforeMin: 134217728,
        afterMin: 134217728,
        budget: 402653184,
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('reports two individually fitting workloads whose combined maxReplicas exceed budget', () => {
    const result = compare(
      snapshot([workload('api'), workload('worker')], [hpa('api', 1, 1), hpa('worker', 1, 1)]),
      snapshot([workload('api'), workload('worker')], [hpa('api', 1, 2), hpa('worker', 1, 2)]),
    );
    expect(result.status).toBe('newly-exceeded');
    expect(result.findings).toEqual([
      expect.objectContaining({
        namespace: 'prod',
        resource: 'cpu',
        before: 1000,
        after: 2000,
        budget: 1500,
        workloads: [
          expect.objectContaining({
            name: 'api',
            file: 'deploy/api.yaml',
            hpaFile: 'deploy/api-hpa.yaml',
          }),
          expect.objectContaining({
            name: 'worker',
            file: 'deploy/worker.yaml',
            hpaFile: 'deploy/worker-hpa.yaml',
          }),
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

  it('treats equivalent quantity units as equal and accepts an exact fit', () => {
    const equivalentUnits = compare(
      snapshot([workload('api', '0.5', '1Gi')], [hpa('api', 1, 2)]),
      snapshot([workload('api', '500m', '1024Mi')], [hpa('api', 1, 2)]),
      { namespace: 'prod', cpu: '1', memory: '2147483648' },
    );
    expect(equivalentUnits.status).toBe('within-budget');
    expect(equivalentUnits.findings).toEqual([]);
    expect(equivalentUnits.alreadyExceededAtMin).toEqual([]);
    expect(equivalentUnits.inconclusiveNamespaces).toEqual([]);

    const exactFit = compare(
      snapshot([workload('api')], [hpa('api', 1, 2)]),
      snapshot([workload('api')], [hpa('api', 1, 3)]),
      { namespace: 'prod', cpu: '1500m', memory: '384Mi' },
    );
    expect(exactFit.status).toBe('within-budget');
    expect(exactFit.findings).toEqual([]);
  });

  it('distinguishes demand already exceeding budget at minReplicas from max-only excess', () => {
    const minExceeded = compare(
      snapshot([workload('api')], [hpa('api', 1, 2)]),
      snapshot([workload('api')], [hpa('api', 4, 5)]),
      { namespace: 'prod', cpu: '1500m', memory: '384Mi' },
    );
    expect(minExceeded.status).toBe('within-budget');
    expect(minExceeded.findings).toEqual([]);
    expect(minExceeded.alreadyExceededAtMin).toEqual([
      expect.objectContaining({
        namespace: 'prod',
        resource: 'cpu',
        before: 500,
        after: 2000,
        afterMax: 2500,
        budget: 1500,
        evidenceLevel: 'model_inferred',
      }),
      expect.objectContaining({
        namespace: 'prod',
        resource: 'memory',
        before: 134217728,
        after: 536870912,
        afterMax: 671088640,
        budget: 402653184,
        evidenceLevel: 'model_inferred',
      }),
    ]);

    const preExistingMaxExcess = compare(
      snapshot([workload('api')], [hpa('api', 1, 4)]),
      snapshot([workload('api')], [hpa('api', 1, 5)]),
      { namespace: 'prod', cpu: '1500m', memory: '384Mi' },
    );
    expect(preExistingMaxExcess.status).toBe('within-budget');
    expect(preExistingMaxExcess.findings).toEqual([]);
    expect(preExistingMaxExcess.alreadyExceededAtMin).toEqual([]);
  });

  it('isolates namespaces and rejects conflicting owners or missing maxReplicas as inconclusive', () => {
    const otherNamespace = compare(
      snapshot([workload('api', '500m', '128Mi', 'other')], [hpa('api', 1, 2, 'other')]),
      snapshot([workload('api', '500m', '128Mi', 'other')], [hpa('api', 1, 6, 'other')]),
    );
    expect(otherNamespace.status).toBe('within-budget');
    expect(otherNamespace.findings).toEqual([]);

    const conflictingOwners = compare(
      snapshot([workload('api')], [hpa('api', 1, 2)]),
      snapshot([workload('api')], [hpa('api', 1, 3), hpa('api', 1, 4)]),
    );
    expect(conflictingOwners.status).toBe('inconclusive');
    expect(conflictingOwners.inconclusiveNamespaces).toEqual(['prod']);
    expect(conflictingOwners.findings).toEqual([]);

    const { maxReplicas: _omitted, ...hpaWithoutMax } = hpa('api', 1, 2);
    void _omitted;
    const missingMax = compare(
      snapshot([workload('api')], [hpa('api', 1, 2)]),
      snapshot([workload('api')], [hpaWithoutMax]),
    );
    expect(missingMax.status).toBe('inconclusive');
    expect(missingMax.inconclusiveNamespaces).toEqual(['prod']);
    expect(missingMax.findings).toEqual([]);

    const invertedBounds = compare(
      snapshot([workload('api')], [hpa('api', 1, 2)]),
      snapshot([workload('api')], [hpa('api', 4, 3)]),
    );
    expect(invertedBounds.status).toBe('inconclusive');
    expect(invertedBounds.inconclusiveNamespaces).toEqual(['prod']);
  });

  it('keeps incomplete inventories, unknown requests, and overflow inconclusive', () => {
    const incomplete = compare(
      snapshot([workload('api')], [hpa('api', 1, 2)]),
      snapshot([workload('api')], [hpa('api', 1, 4)], false),
    );
    expect(incomplete.status).toBe('inconclusive');

    const unknownRequest = compare(
      snapshot([workload('api')], [hpa('api', 1, 2)]),
      snapshot([{ ...workload('api'), requests: { cpu: '500m' } }], [hpa('api', 1, 4)]),
    );
    expect(unknownRequest.status).toBe('inconclusive');

    const overflow = compare(
      snapshot([workload('api', '9000000000000000')], [hpa('api', 1, 1)]),
      snapshot([workload('api', '9000000000000000')], [hpa('api', 1, 2)]),
    );
    expect(overflow.status).toBe('inconclusive');
    expect(overflow.inconclusiveNamespaces).toEqual(['prod']);
    expect(overflow.findings).toEqual([]);
  });

  it('rejects malformed input rather than guessing defaults', () => {
    expect(() =>
      compareHpaMaximumCapacityFit({
        budgets: [
          { namespace: 'prod', cpu: '1500m', memory: '384Mi' },
          { namespace: 'prod', cpu: '2000m', memory: '512Mi' },
        ],
        base: snapshot([], []),
        head: snapshot([], []),
      }),
    ).toThrow('invalid HPA maximum capacity fit input');
  });
});
