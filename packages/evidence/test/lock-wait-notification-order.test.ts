import { describe, expect, it } from 'vitest';
import { compareLockWaitNotificationOrder } from '../src/lock-wait-notification-order.js';

const point = (id: string, kind: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind,
  ...extra,
});
const wait = (overrides: Record<string, unknown> = {}) => ({
  operation: 'condition-wait',
  conditionId: 'cv:queue',
  predicateId: 'queue-ready',
  scopeId: 'queue',
  mode: 'gap-before-registration',
  complete: true,
  points: [
    point('check-ready', 'predicate-check', { predicateId: 'queue-ready', scopeId: 'queue' }),
    point('release', 'other'),
    point('register', 'waiter-registration'),
  ],
  guards: [{ guardId: 'queue-mutex', acquireAt: 0, releaseAt: 1 }],
  ...overrides,
});
const notifier = (overrides: Record<string, unknown> = {}) => ({
  conditionId: 'cv:queue',
  predicateId: 'queue-ready',
  scopeId: 'queue',
  overlap: 'feasible',
  complete: true,
  points: [
    point('notify-lock', 'other'),
    point('set-ready', 'predicate-update', { predicateId: 'queue-ready', scopeId: 'queue' }),
    point('signal', 'notify'),
    point('notify-unlock', 'other'),
  ],
  guards: [{ guardId: 'queue-mutex', acquireAt: 0, releaseAt: 3 }],
  ...overrides,
});
const snapshot = (waits: unknown[] = [], notifyingPaths: unknown[] = []) => ({
  waits,
  notifyingPaths,
});
const compare = (before: unknown, after: unknown) =>
  compareLockWaitNotificationOrder({ before: before as never, after: after as never });
const empty = snapshot();

describe('lock wait notification order', () => {
  it('reports a newly introduced gap with a same-predicate guarded update and notification', () => {
    expect(compare(empty, snapshot([wait()], [notifier()]))).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'notification-can-precede-waiter-registration',
          operation: 'condition-wait',
          conditionId: 'cv:queue',
          predicateId: 'queue-ready',
          scopeId: 'queue',
          waitPath: ['check-ready', 'release', 'register'],
          notifyingPath: ['notify-lock', 'set-ready', 'signal', 'notify-unlock'],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });
  it('does not report a protected wait whose shared guard spans registration', () => {
    const protectedWait = wait({
      guards: [{ guardId: 'queue-mutex', acquireAt: 0, releaseAt: 2 }],
    });
    expect(compare(empty, snapshot([protectedWait], [notifier()])).diagnostics).toEqual([]);
  });
  it('does not report atomic unlock-and-wait', () => {
    const atomic = wait({
      mode: 'atomic-unlock-and-wait',
      points: [
        point('check-ready', 'predicate-check', { predicateId: 'queue-ready', scopeId: 'queue' }),
        point('atomic-register', 'unlock-and-wait'),
      ],
    });
    expect(compare(empty, snapshot([atomic], [notifier()])).diagnostics).toEqual([]);
  });
  it('treats reacquisition followed by a fresh check as protected through registration', () => {
    const rechecked = wait({
      points: [
        point('old-check', 'predicate-check', { predicateId: 'queue-ready', scopeId: 'queue' }),
        point('release', 'other'),
        point('reacquire', 'other'),
        point('fresh-check', 'predicate-check', { predicateId: 'queue-ready', scopeId: 'queue' }),
        point('register', 'waiter-registration'),
      ],
      guards: [
        { guardId: 'queue-mutex', acquireAt: 0, releaseAt: 1 },
        { guardId: 'queue-mutex', acquireAt: 2, releaseAt: 4 },
      ],
    });
    expect(compare(empty, snapshot([rechecked], [notifier()])).diagnostics).toEqual([]);
  });
  it('ignores unrelated notifications and updates to another predicate', () => {
    const otherCondition = notifier({ conditionId: 'cv:other' });
    const otherPredicate = notifier({
      predicateId: 'queue-empty',
      points: [
        point('lock', 'other'),
        point('update', 'predicate-update', { predicateId: 'queue-empty', scopeId: 'queue' }),
        point('signal', 'notify'),
        point('unlock', 'other'),
      ],
    });
    expect(
      compare(empty, snapshot([wait()], [otherCondition, otherPredicate])).diagnostics,
    ).toEqual([]);
  });
  it('returns inconclusive when relevant path overlap is uncertain', () => {
    expect(compare(empty, snapshot([wait()], [notifier({ overlap: 'uncertain' })]))).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });
  it('keeps repeated predicate identities in different scopes separate', () => {
    const scopedWait = wait({
      scopeId: 'other-queue',
      points: [
        point('check', 'predicate-check', { predicateId: 'queue-ready', scopeId: 'other-queue' }),
        point('release', 'other'),
        point('register', 'waiter-registration'),
      ],
    });
    expect(compare(empty, snapshot([scopedWait], [notifier()])).diagnostics).toEqual([]);
    const scopedNotifier = notifier({
      scopeId: 'other-queue',
      points: [
        point('lock', 'other'),
        point('update', 'predicate-update', { predicateId: 'queue-ready', scopeId: 'other-queue' }),
        point('signal', 'notify'),
        point('unlock', 'other'),
      ],
    });
    expect(compare(empty, snapshot([scopedWait], [scopedNotifier])).diagnostics).toHaveLength(1);
  });
  it('does not claim a retained window is newly introduced', () => {
    const same = snapshot([wait()], [notifier()]);
    expect(compare(same, same).diagnostics).toEqual([]);
  });
});
