import { describe, expect, it } from 'vitest';
import {
  compareHpaRolloutMinimumReadyFit,
  HPA_ROLLOUT_MINIMUM_READY_FIT_VERSION,
  type CompareHpaRolloutMinimumReadyFitInput,
  type HpaRolloutAutoscaler,
  type HpaRolloutDeploymentStrategy,
  type HpaRolloutMinimumReadyRequirement,
  type HpaRolloutSnapshot,
  type HpaRolloutWorkload,
} from '../src/hpa-rollout-minimum-ready-fit.js';

const BASE_SHA = '1111111111111111111111111111111111111111';
const HEAD_SHA = '2222222222222222222222222222222222222222';

const rolling = (
  maxUnavailable: number | string | null | undefined,
  maxSurge?: number | string | null,
): HpaRolloutDeploymentStrategy => ({
  type: 'RollingUpdate',
  rollingUpdate: {
    ...(maxUnavailable !== undefined ? { maxUnavailable } : {}),
    ...(maxSurge !== undefined ? { maxSurge } : {}),
  },
});

const deployment = (
  name: string,
  strategy: HpaRolloutDeploymentStrategy | null | undefined = rolling(1, '25%'),
  overrides: Partial<HpaRolloutWorkload> = {},
): HpaRolloutWorkload => ({
  namespace: 'prod',
  kind: 'Deployment',
  name,
  strategy,
  file: `deploy/${name}.yaml`,
  line: 14,
  ...overrides,
});

const hpa = (
  targetName: string,
  minReplicas: number | null | undefined = 4,
  overrides: Partial<HpaRolloutAutoscaler> = {},
): HpaRolloutAutoscaler => ({
  namespace: 'prod',
  name: `${targetName}-hpa`,
  target: { kind: 'Deployment', name: targetName },
  minReplicas,
  file: `deploy/${targetName}-hpa.yaml`,
  line: 7,
  ...overrides,
});

const requirement = (
  name: string,
  minimumAvailableReplicas: number | null | undefined = 3,
  overrides: Partial<HpaRolloutMinimumReadyRequirement> = {},
): HpaRolloutMinimumReadyRequirement => ({
  namespace: 'prod',
  kind: 'Deployment',
  name,
  minimumAvailableReplicas,
  file: 'slo/availability.yaml',
  line: 5,
  ...overrides,
});

const snapshot = (
  sha: string,
  workloads: readonly HpaRolloutWorkload[],
  hpas: readonly HpaRolloutAutoscaler[],
  complete = true,
): HpaRolloutSnapshot => ({
  sha,
  complete,
  workloads,
  hpas,
});

const compare = (
  baseWorkloads: readonly HpaRolloutWorkload[],
  baseHpas: readonly HpaRolloutAutoscaler[],
  headWorkloads: readonly HpaRolloutWorkload[],
  headHpas: readonly HpaRolloutAutoscaler[],
  requirements: readonly HpaRolloutMinimumReadyRequirement[] = [requirement('api', 3)],
  options: { baseComplete?: boolean; headComplete?: boolean } = {},
) =>
  compareHpaRolloutMinimumReadyFit({
    requirements,
    base: snapshot(BASE_SHA, baseWorkloads, baseHpas, options.baseComplete ?? true),
    head: snapshot(HEAD_SHA, headWorkloads, headHpas, options.headComplete ?? true),
  });

