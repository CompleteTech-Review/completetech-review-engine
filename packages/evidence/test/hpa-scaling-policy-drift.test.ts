import { describe, expect, it } from 'vitest';
import {
  compareHpaScalingPolicyDrift,
  HPA_SCALING_POLICY_DRIFT_VERSION,
  type HpaScalingPolicyManifestChange,
} from '../src/hpa-scaling-policy-drift.js';

const BASE_SHA = '1111111111111111111111111111111111111111';
const HEAD_SHA = '2222222222222222222222222222222222222222';

interface PolicySpec {
  type?: unknown;
  value?: unknown;
  periodSeconds?: unknown;
}

interface ScaleUpSpec {
  selectPolicy?: unknown;
  policies?: unknown;
  stabilizationWindowSeconds?: unknown;
}

const hpa = (
  patch: {
    apiVersion?: unknown;
    kind?: unknown;
    namespace?: unknown;
    name?: unknown;
    target?: Record<string, unknown> | null;
    maxReplicas?: unknown;
    behavior?: Record<string, unknown> | null;
    scaleUp?: ScaleUpSpec | null;
  } = {},
) => {
  const metadata: Record<string, unknown> = {};
  metadata.namespace = 'namespace' in patch ? patch.namespace : 'prod';
  metadata.name = 'name' in patch ? patch.name : 'api';

  const spec: Record<string, unknown> = {};
  if (patch.target !== null) {
    spec.scaleTargetRef = patch.target ?? {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      name: 'api',
    };
  }
  spec.maxReplicas = 'maxReplicas' in patch ? patch.maxReplicas : 20;

  if (patch.behavior === null) {
    // omit behavior
  } else if ('behavior' in patch && patch.behavior !== undefined) {
    spec.behavior = patch.behavior;
  } else if (patch.scaleUp !== null) {
    spec.behavior = {
      scaleUp: patch.scaleUp ?? {
        selectPolicy: 'Max',
        policies: [{ type: 'Pods', value: 4, periodSeconds: 60 }],
      },
    };
  }

  return {
    apiVersion: 'apiVersion' in patch ? patch.apiVersion : 'autoscaling/v2',
    kind: 'kind' in patch ? patch.kind : 'HorizontalPodAutoscaler',
    metadata,
    spec,
  };
};

const change = (
  manifest: unknown,
  file = 'deploy/hpa.yaml',
  line = 4,
): HpaScalingPolicyManifestChange => ({
  file,
  line,
  manifest,
});

const compare = (
  base: HpaScalingPolicyManifestChange[],
  head: HpaScalingPolicyManifestChange[],
  currentReplicas = 4,
) =>
  compareHpaScalingPolicyDrift({
    base: { sha: BASE_SHA, changes: base },
    head: { sha: HEAD_SHA, changes: head },
    currentReplicas,
    assumeNoRecentScaleEvents: true,
  });

const pods = (value: number, periodSeconds = 60): PolicySpec => ({
  type: 'Pods',
  value,
  periodSeconds,
});

const percent = (value: number, periodSeconds = 60): PolicySpec => ({
  type: 'Percent',
  value,
  periodSeconds,
});

