import { describe, expect, it } from 'vitest';
import {
  compareHpaReplicaEnvelope,
  HPA_REPLICA_ENVELOPE_VERSION,
  type HpaManifestChange,
} from '../src/hpa-replica-envelope.js';

const BASE_SHA = '1111111111111111111111111111111111111111';
const HEAD_SHA = '2222222222222222222222222222222222222222';

const hpa = (
  patch: {
    apiVersion?: unknown;
    kind?: unknown;
    namespace?: unknown;
    name?: unknown;
    target?: Record<string, unknown> | null;
    minReplicas?: unknown;
    maxReplicas?: unknown;
  } = {},
) => {
  const metadata: Record<string, unknown> = {};
  if (patch.namespace !== undefined) metadata.namespace = patch.namespace;
  else metadata.namespace = 'prod';
  if (patch.name !== undefined) metadata.name = patch.name;
  else metadata.name = 'api';

  const spec: Record<string, unknown> = {};
  if (patch.target !== null) {
    spec.scaleTargetRef = patch.target ?? {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      name: 'api',
    };
  }
  if ('minReplicas' in patch) spec.minReplicas = patch.minReplicas;
  else spec.minReplicas = 2;
  if ('maxReplicas' in patch) spec.maxReplicas = patch.maxReplicas;
  else spec.maxReplicas = 10;

  return {
    apiVersion: 'apiVersion' in patch ? patch.apiVersion : 'autoscaling/v2',
    kind: 'kind' in patch ? patch.kind : 'HorizontalPodAutoscaler',
    metadata,
    spec,
  };
};

const change = (manifest: unknown, file = 'deploy/hpa.yaml', line = 4): HpaManifestChange => ({
  file,
  line,
  manifest,
});

const compare = (base: HpaManifestChange[], head: HpaManifestChange[]) =>
  compareHpaReplicaEnvelope({
    base: { sha: BASE_SHA, changes: base },
    head: { sha: HEAD_SHA, changes: head },
  });

