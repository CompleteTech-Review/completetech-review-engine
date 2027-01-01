import { describe, expect, it } from 'vitest';
import { reviewQueueOrderedGroupBlocking } from '../src/queue-ordered-group-blocking.js';

const group = (overrides: Record<string, unknown> = {}) => ({
  group: 'tenant-a',
  ordering: 'known',
  retentionMilliseconds: 100,
  headDelay: { kind: 'known', milliseconds: 10 },
  messages: [
    {
      id: 'm1',
      age: { kind: 'known', milliseconds: 5 },
      serviceDuration: { kind: 'known', milliseconds: 20 },
    },
    {
      id: 'm2',
      age: { kind: 'known', milliseconds: 95 },
      serviceDuration: { kind: 'known', milliseconds: 5 },
    },
  ],
  ...overrides,
});

const review = (groups: unknown[]) => reviewQueueOrderedGroupBlocking({ groups });

describe('offline ordered queue group blocking', () => {
  it('includes the first message remaining delay and prior service durations in FIFO starts', () => {
    const result = review([group()]);
    expect(result.groups[0]?.messages).toMatchObject([
      { id: 'm1', code: 'start-known', earliestStartDelayMilliseconds: '10' },
      {
        id: 'm2',
        code: 'expiry-risk',
        earliestStartDelayMilliseconds: '30',
        remainingLifetimeMilliseconds: '5',
      },
    ]);
    expect(result.groups[0]?.aggregateDrainFitsHeadLifetime).toBe(true);
  });

  it('treats exact expiry equality as serviceable', () => {
    const result = review([
      group({
        messages: [
          {
            id: 'm1',
            age: { kind: 'known', milliseconds: 0 },
            serviceDuration: { kind: 'known', milliseconds: 20 },
          },
          {
            id: 'm2',
            age: { kind: 'known', milliseconds: 70 },
            serviceDuration: { kind: 'known', milliseconds: 0 },
          },
        ],
      }),
    ]);
    expect(result.groups[0]?.messages[1]).toMatchObject({
      code: 'start-known',
      earliestStartDelayMilliseconds: '30',
      remainingLifetimeMilliseconds: '30',
    });
  });

  it('assesses groups independently and returns an empty group without delay requirements', () => {
    const result = review([
      group({ group: 'one' }),
      group({ group: 'empty', headDelay: { kind: 'unknown' }, messages: [] }),
      group({ group: 'two', headDelay: { kind: 'known', milliseconds: 0 } }),
    ]);
    expect(result.groups.map(({ code }) => code)).toEqual(['assessed', 'empty', 'assessed']);
    expect(result.groups[2]?.messages[0]?.earliestStartDelayMilliseconds).toBe('0');
  });

  it('keeps unknown ordering inconclusive', () => {
    expect(review([group({ ordering: 'unknown' })]).groups[0]).toMatchObject({
      code: 'inconclusive-order',
      messages: [{ code: 'start-unknown' }, { code: 'start-unknown' }],
    });
  });

  it('stops later start projections after an unknown service duration', () => {
    const result = review([
      group({
        messages: [
          {
            id: 'm1',
            age: { kind: 'known', milliseconds: 0 },
            serviceDuration: { kind: 'unknown' },
          },
          {
            id: 'm2',
            age: { kind: 'known', milliseconds: 90 },
            serviceDuration: { kind: 'known', milliseconds: 1 },
          },
        ],
      }),
    ]);
    expect(result.groups[0]).toMatchObject({
      code: 'inconclusive-duration',
      messages: [{ code: 'start-known' }, { code: 'start-unknown' }],
    });
  });

  it('reports unknown age without discarding a known start', () => {
    expect(
      review([
        group({
          messages: [
            {
              id: 'm1',
              age: { kind: 'unknown' },
              serviceDuration: { kind: 'known', milliseconds: 1 },
            },
          ],
        }),
      ]).groups[0]?.messages[0],
    ).toMatchObject({ code: 'expiry-unknown', earliestStartDelayMilliseconds: '10' });
  });

  it('uses exact integer totals beyond the safe number range', () => {
    const huge = Number.MAX_SAFE_INTEGER;
    const result = review([
      group({
        retentionMilliseconds: huge,
        headDelay: { kind: 'known', milliseconds: huge },
        messages: [
          {
            id: 'm1',
            age: { kind: 'known', milliseconds: 0 },
            serviceDuration: { kind: 'known', milliseconds: huge },
          },
          {
            id: 'm2',
            age: { kind: 'known', milliseconds: 0 },
            serviceDuration: { kind: 'known', milliseconds: 0 },
          },
        ],
      }),
    ]);
    expect(result.groups[0]?.messages[1]?.earliestStartDelayMilliseconds?.length).toBeGreaterThan(
      16,
    );
  });

  it('rejects malformed and over-bound snapshots', () => {
    expect(() => review([group({ retentionMilliseconds: -1 })])).toThrow();
    expect(() => review([group({ ordering: 'maybe' })])).toThrow();
    expect(() =>
      review([
        group({
          messages: Array.from({ length: 101 }, (_, i) => ({
            id: `m${i}`,
            age: { kind: 'unknown' },
            serviceDuration: { kind: 'unknown' },
          })),
        }),
      ]),
    ).toThrow(/at most 100/);
    expect(() =>
      review(Array.from({ length: 51 }, (_, i) => group({ group: `g${i}`, messages: [] }))),
    ).toThrow(/at most 50/);
  });

  it('caps evidence at model_inferred and makes no delivery guarantee', () => {
    const result = review([group()]);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.explanation).toMatch(/do not guarantee delivery/);
  });
});
