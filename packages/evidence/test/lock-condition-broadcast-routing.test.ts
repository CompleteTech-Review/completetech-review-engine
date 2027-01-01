import { describe, expect, it } from 'vitest';
import {
  LOCK_CONDITION_BROADCAST_ROUTING_VERSION,
  compareLockConditionBroadcastRouting,
  type ConditionNotifySite,
  type ConditionRoutingInventory,
  type ConditionTransition,
  type ConditionWaitSite,
} from '../src/lock-condition-broadcast-routing.js';
import { NormalizationError } from '../src/sarif.js';

const loc = (file: string, line: number, column?: number) =>
  column === undefined ? { file, line } : { file, line, column };

const wait = (overrides: Partial<ConditionWaitSite> = {}): ConditionWaitSite => ({
  waitId: 'wait:consumer',
  lockId: 'mutex:queue',
  conditionId: 'cv:not-empty',
  predicateId: 'pred:has-item',
  location: loc('src/queue.ts', 42, 7),
  ...overrides,
});

const notify = (overrides: Partial<ConditionNotifySite> = {}): ConditionNotifySite => ({
  notifyId: 'notify:enqueue',
  transitionId: 'tr:enqueue',
  lockId: 'mutex:queue',
  conditionId: 'cv:not-empty',
  kind: 'broadcast',
  location: loc('src/queue.ts', 88, 5),
  ...overrides,
});

const transition = (overrides: Partial<ConditionTransition> = {}): ConditionTransition => ({
  transitionId: 'tr:enqueue',
  predicateIds: ['pred:has-item'],
  ...overrides,
});

const inventory = (
  overrides: Partial<ConditionRoutingInventory> = {},
): ConditionRoutingInventory => ({
  complete: true,
  waits: [wait()],
  transitions: [transition()],
  notifications: [notify()],
  ...overrides,
});