describe('compareHpaRolloutMinimumReadyFit', () => {
  it('identifies a newly insufficient combination after an HPA scale minimum reduction', () => {
    const result = compare(
      [deployment('api', rolling(1, 1))],
      [hpa('api', 4)],
      [deployment('api', rolling(1, 1), { file: 'deploy/api-head.yaml', line: 20 })],
      [hpa('api', 3, { file: 'deploy/api-hpa-head.yaml', line: 9 })],
      [requirement('api', 3)],
    );

    expect(result.validatorVersion).toBe(HPA_ROLLOUT_MINIMUM_READY_FIT_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.baseSha).toBe(BASE_SHA);
    expect(result.headSha).toBe(HEAD_SHA);
    expect(result.status).toBe('newly-insufficient');
    expect(result.inconclusive).toEqual([]);
    expect(result.findings).toEqual([
      expect.objectContaining({
        code: 'newly-insufficient-minimum-ready',
        workload: {
          namespace: 'prod',
          kind: 'Deployment',
          name: 'api',
          file: 'deploy/api-head.yaml',
          line: 20,
        },
        autoscaler: {
          namespace: 'prod',
          name: 'api-hpa',
          file: 'deploy/api-hpa-head.yaml',
          line: 9,
        },
        requiredMinimumAvailable: 3,
        requirementLocation: { file: 'slo/availability.yaml', line: 5 },
        before: {
          minReplicas: 4,
          maxUnavailable: 1,
          effectiveMaxUnavailable: 1,
          minimumAvailableReplicas: 3,
          workloadLocation: { file: 'deploy/api.yaml', line: 14 },
          autoscalerName: 'api-hpa',
          autoscalerLocation: { file: 'deploy/api-hpa.yaml', line: 7 },
        },
        after: {
          minReplicas: 3,
          maxUnavailable: 1,
          effectiveMaxUnavailable: 1,
          minimumAvailableReplicas: 2,
          workloadLocation: { file: 'deploy/api-head.yaml', line: 20 },
          autoscalerName: 'api-hpa',
          autoscalerLocation: { file: 'deploy/api-hpa-head.yaml', line: 9 },
        },
        deficit: 1,
        baseSha: BASE_SHA,
        headSha: HEAD_SHA,
        evidenceLevel: 'model_inferred',
      }),
    ]);

    const explanation = result.findings[0]!.explanation;
    expect(explanation).toMatch(/does not assert actual downtime/i);
    expect(explanation).not.toMatch(/outage occurred|will go down|live cluster/i);
    expect(result.limitations.length).toBeGreaterThan(0);
  });

  it('uses Kubernetes floor rounding for percentage maxUnavailable near a boundary', () => {
    // At minReplicas = 3: floor(3 * 33 / 100) = 0 -> 3 available; floor(3 * 34 / 100) = 1 -> 2 available.
    const crossesBoundary = compare(
      [deployment('api', rolling('33%', '25%'))],
      [hpa('api', 3)],
      [deployment('api', rolling('34%', '25%'))],
      [hpa('api', 3)],
      [requirement('api', 3)],
    );
    expect(crossesBoundary.status).toBe('newly-insufficient');
    expect(crossesBoundary.findings).toEqual([
      expect.objectContaining({
        before: expect.objectContaining({
          minReplicas: 3,
          maxUnavailable: '33%',
          effectiveMaxUnavailable: 0,
          minimumAvailableReplicas: 3,
        }),
        after: expect.objectContaining({
          minReplicas: 3,
          maxUnavailable: '34%',
          effectiveMaxUnavailable: 1,
          minimumAvailableReplicas: 2,
        }),
        deficit: 1,
      }),
    ]);

    // At minReplicas = 4 -> 3 with 25%: floor(4*25/100)=1 (3 ready) vs floor(3*25/100)=0 (3 ready).
    const staysSufficientViaFloor = compare(
      [deployment('api', rolling('25%'))],
      [hpa('api', 4)],
      [deployment('api', rolling('25%'))],
      [hpa('api', 3)],
      [requirement('api', 3)],
    );
    expect(staysSufficientViaFloor.status).toBe('no-new-deficit');
    expect(staysSufficientViaFloor.findings).toEqual([]);
    expect(staysSufficientViaFloor.inconclusive).toEqual([]);

    // At minReplicas = 4: 24% -> floor(0.96) = 0 (4 ready), 25% -> floor(1.00) = 1 (3 ready).
    const exactQuarterBoundary = compare(
      [deployment('api', rolling('24%'))],
      [hpa('api', 4)],
      [deployment('api', rolling('25%'))],
      [hpa('api', 4)],
      [requirement('api', 4)],
    );
    expect(exactQuarterBoundary.status).toBe('newly-insufficient');
    expect(exactQuarterBoundary.findings[0]).toMatchObject({
      before: { effectiveMaxUnavailable: 0, minimumAvailableReplicas: 4 },
      after: { effectiveMaxUnavailable: 1, minimumAvailableReplicas: 3 },
      deficit: 1,
    });
  });

  it('keeps rollout lower bound independent of unchanged or modified maxSurge', () => {
    // Large unchanged maxSurge does not offset a maxUnavailable / minReplicas deficit.
    const unchangedHighSurge = compare(
      [deployment('api', rolling(1, '100%'))],
      [hpa('api', 4)],
      [deployment('api', rolling(2, '100%'))],
      [hpa('api', 4)],
      [requirement('api', 3)],
    );
    expect(unchangedHighSurge.status).toBe('newly-insufficient');
    expect(unchangedHighSurge.findings).toHaveLength(1);
    expect(unchangedHighSurge.findings[0]).toMatchObject({
      before: { effectiveMaxUnavailable: 1, minimumAvailableReplicas: 3 },
      after: { effectiveMaxUnavailable: 2, minimumAvailableReplicas: 2 },
      deficit: 1,
    });

    // Changing only maxSurge while keeping minReplicas and maxUnavailable unchanged creates no finding.
    const surgeOnlyChange = compare(
      [deployment('api', rolling(1, 2))],
      [hpa('api', 4)],
      [deployment('api', rolling(1, 0))],
      [hpa('api', 4)],
      [requirement('api', 3)],
    );
    expect(surgeOnlyChange.status).toBe('no-new-deficit');
    expect(surgeOnlyChange.findings).toEqual([]);
    expect(surgeOnlyChange.inconclusive).toEqual([]);
  });

  it('treats equivalent integer and percentage maxUnavailable literals as identical bounds', () => {
    // Sufficient in both: 25% of 4 === 1 (minimum available 3 >= 3).
    const equivalentSufficient = compare(
      [deployment('api', rolling('25%'))],
      [hpa('api', 4)],
      [deployment('api', rolling(1))],
      [hpa('api', 4)],
      [requirement('api', 3)],
    );
    expect(equivalentSufficient.status).toBe('no-new-deficit');
    expect(equivalentSufficient.findings).toEqual([]);
    expect(equivalentSufficient.inconclusive).toEqual([]);

    // Already insufficient in base and equivalent in head: 1 === 25% of 4 (3 < 4), NOT newly insufficient.
    const equivalentPreexistingDeficit = compare(
      [deployment('api', rolling(1))],
      [hpa('api', 4)],
      [deployment('api', rolling('25%'))],
      [hpa('api', 4)],
      [requirement('api', 4)],
    );
    expect(equivalentPreexistingDeficit.status).toBe('no-new-deficit');
    expect(equivalentPreexistingDeficit.findings).toEqual([]);
    expect(equivalentPreexistingDeficit.inconclusive).toEqual([]);

    // 0% and 0 are equivalent.
    const equivalentZero = compare(
      [deployment('api', rolling('0%'))],
      [hpa('api', 3)],
      [deployment('api', rolling(0))],
      [hpa('api', 3)],
      [requirement('api', 3)],
    );
    expect(equivalentZero.status).toBe('no-new-deficit');
    expect(equivalentZero.findings).toEqual([]);

    // Integer maxUnavailable exceeding minReplicas clamps at minReplicas (same as 100%).
    const clampedVsHundredPercent = compare(
      [deployment('api', rolling(10))],
      [hpa('api', 3)],
      [deployment('api', rolling('100%'))],
      [hpa('api', 3)],
      [requirement('api', 1)],
    );
    expect(clampedVsHundredPercent.status).toBe('no-new-deficit');
    expect(clampedVsHundredPercent.findings).toEqual([]);

    // Explicit minReplicas reduction to 0 produces 0 minimum available replicas.
    const scaleToZero = compare(
      [deployment('api', rolling(1))],
      [hpa('api', 2)],
      [deployment('api', rolling(1))],
      [hpa('api', 0)],
      [requirement('api', 1)],
    );
    expect(scaleToZero.status).toBe('newly-insufficient');
    expect(scaleToZero.findings[0]).toMatchObject({
      before: { minReplicas: 2, effectiveMaxUnavailable: 1, minimumAvailableReplicas: 1 },
      after: { minReplicas: 0, effectiveMaxUnavailable: 0, minimumAvailableReplicas: 0 },
      deficit: 1,
    });

    // Clamping integer maxUnavailable above minReplicas yields 0 minimum available (not negative).
    const clampedDeficit = compare(
      [deployment('api', rolling(0))],
      [hpa('api', 2)],
      [deployment('api', rolling(5))],
      [hpa('api', 2)],
      [requirement('api', 2)],
    );
    expect(clampedDeficit.status).toBe('newly-insufficient');
    expect(clampedDeficit.findings[0]).toMatchObject({
      after: { effectiveMaxUnavailable: 2, minimumAvailableReplicas: 0 },
      deficit: 2,
    });
  });

  it('resolves exact namespace, kind, and target name without cross-matching', () => {
    // Different namespace: HPA in staging must not link to Deployment in prod.
    const namespaceMismatch = compare(
      [deployment('api', rolling(1), { namespace: 'prod' })],
      [hpa('api', 4, { namespace: 'staging' })],
      [deployment('api', rolling(1), { namespace: 'prod' })],
      [hpa('api', 2, { namespace: 'staging' })],
      [requirement('api', 3, { namespace: 'prod' })],
    );
    expect(namespaceMismatch.status).toBe('inconclusive');
    expect(namespaceMismatch.findings).toEqual([]);
    expect(namespaceMismatch.inconclusive).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          reason: 'unresolved-controller',
          target: { namespace: 'prod', kind: 'Deployment', name: 'api' },
        }),
        expect.objectContaining({
          reason: 'missing-requirement',
          target: { namespace: 'staging', kind: 'Deployment', name: 'api' },
        }),
      ]),
    );

    // Different kind: HPA targeting StatefulSet must not match Deployment of same name.
    const kindMismatch = compare(
      [deployment('api', rolling(1))],
      [hpa('api', 4, { target: { kind: 'StatefulSet', name: 'api' } })],
      [deployment('api', rolling(1))],
      [hpa('api', 1, { target: { kind: 'StatefulSet', name: 'api' } })],
      [requirement('api', 3)],
    );
    expect(kindMismatch.status).toBe('inconclusive');
    expect(kindMismatch.findings).toEqual([]);
    expect(kindMismatch.inconclusive).toEqual([
      expect.objectContaining({
        reason: 'unresolved-controller',
        target: { namespace: 'prod', kind: 'Deployment', name: 'api' },
      }),
    ]);

    // Different target name (including case sensitivity): must not match.
    const nameMismatch = compare(
      [deployment('api', rolling(1))],
      [hpa('Api', 4, { name: 'api-hpa', target: { kind: 'Deployment', name: 'Api' } })],
      [deployment('api', rolling(1))],
      [hpa('Api', 1, { name: 'api-hpa', target: { kind: 'Deployment', name: 'Api' } })],
      [requirement('api', 3)],
    );
    expect(nameMismatch.status).toBe('inconclusive');
    expect(nameMismatch.findings).toEqual([]);
    expect(nameMismatch.inconclusive).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          reason: 'unresolved-controller',
          target: { namespace: 'prod', kind: 'Deployment', name: 'api' },
        }),
        expect.objectContaining({
          reason: 'missing-requirement',
          target: { namespace: 'prod', kind: 'Deployment', name: 'Api' },
        }),
      ]),
    );
  });

  it('marks duplicate controllers and duplicate workloads inconclusive without emitting findings', () => {
    const duplicateControllers = compare(
      [deployment('api', rolling(1))],
      [hpa('api', 4)],
      [deployment('api', rolling(1))],
      [
        hpa('api', 2, { name: 'api-hpa-a', file: 'deploy/hpa-a.yaml', line: 3 }),
        hpa('api', 2, { name: 'api-hpa-b', file: 'deploy/hpa-b.yaml', line: 9 }),
      ],
      [requirement('api', 3)],
    );
    expect(duplicateControllers.status).toBe('inconclusive');
    expect(duplicateControllers.findings).toEqual([]);
    expect(duplicateControllers.inconclusive).toEqual([
      expect.objectContaining({
        reason: 'duplicate-controller',
        side: 'head',
        target: { namespace: 'prod', kind: 'Deployment', name: 'api' },
        locations: [
          { file: 'deploy/hpa-a.yaml', line: 3 },
          { file: 'deploy/hpa-b.yaml', line: 9 },
        ],
        evidenceLevel: 'model_inferred',
      }),
    ]);

    const duplicateHpaIdentity = compare(
      [deployment('api', rolling(1))],
      [hpa('api', 4)],
      [deployment('api', rolling(1)), deployment('worker', rolling(1))],
      [
        hpa('api', 2, { name: 'shared-hpa', file: 'deploy/hpa-1.yaml', line: 2 }),
        hpa('worker', 2, { name: 'shared-hpa', file: 'deploy/hpa-2.yaml', line: 6 }),
      ],
      [requirement('api', 3), requirement('worker', 3)],
    );
    expect(duplicateHpaIdentity.status).toBe('inconclusive');
    expect(duplicateHpaIdentity.findings).toEqual([]);
    expect(duplicateHpaIdentity.inconclusive).toEqual([
      expect.objectContaining({
        reason: 'duplicate-controller',
        side: 'head',
        target: { namespace: 'prod', kind: 'Deployment', name: 'api' },
      }),
      expect.objectContaining({
        reason: 'duplicate-controller',
        side: 'head',
        target: { namespace: 'prod', kind: 'Deployment', name: 'worker' },
      }),
    ]);

    const duplicateWorkload = compare(
      [
        deployment('api', rolling(1), { file: 'deploy/a.yaml', line: 1 }),
        deployment('api', rolling(1), { file: 'deploy/b.yaml', line: 2 }),
      ],
      [hpa('api', 4)],
      [deployment('api', rolling(1))],
      [hpa('api', 2)],
      [requirement('api', 3)],
    );
    expect(duplicateWorkload.status).toBe('inconclusive');
    expect(duplicateWorkload.findings).toEqual([]);
    expect(duplicateWorkload.inconclusive).toEqual([
      expect.objectContaining({
        reason: 'duplicate-workload',
        side: 'base',
        target: { namespace: 'prod', kind: 'Deployment', name: 'api' },
      }),
    ]);
  });

  it('marks unknown, non-rolling, omitted, and invalid strategies inconclusive without guessing defaults', () => {
    const recreateStrategy = compare(
      [deployment('api', rolling(1))],
      [hpa('api', 4)],
      [deployment('api', { type: 'Recreate' })],
      [hpa('api', 4)],
      [requirement('api', 3)],
    );
    expect(recreateStrategy.status).toBe('inconclusive');
    expect(recreateStrategy.findings).toEqual([]);
    expect(recreateStrategy.inconclusive).toEqual([
      expect.objectContaining({ reason: 'unknown-strategy', side: 'head' }),
    ]);

    const customStrategy = compare(
      [deployment('api', { type: 'BlueGreen' })],
      [hpa('api', 4)],
      [deployment('api', rolling(1))],
      [hpa('api', 2)],
      [requirement('api', 3)],
    );
    expect(customStrategy.status).toBe('inconclusive');
    expect(customStrategy.findings).toEqual([]);
    expect(customStrategy.inconclusive).toEqual([
      expect.objectContaining({ reason: 'unknown-strategy', side: 'base' }),
    ]);

    const omittedStrategy = compare(
      [{ namespace: 'prod', kind: 'Deployment', name: 'api', file: 'deploy/api.yaml', line: 14 }],
      [hpa('api', 4)],
      [deployment('api', rolling(1))],
      [hpa('api', 2)],
      [requirement('api', 3)],
    );
    expect(omittedStrategy.status).toBe('inconclusive');
    expect(omittedStrategy.inconclusive).toEqual([
      expect.objectContaining({ reason: 'unknown-strategy', side: 'base' }),
    ]);

    const missingMaxUnavailable = compare(
      [deployment('api', rolling(undefined, '25%'))],
      [hpa('api', 4)],
      [deployment('api', rolling(1))],
      [hpa('api', 2)],
      [requirement('api', 3)],
    );
    expect(missingMaxUnavailable.status).toBe('inconclusive');
    expect(missingMaxUnavailable.inconclusive).toEqual([
      expect.objectContaining({ reason: 'missing-max-unavailable', side: 'base' }),
    ]);

    for (const badValue of ['12.5%', '101%', '-5%', '1', ' 25% ', '', -1, 1.5, 2147483648]) {
      const invalidMaxUnavailable = compare(
        [deployment('api', rolling(1))],
        [hpa('api', 4)],
        [deployment('api', rolling(badValue))],
        [hpa('api', 2)],
        [requirement('api', 3)],
      );
      expect(invalidMaxUnavailable.status).toBe('inconclusive');
      expect(invalidMaxUnavailable.findings).toEqual([]);
      expect(invalidMaxUnavailable.inconclusive).toEqual([
        expect.objectContaining({ reason: 'invalid-max-unavailable', side: 'head' }),
      ]);
    }
  });

  it('marks missing requirements, missing minReplicas, unsupported kinds, and incomplete snapshots inconclusive', () => {
    // Missing requirement entirely for an HPA-managed Deployment.
    const omittedRequirement = compare(
      [deployment('api', rolling(1))],
      [hpa('api', 4)],
      [deployment('api', rolling(1))],
      [hpa('api', 1)],
      [],
    );
    expect(omittedRequirement.status).toBe('inconclusive');
    expect(omittedRequirement.findings).toEqual([]);
    expect(omittedRequirement.inconclusive).toEqual([
      expect.objectContaining({
        reason: 'missing-requirement',
        target: { namespace: 'prod', kind: 'Deployment', name: 'api' },
        evidenceLevel: 'model_inferred',
      }),
    ]);

    // Requirement record present with omitted or null minimumAvailableReplicas.
    const nullRequirement = compare(
      [deployment('api', rolling(1))],
      [hpa('api', 4)],
      [deployment('api', rolling(1))],
      [hpa('api', 1)],
      [
        {
          namespace: 'prod',
          kind: 'Deployment',
          name: 'api',
          file: 'slo/availability.yaml',
          line: 5,
        },
      ],
    );
    expect(nullRequirement.status).toBe('inconclusive');
    expect(nullRequirement.findings).toEqual([]);
    expect(nullRequirement.inconclusive).toEqual([
      expect.objectContaining({
        reason: 'missing-requirement',
        target: { namespace: 'prod', kind: 'Deployment', name: 'api' },
      }),
    ]);

    // Omitted minReplicas is never defaulted to 1.
    const missingMinReplicas = compare(
      [deployment('api', rolling(1))],
      [
        {
          namespace: 'prod',
          name: 'api-hpa',
          target: { kind: 'Deployment', name: 'api' },
          file: 'deploy/api-hpa.yaml',
          line: 7,
        },
      ],
      [deployment('api', rolling(1))],
      [hpa('api', 2)],
      [requirement('api', 2)],
    );
    expect(missingMinReplicas.status).toBe('inconclusive');
    expect(missingMinReplicas.findings).toEqual([]);
    expect(missingMinReplicas.inconclusive).toEqual([
      expect.objectContaining({ reason: 'missing-min-replicas', side: 'base' }),
    ]);

    // Invalid minReplicas.
    const invalidMinReplicas = compare(
      [deployment('api', rolling(1))],
      [hpa('api', 4)],
      [deployment('api', rolling(1))],
      [hpa('api', -1)],
      [requirement('api', 2)],
    );
    expect(invalidMinReplicas.status).toBe('inconclusive');
    expect(invalidMinReplicas.inconclusive).toEqual([
      expect.objectContaining({ reason: 'invalid-min-replicas', side: 'head' }),
    ]);

    // Unsupported workload kind in requirement.
    const unsupportedKind = compare(
      [],
      [],
      [],
      [],
      [requirement('db', 2, { kind: 'StatefulSet' })],
    );
    expect(unsupportedKind.status).toBe('inconclusive');
    expect(unsupportedKind.inconclusive).toEqual([
      expect.objectContaining({
        reason: 'unsupported-workload-kind',
        target: { namespace: 'prod', kind: 'StatefulSet', name: 'db' },
      }),
    ]);

    // Incomplete snapshot suppresses findings.
    const incompleteHead = compare(
      [deployment('api', rolling(1))],
      [hpa('api', 4)],
      [deployment('api', rolling(1))],
      [hpa('api', 1)],
      [requirement('api', 3)],
      { headComplete: false },
    );
    expect(incompleteHead.status).toBe('inconclusive');
    expect(incompleteHead.findings).toEqual([]);
    expect(incompleteHead.inconclusive).toEqual([
      expect.objectContaining({ reason: 'incomplete-snapshot', side: 'head' }),
    ]);
  });

  it('rejects malformed or oversized inputs without mutating caller data and orders output deterministically', () => {
    const validInput: CompareHpaRolloutMinimumReadyFitInput = {
      requirements: [
        requirement('z-svc', 3, { namespace: 'team-b' }),
        requirement('a-svc', 3, { namespace: 'team-a' }),
      ],
      base: snapshot(
        BASE_SHA,
        [
          deployment('z-svc', rolling(1), { namespace: 'team-b' }),
          deployment('a-svc', rolling(1), { namespace: 'team-a' }),
        ],
        [hpa('z-svc', 4, { namespace: 'team-b' }), hpa('a-svc', 4, { namespace: 'team-a' })],
      ),
      head: snapshot(
        HEAD_SHA,
        [
          deployment('z-svc', rolling(1), { namespace: 'team-b' }),
          deployment('a-svc', rolling(1), { namespace: 'team-a' }),
        ],
        [hpa('z-svc', 2, { namespace: 'team-b' }), hpa('a-svc', 2, { namespace: 'team-a' })],
      ),
    };
    const frozenCopy = structuredClone(validInput);
    const first = compareHpaRolloutMinimumReadyFit(validInput);
    const second = compareHpaRolloutMinimumReadyFit(validInput);

    expect(second).toEqual(first);
    expect(validInput).toEqual(frozenCopy);
    expect(first.findings.map((f) => `${f.workload.namespace}/${f.workload.name}`)).toEqual([
      'team-a/a-svc',
      'team-b/z-svc',
    ]);

    // Invalid SHA
    expect(() =>
      compareHpaRolloutMinimumReadyFit({
        ...validInput,
        base: { ...validInput.base, sha: 'not-a-sha' },
      }),
    ).toThrow('invalid HPA rollout minimum ready fit input');

    // Duplicate requirement identity
    expect(() =>
      compareHpaRolloutMinimumReadyFit({
        ...validInput,
        requirements: [requirement('api', 2), requirement('api', 3)],
      }),
    ).toThrow('invalid HPA rollout minimum ready fit input');

    // Invalid requirement value
    expect(() =>
      compareHpaRolloutMinimumReadyFit({
        ...validInput,
        requirements: [requirement('api', -1)],
      }),
    ).toThrow('invalid HPA rollout minimum ready fit input');

    // Requirement line without file
    expect(() =>
      compareHpaRolloutMinimumReadyFit({
        ...validInput,
        requirements: [
          {
            namespace: 'prod',
            kind: 'Deployment',
            name: 'api',
            minimumAvailableReplicas: 2,
            line: 3,
          },
        ],
      }),
    ).toThrow('invalid HPA rollout minimum ready fit input');

    // Oversized list (> 100 entries)
    expect(() =>
      compareHpaRolloutMinimumReadyFit({
        ...validInput,
        requirements: Array.from({ length: 101 }, (_, i) => requirement(`svc-${i}`, 1)),
      }),
    ).toThrow('invalid HPA rollout minimum ready fit input');

    // Invalid file / line on workload
    expect(() =>
      compare([deployment('api', rolling(1), { file: '   ' })], [hpa('api', 4)], [], [], []),
    ).toThrow('invalid HPA rollout minimum ready fit input');
    expect(() =>
      compare([deployment('api', rolling(1), { line: 0 })], [hpa('api', 4)], [], [], []),
    ).toThrow('invalid HPA rollout minimum ready fit input');

    // Non-object root or sparse array
    expect(() =>
      compareHpaRolloutMinimumReadyFit(null as unknown as CompareHpaRolloutMinimumReadyFitInput),
    ).toThrow('invalid HPA rollout minimum ready fit input');
    const sparse = new Array<HpaRolloutMinimumReadyRequirement>(1);
    expect(() => compareHpaRolloutMinimumReadyFit({ ...validInput, requirements: sparse })).toThrow(
      'invalid HPA rollout minimum ready fit input',
    );
  });

  it('retains confirmed newly-insufficient findings when an unrelated target is inconclusive', () => {
    const result = compare(
      [deployment('api', rolling(1)), deployment('worker', { type: 'Recreate' })],
      [hpa('api', 4), hpa('worker', 4)],
      [deployment('api', rolling(1)), deployment('worker', { type: 'Recreate' })],
      [hpa('api', 2), hpa('worker', 2)],
      [requirement('api', 3), requirement('worker', 3)],
    );

    expect(result.status).toBe('inconclusive');
    expect(result.findings).toEqual([
      expect.objectContaining({
        workload: expect.objectContaining({ namespace: 'prod', kind: 'Deployment', name: 'api' }),
        autoscaler: expect.objectContaining({ namespace: 'prod', name: 'api-hpa' }),
        deficit: 2,
        evidenceLevel: 'model_inferred',
      }),
    ]);
    expect(result.inconclusive).toEqual([
      expect.objectContaining({
        reason: 'unknown-strategy',
        side: 'both',
        target: { namespace: 'prod', kind: 'Deployment', name: 'worker' },
      }),
    ]);
  });
});
