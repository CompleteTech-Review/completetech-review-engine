import { describe, expect, it } from 'vitest';
import { reviewQueueBatchLingerFit } from '../src/queue-batch-linger-fit.js';

const queue = {
  scope: 'billing',
  name: 'invoices',
  revision: 'queue@head02',
  location: { file: 'queues.yaml', line: 12 },
  maxCollectionDelay: { value: 2, unit: 'seconds' },
};
const consumer = (name: string, overrides: Record<string, unknown> = {}) => ({
  scope: 'billing',
  name,
  revision: 'queue@head02',
  location: { file: 'consumers.yaml', line: 20 },
  deliveryLatencyAllowance: { value: 5, unit: 'seconds' },
  processingBound: { kind: 'known', value: 2, unit: 'seconds' },
  ...overrides,
});
const review = (overrides: Record<string, unknown> = {}) =>
  reviewQueueBatchLingerFit({ queue, consumers: [consumer('invoice-worker')], ...overrides });

describe('offline queue batch linger fit', () => {
  it('reports a possible overrun when linger plus processing exceeds the allowance', () => {
    expect(
      review({
        consumers: [
          consumer('invoice-worker', {
            deliveryLatencyAllowance: { value: 3, unit: 'seconds' },
          }),
        ],
      }),
    ).toMatchObject({
      observations: [
        {
          code: 'possible-overrun',
          evidenceLevel: 'model_inferred',
          consumer: 'invoice-worker',
          lingerMilliseconds: '2000',
          processingBoundMilliseconds: '2000',
          requiredMilliseconds: '4000',
          allowanceMilliseconds: '3000',
          overrunMilliseconds: '1000',
        },
      ],
    });
  });

  it('treats immediate dispatch and exact equality as fitting', () => {
    expect(
      review({ queue: { ...queue, maxCollectionDelay: { value: 0, unit: 'milliseconds' } } })
        .observations[0],
    ).toMatchObject({ code: 'within-allowance', lingerMilliseconds: '0' });
    expect(
      review({
        consumers: [
          consumer('exact', {
            deliveryLatencyAllowance: { value: 4, unit: 'seconds' },
          }),
        ],
      }).observations[0],
    ).toMatchObject({ code: 'within-allowance', overrunMilliseconds: '0' });
  });

  it('checks each consumer separately and reports missing processing bounds', () => {
    const result = review({
      consumers: [
        consumer('a'),
        consumer('b', { deliveryLatencyAllowance: { value: 3, unit: 'seconds' } }),
        consumer('c', { processingBound: { kind: 'missing' } }),
      ],
    });
    expect(
      result.observations.map((item: { consumer: string; code: string }) => [
        item.consumer,
        item.code,
      ]),
    ).toEqual([
      ['a', 'within-allowance'],
      ['b', 'possible-overrun'],
      ['c', 'processing-bound-missing'],
    ]);
  });

  it('converts differing supported units and retains large exact values', () => {
    expect(
      review({
        queue: { ...queue, maxCollectionDelay: { value: 1, unit: 'minutes' } },
        consumers: [
          consumer('large', {
            processingBound: {
              kind: 'known',
              value: Number.MAX_SAFE_INTEGER,
              unit: 'milliseconds',
            },
            deliveryLatencyAllowance: { value: Number.MAX_SAFE_INTEGER, unit: 'milliseconds' },
          }),
        ],
      }).observations[0],
    ).toMatchObject({
      code: 'possible-overrun',
      lingerMilliseconds: '60000',
      requiredMilliseconds: '9007199254800991',
      overrunMilliseconds: '60000',
    });
  });

  it('joins by scope and revision and rejects unmatched or duplicate consumer policies', () => {
    expect(() => review({ consumers: [consumer('wrong-scope', { scope: 'other' })] })).toThrow(
      /scope/,
    );
    expect(() => review({ consumers: [consumer('wrong-revision', { revision: 'old' })] })).toThrow(
      /revision/,
    );
    expect(() => review({ consumers: [consumer('same'), consumer('same')] })).toThrow(/Duplicate/);
  });
});
