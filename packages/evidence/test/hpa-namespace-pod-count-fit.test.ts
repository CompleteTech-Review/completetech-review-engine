import { describe, expect, it } from 'vitest';
import {
  compareHpaNamespacePodCountFit,
  HPA_NAMESPACE_POD_COUNT_FIT_VERSION,
  type HpaNamespacePodCountQuota,
  type HpaNamespacePodCountSnapshot,
} from '../src/hpa-namespace-pod-count-fit.js';

const target = (name: string) => ({ apiVersion: 'apps/v1', kind: 'Deployment', name });
const workload = (name: string, namespace = 'prod', podsPerReplica: number | undefined = 1) => ({
  namespace,
  ...target(name),
  ...(podsPerReplica === undefined ? {} : { podsPerReplica }),
  file: `deploy/${name}.yaml`,
  line: 8,
});
const hpa = (name: string, minReplicas = 2, namespace = 'prod', hpaName = `${name}-hpa`) => ({
  namespace,
  name: hpaName,
  target: target(name),
  minReplicas,
  file: `deploy/${hpaName}.yaml`,
  line: 4,
});
const snapshot = (
  workloads: HpaNamespacePodCountSnapshot['workloads'],
  hpas: HpaNamespacePodCountSnapshot['hpas'],
  options: { complete?: boolean; reservations?: HpaNamespacePodCountSnapshot['reservations'] } = {},
): HpaNamespacePodCountSnapshot => ({
  complete: options.complete ?? true,
  workloads,
  hpas,
  ...(options.reservations === undefined ? {} : { reservations: options.reservations }),
});
const compare = (
  base: HpaNamespacePodCountSnapshot,
  head: HpaNamespacePodCountSnapshot,
  quotas: readonly HpaNamespacePodCountQuota[] = [
    { namespace: 'prod', maxPods: 10, reservedPods: 2 },
  ],
) => compareHpaNamespacePodCountFit({ quotas, base, head });

