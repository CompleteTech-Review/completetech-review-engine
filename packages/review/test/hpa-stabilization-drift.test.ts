import { describe, expect, it } from 'vitest';
import { compareHpaStabilizationDrift } from '../src/hpa-stabilization-drift.js';

const baseSha = 'a'.repeat(40);
const headSha = 'b'.repeat(40);
const hpa = (
  name: string,
  options: {
    namespace?: string;
    target?: { apiVersion?: string; kind?: string; name?: string };
    behavior?: unknown;
  } = {},
) => ({
  apiVersion: 'autoscaling/v2',
  kind: 'HorizontalPodAutoscaler',
  metadata: { name, namespace: options.namespace ?? 'default' },
  spec: {
    scaleTargetRef: options.target ?? { apiVersion: 'apps/v1', kind: 'Deployment', name },
    ...(options.behavior === undefined ? {} : { behavior: options.behavior }),
  },
});
const behavior = (scaleUp?: unknown, scaleDown?: unknown) => ({
  ...(scaleUp === undefined ? {} : { scaleUp }),
  ...(scaleDown === undefined ? {} : { scaleDown }),
});
const rules = (stabilizationWindowSeconds: number) => ({ stabilizationWindowSeconds });
const compare = (before: unknown[], after: unknown[]) =>
  compareHpaStabilizationDrift({
    baseHeadSha: baseSha,
    headSha,
    base: before.map((manifest) => ({ file: 'old/hpa.yaml', manifest })),
    head: after.map((manifest) => ({ file: 'new/hpa.yaml', line: 12, manifest })),
  });

describe('offline HPA stabilization drift comparison', () => {
  it('reports reduced scaleDown and increased scaleUp windows with current locations', () => {
    const result = compare(
      [hpa('api', { behavior: behavior(rules(0), rules(3600)) })],
      [hpa('api', { behavior: behavior(rules(3600), rules(0)) })],
    );
    expect(result.observations).toEqual([
      expect.objectContaining({
        code: 'increased-scale-up-delay',
        direction: 'scaleUp',
        oldSeconds: 0,
        newSeconds: 3600,
        file: 'new/hpa.yaml',
        line: 12,
        headSha,
        evidenceLevel: 'model_inferred',
      }),
      expect.objectContaining({
        code: 'reduced-scale-down-stabilization',
        direction: 'scaleDown',
        oldSeconds: 3600,
        newSeconds: 0,
      }),
    ]);
  });

  it('ignores opposite changes and equal explicit values', () => {
    expect(
      compare(
        [hpa('api', { behavior: behavior(rules(3600), rules(0)) })],
        [hpa('api', { behavior: behavior(rules(0), rules(3600)) })],
      ).observations,
    ).toEqual([]);
    expect(
      compare(
        [hpa('api', { behavior: behavior(rules(60), rules(60)) })],
        [hpa('api', { behavior: behavior(rules(60), rules(60)) })],
      ).observations,
    ).toEqual([]);
  });

  it('marks missing, invalid, disabled, or malformed identity input indeterminate', () => {
    const cases = [
      [behavior(), behavior(rules(30))],
      [behavior(rules(30)), behavior()],
      [behavior({ selectPolicy: 'Disabled' }), behavior(rules(30))],
      [behavior(rules(4000)), behavior(rules(30))],
    ];
    for (const [oldBehavior, newBehavior] of cases) {
      expect(
        compare([hpa('api', { behavior: oldBehavior })], [hpa('api', { behavior: newBehavior })])
          .observations,
      ).toMatchObject([{ code: 'comparison-indeterminate', reason: expect.any(String) }]);
    }
  });

  it('marks duplicate identities and target replacement indeterminate', () => {
    const previous = hpa('api', { behavior: behavior(undefined, rules(300)) });
    const current = hpa('api', { behavior: behavior(undefined, rules(60)) });
    expect(compare([previous, previous], [current]).observations).toMatchObject([
      { code: 'comparison-indeterminate', reason: 'duplicate-identity' },
    ]);
    expect(
      compare(
        [previous],
        [
          hpa('api', {
            target: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'other' },
            behavior: behavior(undefined, rules(60)),
          }),
        ],
      ).observations,
    ).toMatchObject([{ code: 'comparison-indeterminate', reason: 'target-replaced' }]);
  });

  it('does not compare added, removed, or unrelated objects', () => {
    expect(
      compare([], [hpa('new', { behavior: behavior(undefined, rules(0)) })]).observations,
    ).toEqual([]);
    expect(compare([hpa('gone')], []).observations).toEqual([]);
    expect(
      compare(
        [{ apiVersion: 'v1', kind: 'Service', metadata: { name: 'api' } }],
        [{ apiVersion: 'v1', kind: 'Service', metadata: { name: 'api' } }],
      ).observations,
    ).toEqual([]);
  });

  it('bounds both revision inputs and validates revision identifiers and locations', () => {
    expect(() =>
      compareHpaStabilizationDrift({ baseHeadSha: 'bad', headSha, base: [], head: [] }),
    ).toThrow();
    expect(() =>
      compareHpaStabilizationDrift({
        baseHeadSha: baseSha,
        headSha,
        base: Array.from({ length: 101 }, () => ({ file: 'a', manifest: {} })),
        head: [],
      }),
    ).toThrow();
  });
});