describe('compareHpaScalingPolicyDrift', () => {
  it('detects reduced allowance when policy values decrease without clamping', () => {
    const result = compare(
      [change(hpa({ maxReplicas: 20, scaleUp: { selectPolicy: 'Max', policies: [pods(8)] } }))],
      [
        change(
          hpa({ maxReplicas: 20, scaleUp: { selectPolicy: 'Max', policies: [pods(3)] } }),
          'deploy/api-hpa.yaml',
          12,
        ),
      ],
      4,
    );

    expect(result.validatorVersion).toBe(HPA_SCALING_POLICY_DRIFT_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.assumption).toBe('no-recent-scale-events');
    expect(result.observations).toEqual([
      expect.objectContaining({
        code: 'allowance-reduced',
        cause: 'policy-values',
        namespace: 'prod',
        name: 'api',
        file: 'deploy/api-hpa.yaml',
        line: 12,
        baseSha: BASE_SHA,
        headSha: HEAD_SHA,
        currentReplicas: 4,
        periodSeconds: 60,
        beforeSelectPolicy: 'Max',
        afterSelectPolicy: 'Max',
        beforeRawIncrease: 8,
        afterRawIncrease: 3,
        beforeEffectiveIncrease: 8,
        afterEffectiveIncrease: 3,
        beforeMaxReplicas: 20,
        afterMaxReplicas: 20,
        beforeClamped: false,
        afterClamped: false,
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('detects reduced allowance when selectPolicy switches from Max to Min on mixed policies', () => {
    const mixed = [pods(6, 60), percent(50, 60)];
    const result = compare(
      [change(hpa({ maxReplicas: 20, scaleUp: { selectPolicy: 'Max', policies: mixed } }))],
      [change(hpa({ maxReplicas: 20, scaleUp: { selectPolicy: 'Min', policies: mixed } }))],
      4,
    );

    expect(result.observations).toEqual([
      expect.objectContaining({
        code: 'allowance-reduced',
        cause: 'selection-policy',
        periodSeconds: 60,
        beforeSelectPolicy: 'Max',
        afterSelectPolicy: 'Min',
        beforeRawIncrease: 6,
        afterRawIncrease: 2,
        beforeEffectiveIncrease: 6,
        afterEffectiveIncrease: 2,
        beforeClamped: false,
        afterClamped: false,
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('applies ceiling rounding to fractional percentage increases', () => {
    // currentReplicas = 3, Percent 10 -> ceil(0.3) = 1
    // currentReplicas = 5, Percent 33 -> ceil(1.65) = 2
    const down = compare(
      [
        change(
          hpa({
            maxReplicas: 20,
            scaleUp: { selectPolicy: 'Max', policies: [percent(34, 30)] },
          }),
        ),
      ],
      [
        change(
          hpa({
            maxReplicas: 20,
            scaleUp: { selectPolicy: 'Max', policies: [percent(33, 30)] },
          }),
        ),
      ],
      3,
    );
    // 3 * 34 / 100 = 1.02 -> ceil = 2
    // 3 * 33 / 100 = 0.99 -> ceil = 1
    expect(down.observations).toEqual([
      expect.objectContaining({
        code: 'allowance-reduced',
        cause: 'policy-values',
        periodSeconds: 30,
        beforeRawIncrease: 2,
        afterRawIncrease: 1,
        beforeEffectiveIncrease: 2,
        afterEffectiveIncrease: 1,
      }),
    ]);

    // Exact integer multiple: 10 * 20 / 100 = 2 (must not round up to 3)
    const exact = compare(
      [
        change(
          hpa({
            maxReplicas: 20,
            scaleUp: { selectPolicy: 'Max', policies: [percent(20, 60)] },
          }),
        ),
      ],
      [
        change(
          hpa({
            maxReplicas: 20,
            scaleUp: { selectPolicy: 'Max', policies: [pods(2, 60)] },
          }),
        ),
      ],
      10,
    );
    expect(exact.observations).toEqual([]);
  });

  it('treats reordered policies with identical values and period as unchanged', () => {
    const result = compare(
      [
        change(
          hpa({
            maxReplicas: 20,
            scaleUp: { selectPolicy: 'Max', policies: [pods(3, 60), percent(50, 60)] },
          }),
        ),
      ],
      [
        change(
          hpa({
            maxReplicas: 20,
            scaleUp: { selectPolicy: 'Max', policies: [percent(50, 60), pods(3, 60)] },
          }),
        ),
      ],
      4,
    );
    expect(result.observations).toEqual([]);
  });

  it('distinguishes maxReplicas clamping from a real policy reduction', () => {
    // Clamped only: policy unchanged, maxReplicas drops from 20 to 6 (headroom 2)
    const clampedOnly = compare(
      [change(hpa({ maxReplicas: 20, scaleUp: { selectPolicy: 'Max', policies: [pods(6)] } }))],
      [change(hpa({ maxReplicas: 6, scaleUp: { selectPolicy: 'Max', policies: [pods(6)] } }))],
      4,
    );
    expect(clampedOnly.observations).toEqual([
      expect.objectContaining({
        code: 'clamped-by-max-replicas',
        beforeRawIncrease: 6,
        afterRawIncrease: 6,
        beforeEffectiveIncrease: 6,
        afterEffectiveIncrease: 2,
        beforeClamped: false,
        afterClamped: true,
        beforeMaxReplicas: 20,
        afterMaxReplicas: 6,
      }),
    ]);

    // Policy reduced but both masked by maxReplicas headroom (headroom 2)
    const masked = compare(
      [change(hpa({ maxReplicas: 6, scaleUp: { selectPolicy: 'Max', policies: [pods(10)] } }))],
      [change(hpa({ maxReplicas: 6, scaleUp: { selectPolicy: 'Max', policies: [pods(5)] } }))],
      4,
    );
    expect(masked.observations).toEqual([
      expect.objectContaining({
        code: 'policy-reduced-while-clamped',
        cause: 'policy-values',
        beforeRawIncrease: 10,
        afterRawIncrease: 5,
        beforeEffectiveIncrease: 2,
        afterEffectiveIncrease: 2,
        beforeClamped: true,
        afterClamped: true,
      }),
    ]);

    // Clamped before, then policy drops below headroom (real effective reduction)
    const dropsBelowClamp = compare(
      [change(hpa({ maxReplicas: 10, scaleUp: { selectPolicy: 'Max', policies: [pods(10)] } }))],
      [change(hpa({ maxReplicas: 10, scaleUp: { selectPolicy: 'Max', policies: [pods(4)] } }))],
      4,
    );
    expect(dropsBelowClamp.observations).toEqual([
      expect.objectContaining({
        code: 'allowance-reduced',
        cause: 'policy-values',
        beforeRawIncrease: 10,
        afterRawIncrease: 4,
        beforeEffectiveIncrease: 6,
        afterEffectiveIncrease: 4,
        beforeClamped: true,
        afterClamped: false,
      }),
    ]);
  });

  it('handles Disabled selectPolicy cleanly', () => {
    const disabled = compare(
      [change(hpa({ maxReplicas: 20, scaleUp: { selectPolicy: 'Max', policies: [pods(4)] } }))],
      [change(hpa({ maxReplicas: 20, scaleUp: { selectPolicy: 'Disabled' } }))],
      4,
    );
    expect(disabled.observations).toEqual([
      expect.objectContaining({
        code: 'allowance-reduced',
        cause: 'disabled',
        beforeSelectPolicy: 'Max',
        afterSelectPolicy: 'Disabled',
        beforeRawIncrease: 4,
        afterRawIncrease: 0,
        beforeEffectiveIncrease: 4,
        afterEffectiveIncrease: 0,
      }),
    ]);

    const staysDisabled = compare(
      [change(hpa({ maxReplicas: 20, scaleUp: { selectPolicy: 'Disabled' } }))],
      [change(hpa({ maxReplicas: 20, scaleUp: { selectPolicy: 'Disabled' } }))],
      4,
    );
    expect(staysDisabled.observations).toEqual([]);

    const reEnabled = compare(
      [change(hpa({ maxReplicas: 20, scaleUp: { selectPolicy: 'Disabled' } }))],
      [change(hpa({ maxReplicas: 20, scaleUp: { selectPolicy: 'Max', policies: [pods(4)] } }))],
      4,
    );
    expect(reEnabled.observations).toEqual([]);
  });

  it('marks unequal periods inconclusive within a revision or across revisions', () => {
    const within = compare(
      [
        change(
          hpa({
            scaleUp: { selectPolicy: 'Max', policies: [pods(4, 30), percent(50, 60)] },
          }),
        ),
      ],
      [change(hpa({ scaleUp: { selectPolicy: 'Max', policies: [pods(2, 60)] } }))],
      4,
    );
    expect(within.observations).toEqual([
      expect.objectContaining({
        code: 'inconclusive',
        reason: 'unequal-periods',
        evidenceLevel: 'model_inferred',
      }),
    ]);

    const across = compare(
      [change(hpa({ scaleUp: { selectPolicy: 'Max', policies: [pods(4, 60)] } }))],
      [change(hpa({ scaleUp: { selectPolicy: 'Max', policies: [pods(2, 120)] } }))],
      4,
    );
    expect(across.observations).toEqual([
      expect.objectContaining({
        code: 'inconclusive',
        reason: 'unequal-periods',
      }),
    ]);
  });

  it('marks ambiguous, invalid, and changed targets appropriately', () => {
    // Two distinct HPAs in the same namespace targeting the same Deployment
    const sharedTarget = { apiVersion: 'apps/v1', kind: 'Deployment', name: 'api' };
    const ambiguous = compare(
      [
        change(hpa({ name: 'hpa-a', target: sharedTarget }), 'a.yaml'),
        change(hpa({ name: 'hpa-b', target: sharedTarget }), 'b.yaml'),
      ],
      [
        change(
          hpa({
            name: 'hpa-a',
            target: sharedTarget,
            scaleUp: { selectPolicy: 'Max', policies: [pods(1)] },
          }),
          'a.yaml',
        ),
        change(
          hpa({
            name: 'hpa-b',
            target: sharedTarget,
            scaleUp: { selectPolicy: 'Max', policies: [pods(1)] },
          }),
          'b.yaml',
        ),
      ],
      4,
    );
    expect(ambiguous.observations).toEqual([
      expect.objectContaining({ code: 'inconclusive', reason: 'ambiguous-target', name: 'hpa-a' }),
      expect.objectContaining({ code: 'inconclusive', reason: 'ambiguous-target', name: 'hpa-b' }),
    ]);

    const invalidTarget = compare([change(hpa({ target: null }))], [change(hpa())], 4);
    expect(invalidTarget.observations).toEqual([
      expect.objectContaining({ code: 'inconclusive', reason: 'invalid-target' }),
    ]);

    const changedTarget = compare(
      [change(hpa({ target: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'api-v1' } }))],
      [change(hpa({ target: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'api-v2' } }))],
      4,
    );
    expect(changedTarget.observations).toEqual([
      expect.objectContaining({ code: 'target-changed' }),
    ]);
  });

  it('marks missing behavior, selectPolicy, policies, maxReplicas, and duplicates inconclusive', () => {
    expect(compare([change(hpa({ behavior: null }))], [change(hpa())], 4).observations).toEqual([
      expect.objectContaining({ code: 'inconclusive', reason: 'missing-scale-up-behavior' }),
    ]);

    expect(
      compare([change(hpa({ scaleUp: { policies: [pods(4)] } }))], [change(hpa())], 4).observations,
    ).toEqual([expect.objectContaining({ code: 'inconclusive', reason: 'missing-select-policy' })]);

    expect(
      compare(
        [change(hpa({ scaleUp: { selectPolicy: 'Auto', policies: [pods(4)] } }))],
        [change(hpa())],
        4,
      ).observations,
    ).toEqual([expect.objectContaining({ code: 'inconclusive', reason: 'invalid-select-policy' })]);

    expect(
      compare([change(hpa({ scaleUp: { selectPolicy: 'Max', policies: [] } }))], [change(hpa())], 4)
        .observations,
    ).toEqual([expect.objectContaining({ code: 'inconclusive', reason: 'missing-policies' })]);

    expect(
      compare([change(hpa({ maxReplicas: undefined }))], [change(hpa())], 4).observations,
    ).toEqual([expect.objectContaining({ code: 'inconclusive', reason: 'max-omitted' })]);

    expect(compare([change(hpa({ maxReplicas: 0 }))], [change(hpa())], 4).observations).toEqual([
      expect.objectContaining({ code: 'inconclusive', reason: 'invalid-max' }),
    ]);

    expect(
      compare(
        [change(hpa({ scaleUp: { selectPolicy: 'Max', policies: [pods(0)] } }))],
        [change(hpa())],
        4,
      ).observations,
    ).toEqual([expect.objectContaining({ code: 'inconclusive', reason: 'invalid-policy' })]);

    expect(
      compare([change(hpa())], [change(hpa(), 'a.yaml'), change(hpa(), 'b.yaml')], 4).observations,
    ).toEqual([expect.objectContaining({ code: 'inconclusive', reason: 'duplicate-object' })]);

    expect(compare([], [change(hpa({ namespace: '  ' }))], 4).observations).toEqual([
      expect.objectContaining({ code: 'inconclusive', reason: 'missing-identity' }),
    ]);
  });

  it('rejects malformed inputs, missing assumption flag, and invalid currentReplicas', () => {
    expect(() =>
      compareHpaScalingPolicyDrift({
        base: { sha: BASE_SHA, changes: [] },
        head: { sha: HEAD_SHA, changes: [] },
        currentReplicas: 4,
        assumeNoRecentScaleEvents: false as unknown as true,
      }),
    ).toThrow('invalid HPA scaling policy drift input');

    expect(() =>
      compareHpaScalingPolicyDrift({
        base: { sha: BASE_SHA, changes: [] },
        head: { sha: HEAD_SHA, changes: [] },
        currentReplicas: 0,
        assumeNoRecentScaleEvents: true,
      }),
    ).toThrow('invalid HPA scaling policy drift input');

    expect(() =>
      compareHpaScalingPolicyDrift({
        base: { sha: 'bad', changes: [] },
        head: { sha: HEAD_SHA, changes: [] },
        currentReplicas: 4,
        assumeNoRecentScaleEvents: true,
      }),
    ).toThrow('invalid HPA scaling policy drift input');

    expect(() =>
      compare(
        Array.from({ length: 101 }, (_, i) => change(hpa({ name: `h-${i}` }), `f${i}.yaml`)),
        [],
      ),
    ).toThrow('invalid HPA scaling policy drift input');
  });

  it('ignores non-retained HPAs and non-autoscaling/v2 objects without mutating inputs', () => {
    const base = [
      change(hpa({ apiVersion: 'autoscaling/v1', name: 'old' })),
      change(hpa({ name: 'removed' })),
    ];
    const head = [
      change(hpa({ apiVersion: 'autoscaling/v1', name: 'old' })),
      change(hpa({ name: 'added' })),
    ];
    const snapshot = structuredClone({ base, head });
    const result = compare(base, head, 4);

    expect(result.observations).toEqual([]);
    expect({ base, head }).toEqual(snapshot);
  });

  it('uses BigInt-safe arithmetic for large Percent values without overflow', () => {
    const result = compare(
      [
        change(
          hpa({
            maxReplicas: 2000,
            scaleUp: { selectPolicy: 'Max', policies: [percent(1000000, 60)] },
          }),
        ),
      ],
      [
        change(
          hpa({
            maxReplicas: 2000,
            scaleUp: { selectPolicy: 'Max', policies: [pods(100, 60)] },
          }),
        ),
      ],
      1000,
    );
    expect(result.observations).toEqual([
      expect.objectContaining({
        code: 'allowance-reduced',
        cause: 'policy-values',
        beforeEffectiveIncrease: 1000,
        afterEffectiveIncrease: 100,
        beforeClamped: true,
        afterClamped: false,
      }),
    ]);
  });
});
