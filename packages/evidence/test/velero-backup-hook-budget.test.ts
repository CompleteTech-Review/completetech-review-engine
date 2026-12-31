import { describe, expect, it } from 'vitest';
import {
  reviewVeleroBackupHookBudget,
  type VeleroBackupHookObservation,
  type VeleroHookBudgetTarget,
} from '../src/velero-backup-hook-budget.js';

const target = (overrides: Partial<VeleroHookBudgetTarget> = {}): VeleroHookBudgetTarget => ({
  clusterId: 'cluster-a',
  revision: 'rev-1',
  namespace: 'payments',
  workloadId: 'deployment-api',
  allowanceSeconds: 100,
  ...overrides,
});
const hook = (
  overrides: Partial<VeleroBackupHookObservation> = {},
): VeleroBackupHookObservation => ({
  clusterId: 'cluster-a',
  revision: 'rev-1',
  namespace: 'payments',
  workloadId: 'deployment-api',
  hookId: 'hook-a',
  phase: 'pre',
  sequential: true,
  selection: 'explicit-match',
  timeoutSeconds: 60,
  ...overrides,
});

describe('reviewVeleroBackupHookBudget', () => {
  it('detects a sequence overrun when each hook fits alone and keeps pre/post totals', () => {
    const report = reviewVeleroBackupHookBudget({
      targets: [target()],
      hooks: [
        hook({ timeoutSeconds: 60 }),
        hook({ hookId: 'hook-b', phase: 'post', timeoutSeconds: 50 }),
      ],
    });
    expect(report.assessments[0]).toMatchObject({
      preTimeoutSeconds: 60,
      postTimeoutSeconds: 50,
      totalTimeoutSeconds: 110,
      status: 'possible-overrun',
      evidence: { source: 'model_inferred' },
    });
  });

  it('treats exact equality as within allowance', () => {
    const report = reviewVeleroBackupHookBudget({
      targets: [target({ allowanceSeconds: 120 })],
      hooks: [hook(), hook({ hookId: 'hook-b', timeoutSeconds: 60 })],
    });
    expect(report.assessments[0]?.status).toBe('within-allowance');
  });

  it('isolates namespaces and parallel workloads', () => {
    const report = reviewVeleroBackupHookBudget({
      targets: [target(), target({ namespace: 'other' })],
      hooks: [
        hook({ timeoutSeconds: 80 }),
        hook({ namespace: 'other', timeoutSeconds: 80, sequential: false }),
        hook({ namespace: 'payments', workloadId: 'other-workload', timeoutSeconds: 80 }),
      ],
    });
    expect(
      report.assessments.map(({ namespace, totalTimeoutSeconds }) => [
        namespace,
        totalTimeoutSeconds,
      ]),
    ).toEqual([
      ['other', 0],
      ['payments', 80],
    ]);
  });

  it('keeps missing durations and unknown selection uncertain', () => {
    const report = reviewVeleroBackupHookBudget({
      targets: [target()],
      hooks: [
        hook({ timeoutSeconds: null }),
        hook({ hookId: 'hook-b', selection: 'unknown', timeoutSeconds: 80 }),
      ],
    });
    expect(report.assessments[0]).toMatchObject({
      totalTimeoutSeconds: 0,
      status: 'unknown',
      uncertaintyReasons: ['unknown-selection', 'missing-duration'],
    });
  });

  it('rejects unsafe arithmetic and invalid normalized values', () => {
    expect(() =>
      reviewVeleroBackupHookBudget({
        targets: [target()],
        hooks: [
          hook({ timeoutSeconds: Number.MAX_SAFE_INTEGER }),
          hook({ hookId: 'hook-b', timeoutSeconds: 1 }),
        ],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      reviewVeleroBackupHookBudget({ targets: [target({ allowanceSeconds: 1.5 })], hooks: [] }),
    ).toThrow('invalid normalized input');
  });

  it('ignores hooks outside the explicitly listed target and rejects duplicate targets', () => {
    const report = reviewVeleroBackupHookBudget({
      targets: [target()],
      hooks: [hook({ namespace: 'unmatched', timeoutSeconds: 999 })],
    });
    expect(report.assessments[0]?.totalTimeoutSeconds).toBe(0);
    expect(() =>
      reviewVeleroBackupHookBudget({ targets: [target(), target()], hooks: [] }),
    ).toThrow('invalid normalized input');
  });

  it('rejects duplicate hook identities even when their observations differ or are unmatched', () => {
    for (const [first, second] of [
      [hook(), hook()],
      [hook(), hook({ sequential: false, selection: 'unknown', timeoutSeconds: null })],
      [hook({ namespace: 'unmatched' }), hook({ namespace: 'unmatched' })],
    ]) {
      expect(() =>
        reviewVeleroBackupHookBudget({ targets: [target()], hooks: [first!, second!] }),
      ).toThrow('invalid normalized input');
    }
  });

  it('allows the same hook ID in different phases and workload scopes', () => {
    const scopes = [
      { clusterId: 'cluster-b' },
      { revision: 'rev-2' },
      { namespace: 'other' },
      { workloadId: 'other-workload' },
    ];
    const report = reviewVeleroBackupHookBudget({
      targets: [target(), ...scopes.map((scope) => target(scope))],
      hooks: [hook(), hook({ phase: 'post' }), ...scopes.map((scope) => hook(scope))],
    });
    expect(report.assessments.map((assessment) => assessment.totalTimeoutSeconds).sort()).toEqual([
      120, 60, 60, 60, 60,
    ]);
  });

  it('allows up to 1000 targets and hooks independently', () => {
    const targets = [
      target(),
      ...Array.from({ length: 499 }, (_, index) => target({ workloadId: `deployment-${index}` })),
    ];
    const hooks = Array.from({ length: 100 }, (_, index) =>
      hook({ hookId: `hook-${index}`, timeoutSeconds: 1 }),
    );

    const report = reviewVeleroBackupHookBudget({ targets, hooks });

    expect(report.assessments).toHaveLength(500);
    expect(
      report.assessments.find(({ workloadId }) => workloadId === 'deployment-api'),
    ).toMatchObject({ totalTimeoutSeconds: 100, status: 'within-allowance' });
  });
});