describe('compareHpaNamespacePodCountFit', () => {
  it('accepts exact equality between aggregate demand plus reservation and quota', () => {
    const result = compare(
      snapshot([workload('api'), workload('worker')], [hpa('api', 3), hpa('worker', 3)]),
      snapshot([workload('api'), workload('worker')], [hpa('api', 4), hpa('worker', 4)]),
    );
    expect(result.validatorVersion).toBe(HPA_NAMESPACE_POD_COUNT_FIT_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.status).toBe('within-budget');
    expect(result.findings).toEqual([]);
    expect(result.inconclusiveNamespaces).toEqual([]);
    expect(result.namespaces).toEqual([
      {
        namespace: 'prod',
        status: 'within-budget',
        quota: 10,
        reservedBefore: 2,
        reservedAfter: 2,
        availableBefore: 8,
        availableAfter: 8,
        demandBefore: 6,
        demandAfter: 8,
        totalBefore: 8,
        totalAfter: 10,
        remainingSlots: 0,
        missingSlots: 0,
      },
    ]);
  });

  it('reports a one-pod increase past available quota with per-target contributions', () => {
    const result = compare(
      snapshot([workload('worker'), workload('api')], [hpa('worker', 4), hpa('api', 4)]),
      snapshot([workload('worker'), workload('api')], [hpa('worker', 4), hpa('api', 5)]),
    );
    expect(result.status).toBe('newly-exceeded');
    expect(result.findings).toEqual([
      {
        namespace: 'prod',
        quota: 10,
        reservedBefore: 2,
        reservedAfter: 2,
        availableBefore: 8,
        availableAfter: 8,
        demandBefore: 8,
        demandAfter: 9,
        totalBefore: 10,
        totalAfter: 11,
        remainingSlots: 0,
        missingSlots: 1,
        evidenceLevel: 'model_inferred',
        workloads: [
          {
            apiVersion: 'apps/v1',
            kind: 'Deployment',
            name: 'api',
            minReplicas: 5,
            podsPerReplica: 1,
            pods: 5,
            file: 'deploy/api.yaml',
            line: 8,
            hpaName: 'api-hpa',
            hpaFile: 'deploy/api-hpa.yaml',
            hpaLine: 4,
          },
          {
            apiVersion: 'apps/v1',
            kind: 'Deployment',
            name: 'worker',
            minReplicas: 4,
            podsPerReplica: 1,
            pods: 4,
            file: 'deploy/worker.yaml',
            line: 8,
            hpaName: 'worker-hpa',
            hpaFile: 'deploy/worker-hpa.yaml',
            hpaLine: 4,
          },
        ],
      },
    ]);
  });

  it('detects exceedance caused by an updated non-target reservation when replicas do not change', () => {
    const result = compare(
      snapshot([workload('api')], [hpa('api', 6)], {
        reservations: [{ namespace: 'prod', pods: 4 }],
      }),
      snapshot([workload('api')], [hpa('api', 6)], {
        reservations: [{ namespace: 'prod', pods: 5 }],
      }),
      [{ namespace: 'prod', maxPods: 10 }],
    );
    expect(result.status).toBe('newly-exceeded');
    expect(result.findings).toEqual([
      expect.objectContaining({
        namespace: 'prod',
        reservedBefore: 4,
        reservedAfter: 5,
        availableBefore: 6,
        availableAfter: 5,
        demandBefore: 6,
        demandAfter: 6,
        totalBefore: 10,
        totalAfter: 11,
        remainingSlots: 0,
        missingSlots: 1,
      }),
    ]);
  });

  it('marks two controllers targeting the same workload inconclusive', () => {
    const result = compare(
      snapshot([workload('api')], [hpa('api', 2)]),
      snapshot([workload('api')], [hpa('api', 2, 'prod', 'api-a'), hpa('api', 3, 'prod', 'api-b')]),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.inconclusiveNamespaces).toEqual(['prod']);
    expect(result.findings).toEqual([]);
    expect(result.namespaces).toEqual([
      {
        namespace: 'prod',
        status: 'inconclusive',
        quota: 10,
        reason: 'duplicate-controller-target',
      },
    ]);
  });

  it('marks missing targets inconclusive', () => {
    const result = compare(
      snapshot([workload('api')], [hpa('api', 2)]),
      snapshot([workload('api')], [hpa('api', 2), hpa('ghost', 1)]),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.inconclusiveNamespaces).toEqual(['prod']);
    expect(result.namespaces[0]?.reason).toBe('missing-target');
  });

  it('isolates separate namespaces and returns deterministic ordering', () => {
    const result = compare(
      snapshot(
        [workload('api', 'beta'), workload('api', 'alpha')],
        [hpa('api', 5, 'beta'), hpa('api', 2, 'alpha')],
      ),
      snapshot(
        [workload('api', 'beta'), workload('api', 'alpha')],
        [hpa('api', 6, 'beta'), hpa('api', 3, 'alpha')],
      ),
      [
        { namespace: 'beta', maxPods: 7, reservedPods: 2 },
        { namespace: 'alpha', maxPods: 10, reservedPods: 1 },
      ],
    );
    expect(result.status).toBe('newly-exceeded');
    expect(result.namespaces.map((item) => [item.namespace, item.status])).toEqual([
      ['alpha', 'within-budget'],
      ['beta', 'newly-exceeded'],
    ]);
    expect(result.namespaces[0]).toMatchObject({ remainingSlots: 6, missingSlots: 0 });
    expect(result.findings).toEqual([
      expect.objectContaining({
        namespace: 'beta',
        demandAfter: 6,
        totalAfter: 8,
        remainingSlots: 0,
        missingSlots: 1,
      }),
    ]);
  });

  it('handles large safe totals within safe integer bounds and marks overflow inconclusive', () => {
    const maxSafe = Number.MAX_SAFE_INTEGER;
    const half = 4_000_000_000_000_000;
    const remainder = maxSafe - 10 - half;
    const exactFit = compare(
      snapshot([workload('api'), workload('worker')], [hpa('api', half), hpa('worker', remainder)]),
      snapshot([workload('api'), workload('worker')], [hpa('api', half), hpa('worker', remainder)]),
      [{ namespace: 'prod', maxPods: maxSafe, reservedPods: 10 }],
    );
    expect(exactFit.status).toBe('within-budget');
    expect(exactFit.namespaces[0]).toMatchObject({
      totalAfter: maxSafe,
      remainingSlots: 0,
      missingSlots: 0,
    });

    const exceeded = compare(
      snapshot(
        [workload('api'), workload('worker')],
        [hpa('api', half - 1), hpa('worker', remainder)],
      ),
      snapshot([workload('api'), workload('worker')], [hpa('api', half), hpa('worker', remainder)]),
      [{ namespace: 'prod', maxPods: maxSafe - 1, reservedPods: 10 }],
    );
    expect(exceeded.status).toBe('newly-exceeded');
    expect(exceeded.findings[0]).toMatchObject({
      quota: maxSafe - 1,
      totalBefore: maxSafe - 1,
      totalAfter: maxSafe,
      remainingSlots: 0,
      missingSlots: 1,
    });

    expect(
      compare(
        snapshot([workload('api')], [hpa('api', maxSafe - 1)]),
        snapshot([workload('api')], [hpa('api', maxSafe)]),
        [{ namespace: 'prod', maxPods: maxSafe, reservedPods: 2 }],
      ),
    ).toMatchObject({
      status: 'inconclusive',
      inconclusiveNamespaces: ['prod'],
      namespaces: [{ namespace: 'prod', status: 'inconclusive', reason: 'overflow' }],
    });
  });

  it('keeps unmodeled workloads, incomplete snapshots, and missing reservations inconclusive', () => {
    const omittedPodsPerReplica = {
      namespace: 'prod',
      ...target('api'),
      file: 'deploy/api.yaml',
      line: 8,
    };
    expect(
      compare(
        snapshot([omittedPodsPerReplica], [hpa('api', 2)]),
        snapshot([omittedPodsPerReplica], [hpa('api', 3)]),
      ).namespaces[0]?.reason,
    ).toBe('unmodeled-workload');
    expect(
      compare(
        snapshot([workload('api', 'prod', 2)], [hpa('api', 2)]),
        snapshot([workload('api', 'prod', 2)], [hpa('api', 3)]),
      ).namespaces[0]?.reason,
    ).toBe('unmodeled-workload');
    expect(
      compare(
        snapshot([workload('api')], [hpa('api', 2)]),
        snapshot([workload('api')], [hpa('api', 3)], { complete: false }),
      ).namespaces[0]?.reason,
    ).toBe('incomplete-snapshot');
    expect(
      compare(
        snapshot([workload('api')], [hpa('api', 2)]),
        snapshot([workload('api')], [hpa('api', 3)]),
        [{ namespace: 'prod', maxPods: 10 }],
      ).namespaces[0]?.reason,
    ).toBe('missing-reservation');
  });

  it('rejects invalid quota or snapshot structures', () => {
    expect(() =>
      compare(
        snapshot([workload('api')], [hpa('api', 1)]),
        snapshot([workload('api')], [hpa('api', 2)]),
        [{ namespace: 'prod', maxPods: -1, reservedPods: 0 }],
      ),
    ).toThrow('invalid HPA namespace pod count fit input');
    expect(() =>
      compare(
        snapshot([workload('api')], [hpa('api', 1)]),
        snapshot([workload('api')], [hpa('api', 2)]),
        [
          { namespace: 'prod', maxPods: 10, reservedPods: 0 },
          { namespace: 'prod', maxPods: 12, reservedPods: 0 },
        ],
      ),
    ).toThrow('invalid HPA namespace pod count fit input');
  });
});
