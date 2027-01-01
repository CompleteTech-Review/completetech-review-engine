import { describe, expect, it } from 'vitest';
import { reviewQueueRedriveBatchByteFit } from '../src/queue-redrive-batch-byte-fit.js';

const route = (overrides: Record<string, unknown> = {}) => ({
  id: 'orders-redrive',
  revision: 'abc123',
  source: { file: 'queues/source.yaml', line: 8 },
  sourceBatchCount: 3,
  perRecordMaximumBytes: 10,
  metadataOverheads: [],
  envelopeBytes: 5,
  destination: {
    source: { file: 'queues/destination.yaml', line: 12 },
    maximumBatchCount: 10,
    maximumBatchBytes: 35,
  },
  ...overrides,
});

const assess = (...routes: Record<string, unknown>[]) =>
  reviewQueueRedriveBatchByteFit({ routes }).observations;

describe('reviewQueueRedriveBatchByteFit', () => {
  it('accepts equality and calculates the largest fitting count', () => {
    expect(assess(route())[0]).toMatchObject({
      worstCaseBatchBytes: '35',
      largestFittingCount: '3',
      overflow: 'none',
    });
  });

  it('reports a one-byte worst-case excess as possible overflow', () => {
    const result = assess(
      route({
        metadataOverheads: [{ scope: 'per-batch', bytes: 1 }],
      }),
    )[0];
    expect(result).toMatchObject({
      worstCaseBatchBytes: '36',
      largestFittingCount: '2',
      overflow: 'possible',
    });
  });

  it('adds per-record and per-batch overhead at their declared scopes', () => {
    expect(
      assess(
        route({
          sourceBatchCount: 2,
          metadataOverheads: [
            { scope: 'per-record', bytes: 2 },
            { scope: 'per-batch', bytes: 7 },
          ],
          destination: {
            source: { file: 'dest.yaml' },
            maximumBatchCount: 8,
            maximumBatchBytes: 40,
          },
        }),
      )[0],
    ).toMatchObject({
      perRecordMetadataBytes: '2',
      perBatchMetadataBytes: '7',
      worstCaseBatchBytes: '36',
      largestFittingCount: '2',
      overflow: 'none',
    });
  });

  it('uses exact arithmetic when products exceed the safe integer range', () => {
    const result = assess(
      route({
        sourceBatchCount: Number.MAX_SAFE_INTEGER,
        perRecordMaximumBytes: Number.MAX_SAFE_INTEGER,
        envelopeBytes: 0,
        destination: {
          source: { file: 'dest.yaml' },
          maximumBatchCount: Number.MAX_SAFE_INTEGER,
          maximumBatchBytes: Number.MAX_SAFE_INTEGER,
        },
      }),
    )[0];
    expect(result?.worstCaseBatchBytes).toBe('81129638414606663681390495662081');
    expect(result?.overflow).toBe('possible');
  });

  it('distinguishes a guaranteed count overflow and carries per-route provenance', () => {
    const result = assess(
      route({
        id: 'z-route',
        sourceBatchCount: 5,
        destination: {
          source: { file: 'queues/destination.yaml', line: 12 },
          maximumBatchCount: 4,
          maximumBatchBytes: 100,
        },
      }),
      route({ id: 'a-route', sourceBatchCount: 2 }),
    );
    expect(result.map((item) => item.routeId)).toEqual(['a-route', 'z-route']);
    expect(result[1]).toMatchObject({
      overflow: 'guaranteed',
      revision: 'abc123',
      source: { file: 'queues/source.yaml', line: 8 },
      destinationSource: { file: 'queues/destination.yaml', line: 12 },
      evidenceLevel: 'model_inferred',
    });
  });

  it('leaves byte conclusions and fitting count unknown when envelope size is unknown', () => {
    expect(assess(route({ envelopeBytes: undefined }))[0]).toMatchObject({
      envelopeBytes: null,
      worstCaseBatchBytes: null,
      largestFittingCount: null,
      overflow: 'unknown',
    });
  });

  it('keeps a guaranteed count overflow even if envelope size is unknown', () => {
    expect(
      assess(
        route({
          envelopeBytes: undefined,
          sourceBatchCount: 11,
        }),
      )[0]?.overflow,
    ).toBe('guaranteed');
  });
});