describe('lock condition broadcast routing', () => {
  it('flags a notification rerouted to a sibling condition sharing the same mutex', () => {
    const before = inventory({
      waits: [
        wait({
          waitId: 'wait:consumer',
          conditionId: 'cv:not-empty',
          predicateId: 'pred:has-item',
          location: loc('src/queue.ts', 42, 7),
        }),
        wait({
          waitId: 'wait:producer',
          conditionId: 'cv:not-full',
          predicateId: 'pred:has-space',
          location: loc('src/queue.ts', 64, 7),
        }),
      ],
      transitions: [
        transition({ transitionId: 'tr:enqueue', predicateIds: ['pred:has-item'] }),
        transition({ transitionId: 'tr:dequeue', predicateIds: ['pred:has-space'] }),
      ],
      notifications: [
        notify({
          notifyId: 'notify:enqueue',
          transitionId: 'tr:enqueue',
          conditionId: 'cv:not-empty',
          kind: 'signal',
          location: loc('src/queue.ts', 88, 5),
        }),
        notify({
          notifyId: 'notify:dequeue',
          transitionId: 'tr:dequeue',
          conditionId: 'cv:not-full',
          kind: 'signal',
          location: loc('src/queue.ts', 112, 5),
        }),
      ],
    });

    const after = inventory({
      waits: before.waits,
      transitions: before.transitions,
      notifications: [
        notify({
          notifyId: 'notify:enqueue',
          transitionId: 'tr:enqueue',
          lockId: 'mutex:queue',
          conditionId: 'cv:not-full',
          kind: 'signal',
          location: loc('src/queue.ts', 90, 9),
        }),
        notify({
          notifyId: 'notify:dequeue',
          transitionId: 'tr:dequeue',
          conditionId: 'cv:not-full',
          kind: 'signal',
          location: loc('src/queue.ts', 112, 5),
        }),
      ],
    });

    const report = compareLockConditionBroadcastRouting({ before, after });

    expect(report.checkerVersion).toBe(LOCK_CONDITION_BROADCAST_ROUTING_VERSION);
    expect(report.status).toBe('complete');
    expect(report.evidenceLevel).toBe('model_inferred');
    expect(report.truncated).toBe(false);
    expect(report.diagnostics).toEqual([
      {
        code: 'lost-matching-notification',
        routingKind: 'routed-to-other-condition-same-lock',
        sharedLock: true,
        provenHang: false,
        evidenceLevel: 'model_inferred',
        waitId: 'wait:consumer',
        lockId: 'mutex:queue',
        conditionId: 'cv:not-empty',
        predicateId: 'pred:has-item',
        transitionId: 'tr:enqueue',
        waitLocation: loc('src/queue.ts', 42, 7),
        beforeNotificationLocations: [loc('src/queue.ts', 88, 5)],
        changedNotifications: [
          {
            notifyId: 'notify:enqueue',
            lockId: 'mutex:queue',
            conditionId: 'cv:not-full',
            kind: 'signal',
            location: loc('src/queue.ts', 90, 9),
          },
        ],
      },
    ]);
    expect(report.summary.toLowerCase()).toContain('not a proven hang');
  });

  it('does not flag an unchanged broadcast on the right condition', () => {
    const snapshot = inventory({
      notifications: [notify({ kind: 'broadcast', conditionId: 'cv:not-empty' })],
    });

    const report = compareLockConditionBroadcastRouting({
      before: snapshot,
      after: snapshot,
    });

    expect(report.status).toBe('complete');
    expect(report.evidenceLevel).toBe('model_inferred');
    expect(report.diagnostics).toEqual([]);
  });

  it('matches a renamed condition when explicit correspondence is provided', () => {
    const before = inventory({
      waits: [wait({ conditionId: 'cv:not-empty' })],
      notifications: [notify({ conditionId: 'cv:not-empty', kind: 'broadcast' })],
    });
    const after = inventory({
      waits: [wait({ conditionId: 'cv:queue-readable', location: loc('src/queue.ts', 45) })],
      notifications: [
        notify({
          conditionId: 'cv:queue-readable',
          kind: 'broadcast',
          location: loc('src/queue.ts', 92),
        }),
      ],
    });

    const report = compareLockConditionBroadcastRouting({
      before,
      after,
      conditionCorrespondence: [
        { beforeConditionId: 'cv:not-empty', afterConditionId: 'cv:queue-readable' },
      ],
    });

    expect(report.status).toBe('complete');
    expect(report.diagnostics).toEqual([]);
  });

  it('flags a reroute even when the waited condition was renamed with explicit correspondence', () => {
    const before = inventory({
      waits: [wait({ conditionId: 'cv:not-empty' })],
      notifications: [notify({ conditionId: 'cv:not-empty', kind: 'broadcast' })],
    });
    const after = inventory({
      waits: [wait({ conditionId: 'cv:queue-readable', location: loc('src/queue.ts', 45) })],
      notifications: [
        notify({
          conditionId: 'cv:not-full',
          kind: 'broadcast',
          location: loc('src/queue.ts', 95),
        }),
      ],
    });

    const report = compareLockConditionBroadcastRouting({
      before,
      after,
      conditionCorrespondence: [
        { beforeConditionId: 'cv:not-empty', afterConditionId: 'cv:queue-readable' },
      ],
    });

    expect(report.status).toBe('complete');
    expect(report.diagnostics).toHaveLength(1);
    expect(report.diagnostics[0]).toMatchObject({
      code: 'lost-matching-notification',
      routingKind: 'routed-to-other-condition-same-lock',
      sharedLock: true,
      provenHang: false,
      conditionId: 'cv:queue-readable',
      waitLocation: loc('src/queue.ts', 45),
      changedNotifications: [
        {
          notifyId: 'notify:enqueue',
          lockId: 'mutex:queue',
          conditionId: 'cv:not-full',
          kind: 'broadcast',
          location: loc('src/queue.ts', 95),
        },
      ],
    });
  });

  it('ignores unrelated transitions and transitions that no longer occur', () => {
    const before = inventory({
      waits: [
        wait({
          waitId: 'wait:consumer',
          conditionId: 'cv:not-empty',
          predicateId: 'pred:has-item',
        }),
      ],
      transitions: [
        transition({ transitionId: 'tr:enqueue', predicateIds: ['pred:has-item'] }),
        transition({ transitionId: 'tr:metrics-flush', predicateIds: ['pred:metrics-ready'] }),
        transition({ transitionId: 'tr:legacy-enqueue', predicateIds: ['pred:has-item'] }),
      ],
      notifications: [
        notify({
          notifyId: 'notify:enqueue',
          transitionId: 'tr:enqueue',
          conditionId: 'cv:not-empty',
        }),
        notify({
          notifyId: 'notify:metrics',
          transitionId: 'tr:metrics-flush',
          conditionId: 'cv:metrics',
        }),
        notify({
          notifyId: 'notify:legacy',
          transitionId: 'tr:legacy-enqueue',
          conditionId: 'cv:not-empty',
        }),
      ],
    });

    const after = inventory({
      waits: before.waits,
      transitions: [
        transition({ transitionId: 'tr:enqueue', predicateIds: ['pred:has-item'] }),
        transition({ transitionId: 'tr:metrics-flush', predicateIds: ['pred:metrics-ready'] }),
      ],
      notifications: [
        notify({
          notifyId: 'notify:enqueue',
          transitionId: 'tr:enqueue',
          conditionId: 'cv:not-empty',
        }),
        notify({
          notifyId: 'notify:metrics',
          transitionId: 'tr:metrics-flush',
          conditionId: 'cv:other-metrics',
        }),
      ],
    });

    const report = compareLockConditionBroadcastRouting({ before, after });

    expect(report.status).toBe('complete');
    expect(report.diagnostics).toEqual([]);
  });

  it('flags a removed notification when the previously covered transition still occurs', () => {
    const before = inventory();
    const after = inventory({
      notifications: [],
    });

    const report = compareLockConditionBroadcastRouting({ before, after });

    expect(report.status).toBe('complete');
    expect(report.diagnostics).toHaveLength(1);
    expect(report.diagnostics[0]).toMatchObject({
      code: 'lost-matching-notification',
      routingKind: 'notification-removed',
      sharedLock: false,
      provenHang: false,
      evidenceLevel: 'model_inferred',
      waitLocation: loc('src/queue.ts', 42, 7),
      beforeNotificationLocations: [loc('src/queue.ts', 88, 5)],
      changedNotifications: [],
    });
  });

  it('returns inconclusive for partial control-flow information', () => {
    const completeBefore = inventory();
    const partialAfter = inventory({
      complete: false,
      notifications: [notify({ conditionId: 'cv:not-full' })],
    });

    const reportAfter = compareLockConditionBroadcastRouting({
      before: completeBefore,
      after: partialAfter,
    });
    expect(reportAfter).toMatchObject({
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      truncated: false,
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'incomplete-inventory',
          evidenceLevel: 'model_inferred',
        },
      ],
    });

    const reportBefore = compareLockConditionBroadcastRouting({
      before: inventory({ complete: false }),
      after: inventory(),
    });
    expect(reportBefore).toMatchObject({
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', reason: 'incomplete-inventory' }],
    });
  });

  it('distinguishes a reroute onto a different lock from a shared-lock reroute', () => {
    const before = inventory();
    const after = inventory({
      notifications: [
        notify({
          lockId: 'mutex:other',
          conditionId: 'cv:other',
          location: loc('src/queue.ts', 99),
        }),
      ],
    });

    const report = compareLockConditionBroadcastRouting({ before, after });
    expect(report.diagnostics[0]).toMatchObject({
      code: 'lost-matching-notification',
      routingKind: 'routed-to-other-condition',
      sharedLock: false,
      provenHang: false,
    });
  });

  it('does not flag when a matching notification is retained alongside an extra notification', () => {
    const before = inventory();
    const after = inventory({
      notifications: [
        notify({ notifyId: 'notify:enqueue-empty', conditionId: 'cv:not-empty' }),
        notify({
          notifyId: 'notify:enqueue-full',
          conditionId: 'cv:not-full',
          location: loc('src/queue.ts', 91),
        }),
      ],
    });

    const report = compareLockConditionBroadcastRouting({ before, after });
    expect(report.status).toBe('complete');
    expect(report.diagnostics).toEqual([]);
  });

  it('produces deterministic diagnostics regardless of input ordering', () => {
    const makeInput = (reverse: boolean) => {
      const waits = [
        wait({
          waitId: 'wait:a',
          conditionId: 'cv:a',
          predicateId: 'pred:a',
          location: loc('src/a.ts', 10),
        }),
        wait({
          waitId: 'wait:b',
          conditionId: 'cv:b',
          predicateId: 'pred:b',
          location: loc('src/b.ts', 20),
        }),
      ];
      const transitions = [
        transition({ transitionId: 'tr:a', predicateIds: ['pred:a'] }),
        transition({ transitionId: 'tr:b', predicateIds: ['pred:b'] }),
      ];
      const beforeNotifications = [
        notify({
          notifyId: 'n:a',
          transitionId: 'tr:a',
          conditionId: 'cv:a',
          location: loc('src/a.ts', 30),
        }),
        notify({
          notifyId: 'n:b',
          transitionId: 'tr:b',
          conditionId: 'cv:b',
          location: loc('src/b.ts', 40),
        }),
      ];
      const afterNotifications = [
        notify({
          notifyId: 'n:a',
          transitionId: 'tr:a',
          conditionId: 'cv:wrong',
          location: loc('src/a.ts', 31),
        }),
        notify({
          notifyId: 'n:b',
          transitionId: 'tr:b',
          conditionId: 'cv:wrong',
          location: loc('src/b.ts', 41),
        }),
      ];
      return {
        before: inventory({
          waits: reverse ? [...waits].reverse() : waits,
          transitions: reverse ? [...transitions].reverse() : transitions,
          notifications: reverse ? [...beforeNotifications].reverse() : beforeNotifications,
        }),
        after: inventory({
          waits: reverse ? [...waits].reverse() : waits,
          transitions: reverse ? [...transitions].reverse() : transitions,
          notifications: reverse ? [...afterNotifications].reverse() : afterNotifications,
        }),
      };
    };

    expect(compareLockConditionBroadcastRouting(makeInput(false))).toEqual(
      compareLockConditionBroadcastRouting(makeInput(true)),
    );
  });

  it('rejects invalid or conflicting normalized input', () => {
    expect(() =>
      compareLockConditionBroadcastRouting({
        before: inventory({
          notifications: [notify({ transitionId: 'tr:missing' })],
        }),
        after: inventory(),
      }),
    ).toThrow(NormalizationError);

    expect(() =>
      compareLockConditionBroadcastRouting({
        before: inventory({
          waits: [wait({ location: loc('../escape.ts', 1) })],
        }),
        after: inventory(),
      }),
    ).toThrow(NormalizationError);

    expect(() =>
      compareLockConditionBroadcastRouting({
        before: inventory(),
        after: inventory(),
        conditionCorrespondence: [
          { beforeConditionId: 'cv:not-empty', afterConditionId: 'cv:a' },
          { beforeConditionId: 'cv:not-empty', afterConditionId: 'cv:b' },
        ],
      }),
    ).toThrow(NormalizationError);

    expect(() =>
      compareLockConditionBroadcastRouting({
        before: inventory(),
        after: inventory(),
        conditionCorrespondence: [
          { beforeConditionId: 'cv:a', afterConditionId: 'cv:same' },
          { beforeConditionId: 'cv:b', afterConditionId: 'cv:same' },
        ],
      }),
    ).toThrow(NormalizationError);
  });
});
