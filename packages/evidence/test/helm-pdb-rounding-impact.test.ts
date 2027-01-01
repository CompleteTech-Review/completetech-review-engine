import { describe, expect, it } from 'vitest';
import {
  compareHelmPdbRoundingImpact,
  type HelmPdbBudgetDocument,
  type HelmPdbRenderRevision,
  type HelmPdbWorkloadDocument,
} from '../src/helm-pdb-rounding-impact.js';

const chart = { name: 'payments', version: '2.1.0' };

const workload = (
  overrides: Partial<HelmPdbWorkloadDocument> & {
    readonly name?: string;
    readonly namespace?: string;
    readonly documentIndex?: number;
  } = {},
): HelmPdbWorkloadDocument => {
  const name = overrides.name ?? 'api';
  const namespace = overrides.namespace ?? 'prod';
  const documentIndex = overrides.documentIndex ?? 0;
  return {
    apiVersion: overrides.apiVersion ?? 'apps/v1',
    kind: overrides.kind ?? 'Deployment',
    name,
    namespace,
    source: overrides.source ?? {
      templatePath: `templates/${namespace}-${name}-deployment.yaml`,
      documentIndex,
    },
    replicas: overrides.replicas,
    templateLabels: overrides.templateLabels ?? { app: name },
  };
};

const budget = (
  overrides: Partial<HelmPdbBudgetDocument> & {
    readonly name?: string;
    readonly namespace?: string;
    readonly documentIndex?: number;
    readonly targetApp?: string;
  } = {},
): HelmPdbBudgetDocument => {
  const name = overrides.name ?? 'api-pdb';
  const namespace = overrides.namespace ?? 'prod';
  const documentIndex = overrides.documentIndex ?? 0;
  const targetApp = overrides.targetApp ?? 'api';
  return {
    apiVersion: overrides.apiVersion ?? 'policy/v1',
    kind: overrides.kind ?? 'PodDisruptionBudget',
    name,
    namespace,
    source: overrides.source ?? {
      templatePath: `templates/${namespace}-${name}.yaml`,
      documentIndex,
    },
    ...(Object.hasOwn(overrides, 'minAvailable') ? { minAvailable: overrides.minAvailable } : {}),
    ...(Object.hasOwn(overrides, 'maxUnavailable')
      ? { maxUnavailable: overrides.maxUnavailable }
      : {}),
    selector: Object.hasOwn(overrides, 'selector')
      ? overrides.selector
      : { matchLabels: { app: targetApp } },
  };
};

