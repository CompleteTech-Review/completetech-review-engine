import { describe, expect, it } from 'vitest';
import { reviewCacheRefreshStampede } from '../src/cache-refresh-stampede.js';

const demand = (
  key: string,
  concurrentCallers: number,
  processAssignments: { processId: string; callers: number }[] = [],
  afterConcurrentCallers = concurrentCallers,
  afterProcessAssignments = processAssignments,
) => ({
  key,
  before: {
    concurrentCallers,
    processAssignments,
    source: { file: 'cache-before.yaml', line: 12 },
  },
  after: {
    concurrentCallers: afterConcurrentCallers,
    processAssignments: afterProcessAssignments,
    source: { file: 'cache-after.yaml', line: 12 },
  },
});

const review = (
  before: string,
  after: string,
  keys: unknown[],
  beforeScope = 'cluster',
  afterScope = beforeScope,
) =>
  reviewCacheRefreshStampede({
    before: { scope: beforeScope, policy: before },
    after: { scope: afterScope, policy: after },
    keys,
  });

describe('offline cache refresh stampede review', () => {
  it('reports hot and cold key demand independently, with scope, key and source witnesses', () => {
    const result = review(
      'shared-refresh',
      'per-process',
      [
        demand('cold-key', 0),
        demand('hot-key', 7, [
          { processId: 'worker-a', callers: 3 },
          { processId: 'worker-b', callers: 4 },
        ]),
      ],
      'cluster',
      'process-local',
    );
    expect(result.observations).toEqual([
      expect.objectContaining({
        code: 'origin-requests-unchanged',
        key: 'cold-key',
        beforeScope: 'cluster',
        afterScope: 'process-local',
        beforeOriginRequests: 0,
        afterOriginRequests: 0,
      }),
      expect.objectContaining({
        code: 'origin-requests-increased',
        key: 'hot-key',
        beforeScope: 'cluster',
        afterScope: 'process-local',
        beforeOriginRequests: 1,
        afterOriginRequests: 2,
        increase: 1,
        sources: [
          { file: 'cache-after.yaml', line: 12 },
          { file: 'cache-before.yaml', line: 12 },
        ],
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('keeps independent processes and keys separate and counts one request per caller', () => {
    const result = review('per-process', 'per-caller', [
      demand('key-b', 4, [
        { processId: 'p1', callers: 2 },
        { processId: 'p2', callers: 2 },
      ]),
      demand('key-a', 3, [
        { processId: 'p3', callers: 1 },
        { processId: 'p4', callers: 2 },
      ]),
    ]);
    expect(
      result.observations.map(({ key, beforeOriginRequests, afterOriginRequests, increase }) => [
        key,
        beforeOriginRequests,
        afterOriginRequests,
        increase,
      ]),
    ).toEqual([
      ['key-a', 2, 3, 1],
      ['key-b', 2, 4, 2],
    ]);
  });

  it('reports unchanged total when caller demand is redistributed across processes', () => {
    const result = review('per-process', 'per-process', [
      demand(
        'key-a',
        5,
        [
          { processId: 'p1', callers: 3 },
          { processId: 'p2', callers: 2 },
        ],
        5,
        [
          { processId: 'p1', callers: 1 },
          { processId: 'p2', callers: 4 },
        ],
      ),
    ]);
    expect(result.observations[0]).toMatchObject({
      code: 'origin-requests-unchanged',
      beforeOriginRequests: 2,
      afterOriginRequests: 2,
    });
  });

  it('handles empty demand without inventing a refresh', () => {
    expect(
      review('per-caller', 'shared-refresh', [demand('empty', 0)]).observations[0],
    ).toMatchObject({
      code: 'origin-requests-unchanged',
      beforeOriginRequests: 0,
      afterOriginRequests: 0,
    });
    expect(review('shared-refresh', 'per-caller', []).observations).toEqual([]);
  });

  it('marks missing caller assignments incomplete when a per-process count is needed', () => {
    expect(
      review('per-process', 'per-caller', [demand('partial', 4, [{ processId: 'p1', callers: 3 }])])
        .observations[0],
    ).toMatchObject({ code: 'assignments-incomplete', key: 'partial' });
  });

  it('rejects duplicate process IDs, duplicate keys, malformed values and oversized input', () => {
    expect(() =>
      review('per-process', 'shared-refresh', [
        demand('dup', 2, [
          { processId: 'p1', callers: 1 },
          { processId: 'p1', callers: 1 },
        ]),
      ]),
    ).toThrow('invalid normalized cache refresh stampede input');
    expect(() =>
      review('shared-refresh', 'per-caller', [demand('dup', 1), demand('dup', 1)]),
    ).toThrow('invalid normalized cache refresh stampede input');
    expect(() => review('no-coalescing', 'per-caller', [])).toThrow(
      'invalid normalized cache refresh stampede input',
    );
    expect(() => review('per-caller', 'per-caller', [demand('bad key', 1)])).toThrow(
      'invalid normalized cache refresh stampede input',
    );
    expect(() => review('per-caller', 'per-caller', [demand('bad-source', 1, []).source])).toThrow(
      'invalid normalized cache refresh stampede input',
    );
    expect(() =>
      review(
        'shared-refresh',
        'per-caller',
        Array.from({ length: 1001 }, (_, i) => demand(`key-${i}`, 1)),
      ),
    ).toThrow('invalid normalized cache refresh stampede input');
  });

  it('returns the same deterministic observations when the inventory is reordered', () => {
    const first = [
      demand('zeta', 3, [
        { processId: 'p2', callers: 1 },
        { processId: 'p1', callers: 2 },
      ]),
      demand('alpha', 2, [{ processId: 'p3', callers: 2 }]),
    ];
    expect(review('per-process', 'per-caller', first)).toEqual(
      review('per-process', 'per-caller', [...first].reverse()),
    );
  });
});
