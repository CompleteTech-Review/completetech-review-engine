import { describe, expect, it } from 'vitest';
import { reviewQueueRedriveCapacityFit } from '../src/queue-redrive-capacity-fit.js';

const input = {
  source: {
    queue: { scope: 'billing', name: 'dead-letter' },
    backlogMessages: 10,
    replayRate: { numerator: 3, denominator: 1 },
  },
  destination: {
    queue: { scope: 'billing', name: 'invoices' },
    occupancyMessages: 20,
    capacityMessages: 30,
    arrivalRate: { state: 'known', numerator: 1, denominator: 1 },
    serviceRate: { state: 'known', numerator: 2, denominator: 1 },
  },
};

const review = (overrides: Record<string, unknown> = {}) =>
  reviewQueueRedriveCapacityFit({
    ...input,
    ...overrides,
    source: { ...input.source, ...((overrides.source as object | undefined) ?? {}) },
    destination: {
      ...input.destination,
      ...((overrides.destination as object | undefined) ?? {}),
    },
  });

describe('offline queue redrive capacity fit', () => {
  it('accepts an exact fit using the replay duration including fractional seconds', () => {
    expect(
      review({
        source: { backlogMessages: 1, replayRate: { numerator: 3, denominator: 2 } },
        destination: {
          occupancyMessages: 4,
          capacityMessages: 6,
          arrivalRate: { state: 'known', numerator: 3, denominator: 2 },
          serviceRate: { state: 'known', numerator: 0, denominator: 1 },
        },
      }),
    ).toMatchObject({
      code: 'fits',
      replayDurationSeconds: '2/3',
      projectedPeakMessages: '6',
      evidenceLevel: 'model_inferred',
    });
  });

  it('treats an empty source backlog as zero replay time', () => {
    expect(
      review({
        source: { backlogMessages: 0 },
        destination: {
          arrivalRate: { state: 'missing' },
          serviceRate: { state: 'missing' },
        },
      }),
    ).toMatchObject({
      code: 'fits',
      replayDurationSeconds: '0',
      projectedPeakMessages: '20',
    });
  });

  it('counts ordinary arrivals against service during replay', () => {
    expect(
      review({
        destination: {
          occupancyMessages: 20,
          capacityMessages: 24,
          arrivalRate: { state: 'known', numerator: 2, denominator: 1 },
          serviceRate: { state: 'known', numerator: 1, denominator: 1 },
        },
      }),
    ).toMatchObject({ code: 'projected-overflow', projectedPeakMessages: '100/3' });
  });

  it('accounts for a destination that drains faster than arrivals plus replay', () => {
    expect(
      review({
        destination: {
          occupancyMessages: 25,
          capacityMessages: 30,
          arrivalRate: { state: 'known', numerator: 0, denominator: 1 },
          serviceRate: { state: 'known', numerator: 10, denominator: 1 },
        },
      }),
    ).toMatchObject({ code: 'fits', projectedPeakMessages: '25' });
  });

  it('distinguishes an already full destination from a newly projected overflow', () => {
    expect(review({ destination: { occupancyMessages: 30, capacityMessages: 30 } })).toMatchObject({
      code: 'already-full',
      projectedPeakMessages: '110/3',
    });
  });

  it('reports missing arrival or service rates without projecting capacity', () => {
    expect(review({ destination: { arrivalRate: { state: 'missing' } } })).toMatchObject({
      code: 'rate-missing',
    });
    expect(review({ destination: { serviceRate: { state: 'missing' } } })).toMatchObject({
      code: 'rate-missing',
    });
  });

  it('rejects mismatched caller-normalized scopes and invalid values', () => {
    expect(() => review({ destination: { queue: { scope: 'other', name: 'invoices' } } })).toThrow(
      /queue scopes/,
    );
    expect(() => review({ source: { replayRate: { numerator: 0, denominator: 1 } } })).toThrow();
    expect(() => review({ destination: { capacityMessages: 19 } })).toThrow(/occupancy/);
  });
});