const revision = (
  renderRevision: string,
  workloads: readonly HelmPdbWorkloadDocument[],
  budgets: readonly HelmPdbBudgetDocument[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
): HelmPdbRenderRevision => ({
  chart,
  renderRevision,
  completeness,
  workloads,
  budgets,
});

describe('compareHelmPdbRoundingImpact', () => {
  it('shows singleton allowance falling to zero and reaching all desired replicas from small percentage edits', () => {
    const fellToZero = compareHelmPdbRoundingImpact({
      before: revision('rev-1', [workload({ replicas: 1 })], [budget({ minAvailable: '0%' })]),
      after: revision('rev-2', [workload({ replicas: 1 })], [budget({ minAvailable: '1%' })]),
    });

    expect(fellToZero.status).toBe('complete');
    expect(fellToZero.comparisonKind).toBe('static_configuration_comparison');
    expect(fellToZero.predictsLivePodHealth).toBe(false);
    expect(fellToZero.evidenceCeiling).toBe('static_tool');
    expect(fellToZero.diagnostics).toEqual([]);
    expect(fellToZero.comparisons).toHaveLength(1);
    expect(fellToZero.comparisons[0]).toMatchObject({
      code: 'allowance-fell-to-zero',
      changeKind: 'setting-only',
      disruptionsAllowedDelta: -1,
      comparisonKind: 'static_configuration_comparison',
      predictsLivePodHealth: false,
      evidenceLevel: 'static_tool',
      budget: {
        apiVersion: 'policy/v1',
        kind: 'PodDisruptionBudget',
        name: 'api-pdb',
        namespace: 'prod',
        beforeSource: { templatePath: 'templates/prod-api-pdb.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/prod-api-pdb.yaml', documentIndex: 0 },
      },
      workload: {
        apiVersion: 'apps/v1',
        kind: 'Deployment',
        name: 'api',
        namespace: 'prod',
        beforeSource: { templatePath: 'templates/prod-api-deployment.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/prod-api-deployment.yaml', documentIndex: 0 },
      },
      before: {
        desiredReplicas: 1,
        settingField: 'minAvailable',
        rawSetting: '0%',
        scaledSettingValue: 0,
        minHealthyReplicas: 0,
        disruptionsAllowed: 1,
        allowanceState: 'all-desired',
        roundingApplied: false,
      },
      after: {
        desiredReplicas: 1,
        settingField: 'minAvailable',
        rawSetting: '1%',
        scaledSettingValue: 1,
        minHealthyReplicas: 1,
        disruptionsAllowed: 0,
        allowanceState: 'none-allowed',
        roundingApplied: true,
      },
    });

    const reachedAll = compareHelmPdbRoundingImpact({
      before: revision('rev-1', [workload({ replicas: 1 })], [budget({ maxUnavailable: '0%' })]),
      after: revision('rev-2', [workload({ replicas: 1 })], [budget({ maxUnavailable: '1%' })]),
    });

    expect(reachedAll.diagnostics).toEqual([]);
    expect(reachedAll.comparisons[0]).toMatchObject({
      code: 'allowance-reached-all-desired',
      changeKind: 'setting-only',
      disruptionsAllowedDelta: 1,
      before: {
        disruptionsAllowed: 0,
        minHealthyReplicas: 1,
        allowanceState: 'none-allowed',
        roundingApplied: false,
      },
      after: {
        disruptionsAllowed: 1,
        minHealthyReplicas: 0,
        allowanceState: 'all-desired',
        roundingApplied: true,
      },
    });
  });

  it('applies exact integer ceiling arithmetic for nonintegral percentage results and rejects fractional percentage strings', () => {
    const result = compareHelmPdbRoundingImpact({
      before: revision('rev-1', [workload({ replicas: 3 })], [budget({ minAvailable: '33%' })]),
      after: revision('rev-2', [workload({ replicas: 3 })], [budget({ minAvailable: '34%' })]),
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.comparisons[0]).toMatchObject({
      code: 'allowance-decreased',
      before: {
        desiredReplicas: 3,
        scaledSettingValue: 1, // ceil(3 * 33 / 100) = ceil(0.99) = 1
        minHealthyReplicas: 1,
        disruptionsAllowed: 2,
        roundingApplied: true,
      },
      after: {
        desiredReplicas: 3,
        scaledSettingValue: 2, // ceil(3 * 34 / 100) = ceil(1.02) = 2
        minHealthyReplicas: 2,
        disruptionsAllowed: 1,
        roundingApplied: true,
      },
    });

    const maxUnavailRounding = compareHelmPdbRoundingImpact({
      before: revision('rev-1', [workload({ replicas: 5 })], [budget({ maxUnavailable: '20%' })]),
      after: revision('rev-2', [workload({ replicas: 5 })], [budget({ maxUnavailable: '21%' })]),
    });

    expect(maxUnavailRounding.comparisons[0]).toMatchObject({
      code: 'allowance-increased',
      before: {
        scaledSettingValue: 1, // exact 5 * 20% = 1.0
        disruptionsAllowed: 1,
        roundingApplied: false,
      },
      after: {
        scaledSettingValue: 2, // ceil(5 * 21 / 100) = ceil(1.05) = 2
        disruptionsAllowed: 2,
        roundingApplied: true,
      },
    });

    const fractional = compareHelmPdbRoundingImpact({
      before: revision('rev-1', [workload({ replicas: 3 })], [budget({ minAvailable: '33.5%' })]),
      after: revision('rev-2', [workload({ replicas: 3 })], [budget({ minAvailable: '34%' })]),
    });

    expect(fractional.comparisons).toEqual([]);
    expect(fractional.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'unsupported-budget-setting',
        revision: 'before',
        source: { templatePath: 'templates/prod-api-pdb.yaml', documentIndex: 0 },
      }),
    );
  });

  it('recognizes equivalent integer and percentage settings with zero allowance delta', () => {
    const minEquiv = compareHelmPdbRoundingImpact({
      before: revision('rev-1', [workload({ replicas: 4 })], [budget({ minAvailable: '50%' })]),
      after: revision('rev-2', [workload({ replicas: 4 })], [budget({ minAvailable: 2 })]),
    });

    expect(minEquiv.diagnostics).toEqual([]);
    expect(minEquiv.comparisons[0]).toMatchObject({
      code: 'effective-allowance-unchanged',
      changeKind: 'setting-only',
      disruptionsAllowedDelta: 0,
      equivalentSetting: true,
      before: {
        settingKind: 'percent',
        scaledSettingValue: 2,
        disruptionsAllowed: 2,
        roundingApplied: false,
      },
      after: {
        settingKind: 'integer',
        scaledSettingValue: 2,
        disruptionsAllowed: 2,
        roundingApplied: false,
      },
    });

    const crossFieldEquiv = compareHelmPdbRoundingImpact({
      before: revision('rev-1', [workload({ replicas: 4 })], [budget({ minAvailable: 3 })]),
      after: revision('rev-2', [workload({ replicas: 4 })], [budget({ maxUnavailable: '25%' })]),
    });

    expect(crossFieldEquiv.comparisons[0]).toMatchObject({
      code: 'effective-allowance-unchanged',
      disruptionsAllowedDelta: 0,
      equivalentSetting: true,
      before: { disruptionsAllowed: 1, minHealthyReplicas: 3 },
      after: { disruptionsAllowed: 1, minHealthyReplicas: 3 },
    });
  });

  it('reports replica-only changes including transitions to zero allowance and back', () => {
    const downToOne = compareHelmPdbRoundingImpact({
      before: revision('rev-1', [workload({ replicas: 2 })], [budget({ minAvailable: '50%' })]),
      after: revision('rev-2', [workload({ replicas: 1 })], [budget({ minAvailable: '50%' })]),
    });

    expect(downToOne.diagnostics).toEqual([]);
    expect(downToOne.comparisons[0]).toMatchObject({
      code: 'allowance-fell-to-zero',
      changeKind: 'replica-only',
      disruptionsAllowedDelta: -1,
      equivalentSetting: false,
      before: {
        desiredReplicas: 2,
        scaledSettingValue: 1,
        disruptionsAllowed: 1,
        allowanceState: 'partial',
        roundingApplied: false,
      },
      after: {
        desiredReplicas: 1,
        scaledSettingValue: 1,
        disruptionsAllowed: 0,
        allowanceState: 'none-allowed',
        roundingApplied: true,
      },
    });
  });

  it('handles zero replicas without falsely flagging all-desired allowance', () => {
    const scaledToZero = compareHelmPdbRoundingImpact({
      before: revision('rev-1', [workload({ replicas: 3 })], [budget({ maxUnavailable: '100%' })]),
      after: revision('rev-2', [workload({ replicas: 0 })], [budget({ maxUnavailable: '100%' })]),
    });

    expect(scaledToZero.diagnostics).toEqual([]);
    expect(scaledToZero.comparisons[0]).toMatchObject({
      code: 'allowance-fell-to-zero',
      changeKind: 'replica-only',
      disruptionsAllowedDelta: -3,
      before: {
        desiredReplicas: 3,
        disruptionsAllowed: 3,
        allowanceState: 'all-desired',
      },
      after: {
        desiredReplicas: 0,
        scaledSettingValue: 0,
        minHealthyReplicas: 0,
        disruptionsAllowed: 0,
        allowanceState: 'zero-replicas',
      },
    });

    const staysZero = compareHelmPdbRoundingImpact({
      before: revision('rev-1', [workload({ replicas: 0 })], [budget({ minAvailable: 1 })]),
      after: revision('rev-2', [workload({ replicas: 0 })], [budget({ minAvailable: '50%' })]),
    });

    expect(staysZero.comparisons[0]).toMatchObject({
      code: 'effective-allowance-unchanged',
      before: { desiredReplicas: 0, disruptionsAllowed: 0, allowanceState: 'zero-replicas' },
      after: { desiredReplicas: 0, disruptionsAllowed: 0, allowanceState: 'zero-replicas' },
    });
  });

  it('reports ambiguous selectors and overlapping budgets as diagnostics without comparing them', () => {
    const ambiguousSelector = compareHelmPdbRoundingImpact({
      before: revision(
        'rev-1',
        [
          workload({ name: 'api-a', templateLabels: { app: 'shared' } }),
          workload({ name: 'api-b', templateLabels: { app: 'shared' } }),
        ],
        [budget({ targetApp: 'shared' })],
      ),
      after: revision(
        'rev-2',
        [
          workload({ name: 'api-a', templateLabels: { app: 'shared' } }),
          workload({ name: 'api-b', templateLabels: { app: 'shared' } }),
        ],
        [budget({ targetApp: 'shared' })],
      ),
    });

    expect(ambiguousSelector.comparisons).toEqual([]);
    expect(ambiguousSelector.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'ambiguous-budget-selector',
          revision: 'before',
          source: { templatePath: 'templates/prod-api-pdb.yaml', documentIndex: 0 },
        }),
        expect.objectContaining({
          code: 'ambiguous-budget-selector',
          revision: 'after',
          source: { templatePath: 'templates/prod-api-pdb.yaml', documentIndex: 0 },
        }),
      ]),
    );

    const overlappingBudgets = compareHelmPdbRoundingImpact({
      before: revision(
        'rev-1',
        [workload({ name: 'api', replicas: 3, templateLabels: { app: 'api', tier: 'web' } })],
        [
          budget({ name: 'pdb-a', targetApp: 'api', minAvailable: 1 }),
          budget({ name: 'pdb-b', selector: { matchLabels: { tier: 'web' } }, minAvailable: 2 }),
        ],
      ),
      after: revision(
        'rev-2',
        [workload({ name: 'api', replicas: 3, templateLabels: { app: 'api', tier: 'web' } })],
        [
          budget({ name: 'pdb-a', targetApp: 'api', minAvailable: 1 }),
          budget({ name: 'pdb-b', selector: { matchLabels: { tier: 'web' } }, minAvailable: 2 }),
        ],
      ),
    });

    expect(overlappingBudgets.comparisons).toEqual([]);
    expect(overlappingBudgets.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'ambiguous-workload-budgets',
        revision: 'before',
      }),
    );
  });

  it('keeps unavailable scale data, conflicting/missing settings, and incomplete renders inconclusive', () => {
    const missingReplicas = compareHelmPdbRoundingImpact({
      before: revision('rev-1', [workload({ replicas: undefined })], [budget({ minAvailable: 1 })]),
      after: revision('rev-2', [workload({ replicas: 2 })], [budget({ minAvailable: 1 })]),
    });

    expect(missingReplicas.comparisons).toEqual([]);
    expect(missingReplicas.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'unavailable-desired-replicas',
        revision: 'before',
        source: { templatePath: 'templates/prod-api-deployment.yaml', documentIndex: 0 },
      }),
    );

    const conflictingSettings = compareHelmPdbRoundingImpact({
      before: revision(
        'rev-1',
        [workload({ replicas: 3 })],
        [budget({ minAvailable: 1, maxUnavailable: 1 })],
      ),
      after: revision('rev-2', [workload({ replicas: 3 })], [budget({ minAvailable: 1 })]),
    });

    expect(conflictingSettings.comparisons).toEqual([]);
    expect(conflictingSettings.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'conflicting-budget-settings',
        revision: 'before',
      }),
    );

    const missingSettings = compareHelmPdbRoundingImpact({
      before: revision('rev-1', [workload({ replicas: 3 })], [budget()]),
      after: revision('rev-2', [workload({ replicas: 3 })], [budget({ maxUnavailable: 1 })]),
    });

    expect(missingSettings.comparisons).toEqual([]);
    expect(missingSettings.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'missing-budget-setting',
        revision: 'before',
      }),
    );

    const incomplete = compareHelmPdbRoundingImpact({
      before: revision(
        'rev-1',
        [workload({ replicas: 3 })],
        [budget({ minAvailable: 1 })],
        'incomplete',
      ),
      after: revision('rev-2', [workload({ replicas: 3 })], [budget({ minAvailable: 2 })]),
    });

    expect(incomplete.status).toBe('inconclusive');
    expect(incomplete.comparisons).toEqual([]);
    expect(incomplete.diagnostics).toEqual([
      {
        code: 'render-unavailable',
        revision: 'before',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('rejects malformed normalized input without partial output', () => {
    expect(() =>
      compareHelmPdbRoundingImpact({
        before: revision(
          'rev-1',
          [workload({ source: { templatePath: '../escape.yaml', documentIndex: 0 }, replicas: 2 })],
          [budget({ minAvailable: 1 })],
        ),
        after: revision('rev-2', [workload({ replicas: 2 })], [budget({ minAvailable: 1 })]),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareHelmPdbRoundingImpact({
        before: {
          ...revision('rev-1', [], []),
          chart: { name: 'other', version: '1.0.0' },
        },
        after: revision('rev-2', [], []),
      }),
    ).toThrow('invalid normalized input');
  });

  it('supports matchExpressions selectors and enforces namespace isolation', () => {
    const result = compareHelmPdbRoundingImpact({
      before: revision(
        'rev-1',
        [
          workload({
            name: 'api',
            namespace: 'prod',
            replicas: 3,
            templateLabels: { app: 'api', role: 'web' },
          }),
          workload({
            name: 'api',
            namespace: 'staging',
            replicas: 3,
            templateLabels: { app: 'api', role: 'web' },
          }),
        ],
        [
          budget({
            name: 'api-pdb',
            namespace: 'prod',
            minAvailable: '50%',
            selector: {
              matchExpressions: [
                { key: 'app', operator: 'In', values: ['api'] },
                { key: 'role', operator: 'Exists' },
              ],
            },
          }),
        ],
      ),
      after: revision(
        'rev-2',
        [
          workload({
            name: 'api',
            namespace: 'prod',
            replicas: 3,
            templateLabels: { app: 'api', role: 'web' },
          }),
          workload({
            name: 'api',
            namespace: 'staging',
            replicas: 3,
            templateLabels: { app: 'api', role: 'web' },
          }),
        ],
        [
          budget({
            name: 'api-pdb',
            namespace: 'prod',
            minAvailable: '67%',
            selector: {
              matchExpressions: [
                { key: 'app', operator: 'In', values: ['api'] },
                { key: 'role', operator: 'Exists' },
              ],
            },
          }),
        ],
      ),
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.comparisons).toHaveLength(1);
    expect(result.comparisons[0]).toMatchObject({
      code: 'allowance-fell-to-zero',
      before: { desiredReplicas: 3, scaledSettingValue: 2, disruptionsAllowed: 1 },
      after: { desiredReplicas: 3, scaledSettingValue: 3, disruptionsAllowed: 0 },
    });
  });
});
