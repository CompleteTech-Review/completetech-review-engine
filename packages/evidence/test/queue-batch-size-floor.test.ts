import { describe, expect, it } from 'vitest';
import { reviewQueueBatchSizeFloor } from '../src/queue-batch-size-floor.js';

const queue = { scope: 'billing', name: 'invoices' };
const baseline = {
  queue,
  consumer: 'writer',
  revision: 'base',
  location: { file: 'base.yaml', line: 8 },
  perConsumerPrefetch: 12,
  availableInFlightSlots: 10,
  minimumBatchSize: 10,
  partialFlush: 'disabled',
  acknowledgement: 'after-batch',
};
const current = {
  ...baseline,
  revision: 'head',
  location: { file: 'head.yaml', line: 15 },
};
const review = (after = {}, before = {}) =>
  reviewQueueBatchSizeFloor({
    before: [{ ...baseline, ...before }],
    after: [{ ...current, ...after }],
  }).observations[0];

describe('offline queue batch size floor', () => {
  it('accepts equality and identifies the loss of one slot with both sources', () => {
    expect(review()).toMatchObject({ code: 'fits', after: { cap: 10 } });
    expect(review({ availableInFlightSlots: 9 })).toMatchObject({
      queue,
      consumer: 'writer',
      code: 'newly-impossible',
      evidenceLevel: 'model_inferred',
      before: { revision: 'base', file: 'base.yaml', line: 8, cap: 10, status: 'fits' },
      after: {
        revision: 'head',
        file: 'head.yaml',
        line: 15,
        status: 'impossible',
        perConsumerPrefetch: 12,
        availableInFlightSlots: 9,
        minimumBatchSize: 10,
        cap: 9,
        limitingBound: 'in-flight-slots',
      },
    });
  });

  it('uses the tighter bound and identifies ties and zero available slots', () => {
    expect(review({ perConsumerPrefetch: 9 })).toMatchObject({
      code: 'newly-impossible',
      after: { cap: 9, limitingBound: 'prefetch' },
    });
    expect(review({ perConsumerPrefetch: 10, minimumBatchSize: 11 })).toMatchObject({
      code: 'newly-impossible',
      after: { cap: 10, limitingBound: 'both' },
    });
    expect(review({ availableInFlightSlots: 0 })?.after).toMatchObject({
      cap: 0,
      status: 'impossible',
    });
  });

  it('distinguishes a repaired threshold from a persistent shortfall', () => {
    const tooLarge = { minimumBatchSize: 11 };
    expect(review({}, tooLarge)?.code).toBe('repaired');
    expect(review(tooLarge, tooLarge)?.code).toBe('already-impossible');
  });

  it('joins retained identities independently and orders results regardless of input order', () => {
    const otherQueue = { ...queue, scope: 'archive' };
    const before = [
      baseline,
      { ...baseline, consumer: 'reader', perConsumerPrefetch: 2 },
      { ...baseline, queue: otherQueue },
      { ...baseline, queue: { ...queue, name: 'removed' } },
    ];
    const after = [
      { ...current, consumer: 'reader' },
      { ...current, queue: { ...queue, name: 'added' }, perConsumerPrefetch: 2 },
      { ...current, queue: otherQueue },
      { ...current, availableInFlightSlots: 9 },
    ];
    const result = reviewQueueBatchSizeFloor({ before, after });
    expect(result.observations.map((item) => [item.queue.scope, item.consumer, item.code])).toEqual(
      [
        ['archive', 'writer', 'fits'],
        ['billing', 'reader', 'repaired'],
        ['billing', 'writer', 'newly-impossible'],
      ],
    );
    expect(
      reviewQueueBatchSizeFloor({ before: before.toReversed(), after: after.toReversed() }),
    ).toEqual(result);
  });

  it.each([
    [{ partialFlush: 'timer' }, 'timer-flush'],
    [{ availableInFlightSlots: 'shared' }, 'shared-capacity'],
    [{ acknowledgement: 'before-batch' }, 'other-acknowledgement'],
    [{ acknowledgement: 'other' }, 'other-acknowledgement'],
    [{ partialFlush: 'unknown' }, 'incomplete-settings'],
    [{ acknowledgement: 'unknown' }, 'incomplete-settings'],
    [{ availableInFlightSlots: 'unknown' }, 'incomplete-settings'],
  ] as const)('keeps unsupported settings separate on either side (%j)', (settings, status) => {
    const result = review({ perConsumerPrefetch: 1, ...settings });
    expect(result).toMatchObject({ code: status, after: { status } });
    expect(result?.after).not.toHaveProperty('cap');
    expect(review({ perConsumerPrefetch: 1 }, settings)).toMatchObject({
      code: 'baseline-unverified',
      before: { status },
    });
  });

  it.each([
    'perConsumerPrefetch',
    'availableInFlightSlots',
    'minimumBatchSize',
    'partialFlush',
    'acknowledgement',
  ])('never supplies a default for missing %s', (field) => {
    const after: Record<string, unknown> = { ...current, minimumBatchSize: 20 };
    delete after[field];
    expect(
      reviewQueueBatchSizeFloor({ before: [baseline], after: [after] }).observations[0]?.code,
    ).toBe('incomplete-settings');
  });

  it('preserves exact safe integers and optional lines without mutating inputs', () => {
    const max = Number.MAX_SAFE_INTEGER;
    const location = Object.freeze({ file: ' policy.yaml ' });
    const result = review({
      location,
      perConsumerPrefetch: max,
      availableInFlightSlots: max - 1,
      minimumBatchSize: max,
    });
    expect(result?.after).toMatchObject({
      file: 'policy.yaml',
      cap: max - 1,
      status: 'impossible',
    });
    expect(result?.after).not.toHaveProperty('line');
  });

  it.each([
    { perConsumerPrefetch: -1 },
    { minimumBatchSize: 0 },
    { availableInFlightSlots: 1.5, partialFlush: 'timer' },
    { availableInFlightSlots: Number.MAX_SAFE_INTEGER + 1 },
    { acknowledgement: 'maybe' },
    { partialFlush: false },
    { consumer: ' ' },
    { queue: { ...queue, name: 'x'.repeat(513) } },
    { queue: { ...queue, extra: 1 } },
    { revision: 'x'.repeat(257) },
    { location: { file: 'x'.repeat(1025) } },
    { location: { file: 'test.yaml', line: 0 } },
    { location: { file: 'test.yaml', extra: 1 } },
    { extra: 1 },
  ])('rejects malformed policies even if unpaired (%j)', (invalid) => {
    expect(() =>
      reviewQueueBatchSizeFloor({ before: [], after: [{ ...current, ...invalid }] }),
    ).toThrow(/Invalid queue batch size floor input/);
  });

  it('rejects duplicate normalized identities, mixed revisions, unexpected fields and oversized inputs', () => {
    const compare = (before: unknown, after: unknown) =>
      reviewQueueBatchSizeFloor({ before, after });
    expect(() => compare([baseline, { ...baseline, consumer: ' writer ' }], [])).toThrow(
      /Duplicate/,
    );
    expect(() => compare([], [current, { ...baseline, consumer: 'reader' }])).toThrow(/revision/);
    expect(() => compare([], Array(1_001))).toThrow(/1,?000/);
    expect(() => compare(Array(1), [])).toThrow(/before/);
    expect(() => reviewQueueBatchSizeFloor({ before: [], after: [], extra: 1 })).toThrow(
      /unexpected/,
    );
  });
});