describe('compareHpaReplicaEnvelope', () => {
  it('reports lowered maximums and raised minimums as separate observations', () => {
    const result = compare(
      [change(hpa({ minReplicas: 2, maxReplicas: 10 }))],
      [change(hpa({ minReplicas: 4, maxReplicas: 6 }), 'deploy/api-hpa.yaml', 12)],
    );

    expect(result.validatorVersion).toBe(HPA_REPLICA_ENVELOPE_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.observations).toHaveLength(2);
    expect(result.observations).toEqual([
      expect.objectContaining({
        code: 'max-lowered',
        field: 'maxReplicas',
        namespace: 'prod',
        name: 'api',
        file: 'deploy/api-hpa.yaml',
        line: 12,
        baseSha: BASE_SHA,
        headSha: HEAD_SHA,
        before: 10,
        after: 6,
        evidenceLevel: 'model_inferred',
      }),
      expect.objectContaining({
        code: 'min-raised',
        field: 'minReplicas',
        namespace: 'prod',
        name: 'api',
        file: 'deploy/api-hpa.yaml',
        line: 12,
        baseSha: BASE_SHA,
        headSha: HEAD_SHA,
        before: 2,
        after: 4,
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('produces no observations for equal or wider bounds', () => {
    expect(
      compare(
        [change(hpa({ minReplicas: 2, maxReplicas: 10 }))],
        [change(hpa({ minReplicas: 2, maxReplicas: 10 }))],
      ).observations,
    ).toEqual([]);

    expect(
      compare(
        [change(hpa({ minReplicas: 4, maxReplicas: 6 }))],
        [change(hpa({ minReplicas: 2, maxReplicas: 10 }))],
      ).observations,
    ).toEqual([]);
  });

  it('handles explicit zero minima according to baseline conventions', () => {
    const raised = compare(
      [change(hpa({ minReplicas: 0, maxReplicas: 5 }))],
      [change(hpa({ minReplicas: 1, maxReplicas: 5 }))],
    );
    expect(raised.observations).toEqual([
      expect.objectContaining({
        code: 'min-raised',
        field: 'minReplicas',
        before: 0,
        after: 1,
      }),
    ]);

    expect(
      compare(
        [change(hpa({ minReplicas: 0, maxReplicas: 5 }))],
        [change(hpa({ minReplicas: 0, maxReplicas: 5 }))],
      ).observations,
    ).toEqual([]);

    expect(
      compare(
        [change(hpa({ minReplicas: 2, maxReplicas: 5 }))],
        [change(hpa({ minReplicas: 0, maxReplicas: 5 }))],
      ).observations,
    ).toEqual([]);
  });

  it('does not compare objects with the same name in different namespaces', () => {
    const result = compare(
      [change(hpa({ namespace: 'team-a', name: 'worker', minReplicas: 1, maxReplicas: 20 }))],
      [change(hpa({ namespace: 'team-b', name: 'worker', minReplicas: 5, maxReplicas: 10 }))],
    );
    expect(result.observations).toEqual([]);
  });

  it('suppresses bound comparisons when scaleTargetRef changes', () => {
    const byKind = compare(
      [
        change(
          hpa({
            target: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'api' },
            minReplicas: 1,
            maxReplicas: 20,
          }),
        ),
      ],
      [
        change(
          hpa({
            target: { apiVersion: 'apps/v1', kind: 'StatefulSet', name: 'api' },
            minReplicas: 5,
            maxReplicas: 8,
          }),
        ),
      ],
    );
    expect(byKind.observations).toEqual([
      expect.objectContaining({
        code: 'target-changed',
        namespace: 'prod',
        name: 'api',
        evidenceLevel: 'model_inferred',
      }),
    ]);

    const byName = compare(
      [
        change(
          hpa({
            target: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'api-v1' },
            minReplicas: 1,
            maxReplicas: 20,
          }),
        ),
      ],
      [
        change(
          hpa({
            target: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'api-v2' },
            minReplicas: 5,
            maxReplicas: 8,
          }),
        ),
      ],
    );
    expect(byName.observations).toEqual([expect.objectContaining({ code: 'target-changed' })]);
  });

  it('marks invalid ordering inconclusive and suppresses bound deltas', () => {
    const baseInverted = compare(
      [change(hpa({ minReplicas: 10, maxReplicas: 5 }))],
      [change(hpa({ minReplicas: 12, maxReplicas: 4 }))],
    );
    expect(baseInverted.observations).toEqual([
      expect.objectContaining({
        code: 'inconclusive',
        reason: 'inverted-bounds',
        evidenceLevel: 'model_inferred',
      }),
    ]);

    const headInverted = compare(
      [change(hpa({ minReplicas: 2, maxReplicas: 10 }))],
      [change(hpa({ minReplicas: 8, maxReplicas: 6 }))],
    );
    expect(headInverted.observations).toEqual([
      expect.objectContaining({
        code: 'inconclusive',
        reason: 'inverted-bounds',
      }),
    ]);
  });

  it('keeps omitted and invalid bounds inconclusive without defaulting', () => {
    const omittedMin = compare(
      [change(hpa({ minReplicas: undefined, maxReplicas: 10 }))],
      [change(hpa({ minReplicas: 2, maxReplicas: 6 }))],
    );
    expect(omittedMin.observations).toEqual([
      expect.objectContaining({
        code: 'inconclusive',
        reason: 'min-omitted',
        field: 'minReplicas',
        after: 2,
      }),
      expect.objectContaining({
        code: 'max-lowered',
        field: 'maxReplicas',
        before: 10,
        after: 6,
      }),
    ]);

    const nullMin = compare(
      [change(hpa({ minReplicas: null, maxReplicas: 10 }))],
      [change(hpa({ minReplicas: 1, maxReplicas: 10 }))],
    );
    expect(nullMin.observations).toEqual([
      expect.objectContaining({
        code: 'inconclusive',
        reason: 'min-omitted',
        field: 'minReplicas',
        after: 1,
      }),
    ]);

    const omittedMax = compare(
      [change(hpa({ minReplicas: 2, maxReplicas: 10 }))],
      [change(hpa({ minReplicas: 4, maxReplicas: undefined }))],
    );
    expect(omittedMax.observations).toEqual([
      expect.objectContaining({
        code: 'inconclusive',
        reason: 'max-omitted',
        field: 'maxReplicas',
        before: 10,
      }),
      expect.objectContaining({
        code: 'min-raised',
        field: 'minReplicas',
        before: 2,
        after: 4,
      }),
    ]);

    const invalidBounds = compare(
      [change(hpa({ minReplicas: -1, maxReplicas: 2147483648 }))],
      [change(hpa({ minReplicas: 1.5, maxReplicas: 0 }))],
    );
    expect(invalidBounds.observations).toEqual([
      expect.objectContaining({
        code: 'inconclusive',
        reason: 'invalid-max',
        field: 'maxReplicas',
      }),
      expect.objectContaining({
        code: 'inconclusive',
        reason: 'invalid-min',
        field: 'minReplicas',
      }),
    ]);

    const nullMax = compare(
      [change(hpa({ minReplicas: 1, maxReplicas: null }))],
      [change(hpa({ minReplicas: 1, maxReplicas: 5 }))],
    );
    expect(nullMax.observations).toEqual([
      expect.objectContaining({
        code: 'inconclusive',
        reason: 'invalid-max',
        field: 'maxReplicas',
      }),
    ]);
  });

  it('ignores non-autoscaling/v2 objects and flags missing identity or duplicates on head', () => {
    const ignored = compare(
      [change(hpa({ apiVersion: 'autoscaling/v1', minReplicas: 1, maxReplicas: 10 }))],
      [change(hpa({ apiVersion: 'autoscaling/v1', minReplicas: 5, maxReplicas: 6 }))],
    );
    expect(ignored.observations).toEqual([]);

    const missingNs = compare([], [change(hpa({ namespace: '   ' }))]);
    expect(missingNs.observations).toEqual([
      expect.objectContaining({ code: 'inconclusive', reason: 'missing-identity' }),
    ]);

    const duplicateHead = compare(
      [change(hpa({ minReplicas: 1, maxReplicas: 10 }))],
      [
        change(hpa({ minReplicas: 3, maxReplicas: 5 }), 'a.yaml', 1),
        change(hpa({ minReplicas: 4, maxReplicas: 6 }), 'b.yaml', 1),
      ],
    );
    expect(duplicateHead.observations).toEqual([
      expect.objectContaining({ code: 'inconclusive', reason: 'duplicate-object' }),
    ]);
  });

  it('rejects malformed or oversized inputs without side effects', () => {
    expect(() =>
      compareHpaReplicaEnvelope({
        base: { sha: 'bad', changes: [] },
        head: { sha: HEAD_SHA, changes: [] },
      }),
    ).toThrow('invalid HPA replica envelope input');

    expect(() =>
      compare(
        Array.from({ length: 101 }, (_, i) => change(hpa(), `f${i}.yaml`)),
        [],
      ),
    ).toThrow('invalid HPA replica envelope input');

    expect(() => compare([change(hpa(), '   ')], [])).toThrow('invalid HPA replica envelope input');
    expect(() => compare([change(hpa(), 'x'.repeat(1025))], [])).toThrow(
      'invalid HPA replica envelope input',
    );
    expect(() => compare([change(hpa(), 'hpa.yaml', 0)], [])).toThrow(
      'invalid HPA replica envelope input',
    );
  });

  it('returns deterministic ordering, avoids asserting defaults or costs, and does not mutate inputs', () => {
    const base = [
      change(hpa({ namespace: 'z-ns', name: 'svc', minReplicas: 1, maxReplicas: 10 })),
      change(hpa({ namespace: 'a-ns', name: 'svc', minReplicas: 2, maxReplicas: 8 })),
    ];
    const head = [
      change(hpa({ namespace: 'z-ns', name: 'svc', minReplicas: 3, maxReplicas: 6 })),
      change(hpa({ namespace: 'a-ns', name: 'svc', minReplicas: 4, maxReplicas: 5 })),
    ];
    const snapshot = structuredClone({ base, head });
    const first = compare(base, head);
    const second = compare(base, head);

    expect(second).toEqual(first);
    expect({ base, head }).toEqual(snapshot);
    expect(first.observations.map((o) => `${o.namespace}/${o.name}:${o.code}`)).toEqual([
      'a-ns/svc:max-lowered',
      'a-ns/svc:min-raised',
      'z-ns/svc:max-lowered',
      'z-ns/svc:min-raised',
    ]);

    const text = first.observations.map((o) => o.explanation).join(' ');
    expect(text).not.toMatch(/shortfall|cost|billing|default(?:s)? to/i);
  });
});
