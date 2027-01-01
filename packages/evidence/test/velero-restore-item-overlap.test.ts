import { describe, expect, it } from 'vitest';
import {
  reviewVeleroRestoreItemOverlap,
  type VeleroRestoreItem,
  type VeleroRestorePlan,
} from '../src/velero-restore-item-overlap.js';

const item = (overrides: Partial<VeleroRestoreItem> = {}): VeleroRestoreItem => ({
  backupId: 'backup-a',
  apiGroup: 'apps',
  kind: 'Deployment',
  scope: 'namespaced',
  namespace: 'payments',
  name: 'api',
  selection: 'selected',
  ...overrides,
});
const plan = (overrides: Partial<VeleroRestorePlan> = {}): VeleroRestorePlan => ({
  planId: 'plan-a',
  destinationClusterId: 'dest-a',
  inventoryComplete: true,
  namespaceMappings: {},
  items: [item()],
  ...overrides,
});
const check = (...plans: VeleroRestorePlan[]) => reviewVeleroRestoreItemOverlap({ plans });

describe('reviewVeleroRestoreItemOverlap', () => {
  it('attributes overlapping selected items to both plans and distinct backup origins', () => {
    const report = check(
      plan(),
      plan({ planId: 'plan-b', items: [item({ backupId: 'backup-b' })] }),
    );
    expect(report.collisions).toEqual([
      {
        item: {
          destinationClusterId: 'dest-a',
          apiGroup: 'apps',
          kind: 'Deployment',
          namespace: 'payments',
          name: 'api',
        },
        plans: [
          { planId: 'plan-a', backupId: 'backup-a' },
          { planId: 'plan-b', backupId: 'backup-b' },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('deduplicates duplicate observations from one origin and does not collide equal origins', () => {
    const duplicate = plan({ items: [item(), item()] });
    expect(check(duplicate, plan({ planId: 'plan-b' })).collisions).toEqual([]);
  });

  it('ignores disjoint selections and different destination clusters', () => {
    expect(
      check(
        plan(),
        plan({ planId: 'plan-b', items: [item({ name: 'worker', backupId: 'backup-b' })] }),
      ).collisions,
    ).toEqual([]);
    expect(
      check(
        plan(),
        plan({
          planId: 'plan-b',
          destinationClusterId: 'dest-b',
          items: [item({ backupId: 'backup-b' })],
        }),
      ).collisions,
    ).toEqual([]);
  });

  it('applies namespace mappings before matching', () => {
    const a = plan({ namespaceMappings: { payments: 'production' } });
    const b = plan({
      planId: 'plan-b',
      namespaceMappings: { payments: 'production' },
      items: [item({ backupId: 'backup-b' })],
    });
    expect(check(a, b).collisions[0]?.item.namespace).toBe('production');
    expect(
      check(
        a,
        plan({
          planId: 'plan-c',
          namespaceMappings: { payments: 'staging' },
          items: [item({ backupId: 'backup-c' })],
        }),
      ).collisions,
    ).toEqual([]);
  });

  it('ignores filtered items and cluster object namespace mappings', () => {
    expect(
      check(
        plan({
          items: [item({ scope: 'cluster', namespace: 'ignored', name: 'cluster-role' })],
          namespaceMappings: { ignored: 'mapped' },
        }),
        plan({
          planId: 'plan-b',
          items: [item({ backupId: 'backup-b', scope: 'cluster', name: 'cluster-role' })],
        }),
      ).collisions[0]?.item.namespace,
    ).toBeNull();
    expect(
      check(
        plan({ items: [item({ selection: 'filtered' })] }),
        plan({ planId: 'plan-b', items: [item({ backupId: 'backup-b' })] }),
      ).collisions,
    ).toEqual([]);
  });

  it('does not match unknown scope or conflicting scope declarations', () => {
    const known = item({ backupId: 'backup-b' });
    expect(
      check(
        plan({ items: [item({ scope: 'unknown' })] }),
        plan({ planId: 'plan-b', items: [known] }),
      ).collisions,
    ).toEqual([]);
    const report = check(
      plan({ items: [item({ scope: 'cluster' }), item({ scope: 'namespaced' })] }),
      plan({ planId: 'plan-b', items: [known] }),
    );
    expect(report.collisions).toEqual([]);
    expect(report.scopeConflicts).toEqual([
      {
        planId: 'plan-a',
        backupId: 'backup-a',
        apiGroup: 'apps',
        kind: 'Deployment',
        name: 'api',
        reason: 'scope-mismatch',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports incomplete inventories while comparing the explicit items that are present', () => {
    const report = check(
      plan({ inventoryComplete: false }),
      plan({ planId: 'plan-b', inventoryComplete: false, items: [item({ backupId: 'backup-b' })] }),
    );
    expect(report.incompleteInventoryPlanIds).toEqual(['plan-a', 'plan-b']);
    expect(report.collisions).toHaveLength(1);
    expect(report.evidenceLevel).toBe('model_inferred');
  });

  it('sorts deterministically and rejects malformed or oversized normalized inputs', () => {
    const plans = [
      plan({ planId: 'plan-z' }),
      plan({ planId: 'plan-b', items: [item({ backupId: 'backup-b' })] }),
    ];
    expect(check(...plans)).toEqual(check(...plans));
    expect(() => reviewVeleroRestoreItemOverlap({ plans: [plan(), plan()] })).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      reviewVeleroRestoreItemOverlap({
        plans: [
          {
            ...plan(),
            items: [{ ...item(), namespace: undefined }],
          },
        ] as unknown as VeleroRestorePlan[],
      }),
    ).toThrow('invalid normalized input');
  });
});
