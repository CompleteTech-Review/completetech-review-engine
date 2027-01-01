import { describe, expect, it } from 'vitest';
import {
  reviewVeleroLabelSelectionLoss,
  type VeleroLabelSelectionLossInput,
} from '../src/velero-label-selection-loss.js';

const resource = (targetId: string, namespace: string, labels: Record<string, string>) => ({
  targetId,
  namespace,
  eligible: true,
  labels,
});
const schedule = (
  namespace: string,
  name: string,
  matchLabels: Record<string, string> | 'unsupported',
) => ({
  namespace,
  name,
  paused: false as const,
  selector:
    matchLabels === 'unsupported'
      ? { kind: 'unsupported' as const }
      : { kind: 'matchLabels' as const, values: matchLabels },
});
const input = (
  beforeResources: VeleroLabelSelectionLossInput['beforeResources'],
  afterResources: VeleroLabelSelectionLossInput['afterResources'],
  beforeSchedules: VeleroLabelSelectionLossInput['beforeSchedules'],
  afterSchedules: VeleroLabelSelectionLossInput['afterSchedules'],
): VeleroLabelSelectionLossInput => ({
  beforeInventoryComplete: true,
  afterInventoryComplete: true,
  requiredTargets: [{ targetId: 'db', namespace: 'prod' }],
  beforeResources,
  afterResources,
  beforeSchedules,
  afterSchedules,
});

describe('reviewVeleroLabelSelectionLoss', () => {
  it('checks all matching schedules and retains coverage from either schedule', () => {
    const report = reviewVeleroLabelSelectionLoss(
      input(
        [resource('db', 'prod', { app: 'db' })],
        [resource('db', 'prod', { app: 'db' })],
        [
          schedule('velero', 'daily-a', { app: 'db' }),
          schedule('velero', 'daily-b', { app: 'db' }),
        ],
        [
          schedule('velero', 'daily-a', { app: 'db' }),
          schedule('velero', 'daily-b', { app: 'db' }),
        ],
      ),
    );
    expect(report.losses).toEqual([]);
    expect(report.assessments[0]?.after.activeSchedules.map((s) => s.id)).toEqual([
      'velero/daily-a',
      'velero/daily-b',
    ]);
  });

  it('does not match a namespace lookalike and reports resource label drift', () => {
    const report = reviewVeleroLabelSelectionLoss(
      input(
        [resource('db', 'prod', { app: 'db' }), resource('other', 'prod-2', { app: 'db' })],
        [resource('db', 'prod', { app: 'api' }), resource('other', 'prod-2', { app: 'db' })],
        [schedule('velero', 'daily', { app: 'db' })],
        [schedule('velero', 'daily', { app: 'db' })],
      ),
    );
    expect(report.losses).toMatchObject([
      { targetId: 'db', beforeSchedules: [{ id: 'velero/daily' }], afterStatus: 'absent' },
    ]);
  });

  it('reports selector tightening with deterministic configuration evidence', () => {
    const report = reviewVeleroLabelSelectionLoss(
      input(
        [resource('db', 'prod', { app: 'db', tier: 'data' })],
        [resource('db', 'prod', { app: 'db', tier: 'data' })],
        [schedule('velero', 'daily', { app: 'db' })],
        [schedule('velero', 'daily', { app: 'db', tier: 'critical' })],
      ),
    );
    expect(report.losses[0]).toMatchObject({
      targetId: 'db',
      reason: 'selector-or-resource-membership-changed',
      evidence: [{ scheduleId: 'velero/daily', beforeMatched: true, afterMatched: false }],
    });
    expect(report).toEqual(
      reviewVeleroLabelSelectionLoss(
        structuredClone(
          input(
            [resource('db', 'prod', { app: 'db', tier: 'data' })],
            [resource('db', 'prod', { app: 'db', tier: 'data' })],
            [schedule('velero', 'daily', { app: 'db' })],
            [schedule('velero', 'daily', { app: 'db', tier: 'critical' })],
          ),
        ),
      ),
    );
  });

  it('keeps unsupported selectors, unknown pause and incomplete inventories inconclusive', () => {
    const base = input(
      [resource('db', 'prod', { app: 'db' })],
      [resource('db', 'prod', { app: 'api' })],
      [schedule('velero', 'daily', { app: 'db' })],
      [{ namespace: 'velero', name: 'dynamic', paused: false, selector: { kind: 'unsupported' } }],
    );
    expect(reviewVeleroLabelSelectionLoss(base).losses).toEqual([]);
    const unknownPause = {
      ...base,
      afterResources: [resource('db', 'prod', { app: 'db' })],
      afterSchedules: [
        { ...schedule('velero', 'daily', { app: 'db' }), paused: 'unknown' as const },
      ],
    };
    expect(reviewVeleroLabelSelectionLoss(unknownPause).assessments[0]?.after.status).toBe(
      'unknown',
    );
    expect(
      reviewVeleroLabelSelectionLoss({ ...base, afterInventoryComplete: false }).assessments[0]
        ?.after.status,
    ).toBe('unknown');
  });

  it('does not report a persistent pre-existing coverage gap as new loss', () => {
    const report = reviewVeleroLabelSelectionLoss(
      input(
        [resource('db', 'prod', { app: 'api' })],
        [resource('db', 'prod', { app: 'api' })],
        [schedule('velero', 'daily', { app: 'db' })],
        [schedule('velero', 'daily', { app: 'db' })],
      ),
    );
    expect(report.losses).toEqual([]);
    expect(report.assessments[0]).toMatchObject({
      before: { status: 'absent' },
      after: { status: 'absent' },
    });
  });
});
