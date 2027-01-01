import { describe, expect, it } from 'vitest';
import {
  QUEUE_PARTITION_REBALANCE_OVERLAP_MAX_INTERVALS_PER_PARTITION,
  QUEUE_PARTITION_REBALANCE_OVERLAP_MAX_PARTITIONS,
  QUEUE_PARTITION_REBALANCE_OVERLAP_MAX_TOTAL_INTERVALS,
  assessQueuePartitionRebalanceOverlap,
} from '../src/queue-partition-rebalance-overlap.js';

const queue = { scope: 'billing', name: 'invoices' };

const snapshot = (
  revision: string,
  partitions: Array<{
    partitionId: string;
    schedule?: 'complete' | 'partial';
    intervals: Array<{ owner: string; startMs: number; endMs: number }>;
  }>,
  ownershipMode:
    'single-active-consumer' | 'multi-consumer' | 'unspecified' = 'single-active-consumer',
  queueOverride = queue,
) => ({
  queue: queueOverride,
  revision,
  ownershipMode,
  partitions: partitions.map((partition) => ({
    partitionId: partition.partitionId,
    schedule: partition.schedule ?? 'complete',
    intervals: partition.intervals,
  })),
});

describe('offline queue partition rebalance overlap', () => {
  it('accepts an exact handoff with no unowned intervals or overlaps', () => {
    const result = assessQueuePartitionRebalanceOverlap({
      window: { startMs: 0, endMs: 200 },
      base: snapshot('rev@base', [
        { partitionId: 'p0', intervals: [{ owner: 'c1', startMs: 0, endMs: 200 }] },
      ]),
      head: snapshot('rev@head', [
        {
          partitionId: 'p0',
          intervals: [
            { owner: 'c1', startMs: 0, endMs: 100 },
            { owner: 'c2', startMs: 100, endMs: 200 },
          ],
        },
      ]),
    });

    expect(result.status).toBe('assessed');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.regressionPartitionIds).toEqual([]);
    expect(result.incompletePartitionIds).toEqual([]);
    expect(result.partitions[0]).toMatchObject({
      partitionId: 'p0',
      status: 'clean',
      scheduleCoverage: 'complete',
      newUnowned: [],
      newOverlaps: [],
      summary: {
        newUnownedMs: 0,
        newOverlapMs: 0,
        headUnownedMs: 0,
        headOverlapMs: 0,
        maxHeadOwners: 1,
      },
    });
  });

  it('detects a delayed start as a newly introduced unowned interval', () => {
    const result = assessQueuePartitionRebalanceOverlap({
      window: { startMs: 0, endMs: 200 },
      base: snapshot('rev@base', [
        {
          partitionId: 'p0',
          intervals: [
            { owner: 'c1', startMs: 0, endMs: 100 },
            { owner: 'c2', startMs: 100, endMs: 200 },
          ],
        },
      ]),
      head: snapshot('rev@head', [
        {
          partitionId: 'p0',
          intervals: [
            { owner: 'c1', startMs: 0, endMs: 100 },
            { owner: 'c2', startMs: 125, endMs: 200 },
          ],
        },
      ]),
    });

    expect(result.regressionPartitionIds).toEqual(['p0']);
    expect(result.partitions[0]).toMatchObject({
      status: 'regression',
      headUnowned: [{ startMs: 100, endMs: 125 }],
      newUnowned: [{ startMs: 100, endMs: 125 }],
      newOverlaps: [],
      summary: {
        newUnownedMs: 25,
        newOverlapMs: 0,
        headUnownedMs: 25,
        headOverlapMs: 0,
        maxHeadOwners: 1,
      },
    });
  });

  it('detects an early start as a newly introduced owner overlap', () => {
    const result = assessQueuePartitionRebalanceOverlap({
      window: { startMs: 0, endMs: 200 },
      base: snapshot('rev@base', [
        {
          partitionId: 'p0',
          intervals: [
            { owner: 'c1', startMs: 0, endMs: 100 },
            { owner: 'c2', startMs: 100, endMs: 200 },
          ],
        },
      ]),
      head: snapshot('rev@head', [
        {
          partitionId: 'p0',
          intervals: [
            { owner: 'c1', startMs: 0, endMs: 120 },
            { owner: 'c2', startMs: 80, endMs: 200 },
          ],
        },
      ]),
    });

    expect(result.regressionPartitionIds).toEqual(['p0']);
    expect(result.partitions[0]).toMatchObject({
      status: 'regression',
      headOverlaps: [{ startMs: 80, endMs: 120, owners: ['c1', 'c2'] }],
      newUnowned: [],
      newOverlaps: [{ startMs: 80, endMs: 120, owners: ['c1', 'c2'] }],
      summary: {
        newUnownedMs: 0,
        newOverlapMs: 40,
        headUnownedMs: 0,
        headOverlapMs: 40,
        maxHeadOwners: 2,
      },
    });
  });

  it('merges adjacent and repeated ownership intervals for the same owner', () => {
    const result = assessQueuePartitionRebalanceOverlap({
      window: { startMs: 0, endMs: 200 },
      base: snapshot('rev@base', [
        { partitionId: 'p0', intervals: [{ owner: 'c1', startMs: 0, endMs: 200 }] },
      ]),
      head: snapshot('rev@head', [
        {
          partitionId: 'p0',
          intervals: [
            { owner: 'c1', startMs: -50, endMs: 60 },
            { owner: 'c1', startMs: 60, endMs: 120 },
            { owner: 'c1', startMs: 90, endMs: 250 },
          ],
        },
      ]),
    });

    expect(result.regressionPartitionIds).toEqual([]);
    expect(result.partitions[0]).toMatchObject({
      status: 'clean',
      headMergedIntervals: [{ owner: 'c1', startMs: 0, endMs: 200 }],
      headUnowned: [],
      headOverlaps: [],
      summary: { maxHeadOwners: 1 },
    });
  });

  it('tracks multi-consumer overlaps with distinct sorted owner sets', () => {
    const result = assessQueuePartitionRebalanceOverlap({
      window: { startMs: 0, endMs: 300 },
      base: snapshot('rev@base', [
        { partitionId: 'p0', intervals: [{ owner: 'c1', startMs: 0, endMs: 300 }] },
      ]),
      head: snapshot('rev@head', [
        {
          partitionId: 'p0',
          intervals: [
            { owner: 'c3', startMs: 100, endMs: 220 },
            { owner: 'c1', startMs: 0, endMs: 180 },
            { owner: 'c2', startMs: 80, endMs: 300 },
          ],
        },
      ]),
    });

    expect(result.partitions[0]).toMatchObject({
      status: 'regression',
      headOverlaps: [
        { startMs: 80, endMs: 100, owners: ['c1', 'c2'] },
        { startMs: 100, endMs: 180, owners: ['c1', 'c2', 'c3'] },
        { startMs: 180, endMs: 220, owners: ['c2', 'c3'] },
      ],
      newOverlaps: [
        { startMs: 80, endMs: 100, owners: ['c1', 'c2'] },
        { startMs: 100, endMs: 180, owners: ['c1', 'c2', 'c3'] },
        { startMs: 180, endMs: 220, owners: ['c2', 'c3'] },
      ],
      summary: {
        newOverlapMs: 140,
        headOverlapMs: 140,
        maxHeadOwners: 3,
      },
    });
  });

  it('separates pre-existing defects from newly introduced sub-ranges', () => {
    const result = assessQueuePartitionRebalanceOverlap({
      window: { startMs: 0, endMs: 200 },
      base: snapshot('rev@base', [
        {
          partitionId: 'existing-only',
          intervals: [
            { owner: 'c1', startMs: 0, endMs: 80 },
            { owner: 'c2', startMs: 100, endMs: 200 },
          ],
        },
        {
          partitionId: 'extended-gap',
          intervals: [
            { owner: 'c1', startMs: 0, endMs: 80 },
            { owner: 'c2', startMs: 100, endMs: 200 },
          ],
        },
      ]),
      head: snapshot('rev@head', [
        {
          partitionId: 'existing-only',
          intervals: [
            { owner: 'c1', startMs: 0, endMs: 80 },
            { owner: 'c2', startMs: 100, endMs: 200 },
          ],
        },
        {
          partitionId: 'extended-gap',
          intervals: [
            { owner: 'c1', startMs: 0, endMs: 70 },
            { owner: 'c2', startMs: 120, endMs: 200 },
          ],
        },
      ]),
    });

    expect(result.regressionPartitionIds).toEqual(['extended-gap']);
    expect(result.partitions[0]).toMatchObject({
      partitionId: 'existing-only',
      status: 'pre-existing-only',
      headUnowned: [{ startMs: 80, endMs: 100 }],
      newUnowned: [],
    });
    expect(result.partitions[1]).toMatchObject({
      partitionId: 'extended-gap',
      status: 'regression',
      headUnowned: [{ startMs: 70, endMs: 120 }],
      newUnowned: [
        { startMs: 70, endMs: 80 },
        { startMs: 100, endMs: 120 },
      ],
      summary: { newUnownedMs: 30, headUnownedMs: 50 },
    });
  });

  it('keeps independent partitions separate and produces deterministic ordering', () => {
    const inputA = {
      window: { startMs: 0, endMs: 100 },
      base: snapshot('rev@base', [
        { partitionId: 'p1', intervals: [{ owner: 'c1', startMs: 0, endMs: 100 }] },
        { partitionId: 'p0', intervals: [{ owner: 'c2', startMs: 0, endMs: 100 }] },
      ]),
      head: snapshot('rev@head', [
        { partitionId: 'p1', intervals: [{ owner: 'c1', startMs: 10, endMs: 100 }] },
        { partitionId: 'p0', intervals: [{ owner: 'c2', startMs: 0, endMs: 100 }] },
      ]),
    };
    const inputB = {
      window: { startMs: 0, endMs: 100 },
      base: snapshot('rev@base', [...inputA.base.partitions].reverse()),
      head: snapshot('rev@head', [...inputA.head.partitions].reverse()),
    };

    const resultA = assessQueuePartitionRebalanceOverlap(inputA);
    const resultB = assessQueuePartitionRebalanceOverlap(inputB);

    expect(resultA).toEqual(resultB);
    expect(resultA.partitions.map((p) => p.partitionId)).toEqual(['p0', 'p1']);
    expect(resultA.regressionPartitionIds).toEqual(['p1']);
  });

  it('marks partial schedules and one-sided partitions as incomplete without inferring gaps', () => {
    const result = assessQueuePartitionRebalanceOverlap({
      window: { startMs: 0, endMs: 100 },
      base: snapshot('rev@base', [
        { partitionId: 'partial', intervals: [{ owner: 'c1', startMs: 0, endMs: 100 }] },
        { partitionId: 'only-base', intervals: [{ owner: 'c1', startMs: 0, endMs: 100 }] },
      ]),
      head: snapshot('rev@head', [
        {
          partitionId: 'partial',
          schedule: 'partial',
          intervals: [{ owner: 'c2', startMs: 60, endMs: 100 }],
        },
        { partitionId: 'only-head', intervals: [{ owner: 'c2', startMs: 0, endMs: 100 }] },
      ]),
    });

    expect(result.regressionPartitionIds).toEqual([]);
    expect(result.incompletePartitionIds).toEqual(['only-base', 'only-head', 'partial']);
    expect(result.partitions.map((p) => [p.partitionId, p.status, p.scheduleCoverage])).toEqual([
      ['only-base', 'incomplete-schedule', 'missing-in-head'],
      ['only-head', 'incomplete-schedule', 'missing-in-base'],
      ['partial', 'incomplete-schedule', 'partial-head'],
    ]);
    for (const partition of result.partitions) {
      expect(partition.newUnowned).toEqual([]);
      expect(partition.newOverlaps).toEqual([]);
    }
  });

  it('returns not-applicable when ownership mode does not explicitly require a single active consumer', () => {
    const multi = assessQueuePartitionRebalanceOverlap({
      window: { startMs: 0, endMs: 100 },
      base: snapshot(
        'rev@base',
        [{ partitionId: 'p0', intervals: [{ owner: 'c1', startMs: 0, endMs: 100 }] }],
        'multi-consumer',
      ),
      head: snapshot(
        'rev@head',
        [{ partitionId: 'p0', intervals: [{ owner: 'c1', startMs: 0, endMs: 100 }] }],
        'multi-consumer',
      ),
    });
    const unspecified = assessQueuePartitionRebalanceOverlap({
      window: { startMs: 0, endMs: 100 },
      base: snapshot('rev@base', []),
      head: snapshot('rev@head', [], 'unspecified'),
    });

    expect(multi.status).toBe('not-applicable');
    expect(multi.evidenceLevel).toBe('model_inferred');
    expect(multi.partitions).toEqual([]);
    expect(unspecified.status).toBe('not-applicable');
    expect(unspecified.evidenceLevel).toBe('model_inferred');
    expect(unspecified.partitions).toEqual([]);
  });

  it('handles huge finite windows without stepping through time', () => {
    const endMs = 1_000_000_000_000;
    const result = assessQueuePartitionRebalanceOverlap({
      window: { startMs: 0, endMs },
      base: snapshot('rev@base', [
        { partitionId: 'p0', intervals: [{ owner: 'c1', startMs: 0, endMs }] },
      ]),
      head: snapshot('rev@head', [
        {
          partitionId: 'p0',
          intervals: [
            { owner: 'c1', startMs: 0, endMs: 500_000_000_000 },
            { owner: 'c2', startMs: 500_000_000_005, endMs },
          ],
        },
      ]),
    });

    expect(result.partitions[0]).toMatchObject({
      status: 'regression',
      newUnowned: [{ startMs: 500_000_000_000, endMs: 500_000_000_005 }],
      summary: { newUnownedMs: 5 },
    });
  });

  it('enforces strict input validation and interval bounds', () => {
    expect(() =>
      assessQueuePartitionRebalanceOverlap({
        window: { startMs: 100, endMs: 100 },
        base: snapshot('rev@base', []),
        head: snapshot('rev@head', []),
      }),
    ).toThrow(/startMs must be less than endMs/);

    expect(() =>
      assessQueuePartitionRebalanceOverlap({
        window: { startMs: 0, endMs: 100 },
        base: snapshot('rev@base', [], 'single-active-consumer', {
          scope: 'billing',
          name: 'invoices',
        }),
        head: snapshot('rev@head', [], 'single-active-consumer', {
          scope: 'billing',
          name: 'payments',
        }),
      }),
    ).toThrow(/queue identity/);

    expect(() =>
      assessQueuePartitionRebalanceOverlap({
        window: { startMs: 0, endMs: 100 },
        base: snapshot('rev@base', [
          { partitionId: 'p0', intervals: [] },
          { partitionId: 'p0', intervals: [] },
        ]),
        head: snapshot('rev@head', []),
      }),
    ).toThrow(/duplicate partitionId/);

    expect(() =>
      assessQueuePartitionRebalanceOverlap({
        window: { startMs: 0, endMs: 100 },
        base: snapshot(
          'rev@base',
          Array.from({ length: QUEUE_PARTITION_REBALANCE_OVERLAP_MAX_PARTITIONS + 1 }, (_, i) => ({
            partitionId: `p${i}`,
            intervals: [],
          })),
        ),
        head: snapshot('rev@head', []),
      }),
    ).toThrow(/at most 128/);

    expect(() =>
      assessQueuePartitionRebalanceOverlap({
        window: { startMs: 0, endMs: 10_000 },
        base: snapshot('rev@base', [
          {
            partitionId: 'p0',
            intervals: Array.from(
              { length: QUEUE_PARTITION_REBALANCE_OVERLAP_MAX_INTERVALS_PER_PARTITION + 1 },
              (_, i) => ({ owner: 'c1', startMs: i, endMs: i + 1 }),
            ),
          },
        ]),
        head: snapshot('rev@head', []),
      }),
    ).toThrow(/at most 256/);

    const maxPerPartition = QUEUE_PARTITION_REBALANCE_OVERLAP_MAX_INTERVALS_PER_PARTITION;
    const partitionsNeeded =
      Math.floor(QUEUE_PARTITION_REBALANCE_OVERLAP_MAX_TOTAL_INTERVALS / maxPerPartition) + 1;
    expect(() =>
      assessQueuePartitionRebalanceOverlap({
        window: { startMs: 0, endMs: 10_000 },
        base: snapshot(
          'rev@base',
          Array.from({ length: partitionsNeeded }, (_, p) => ({
            partitionId: `p${p}`,
            intervals: Array.from({ length: maxPerPartition }, (_, i) => ({
              owner: 'c1',
              startMs: i,
              endMs: i + 1,
            })),
          })),
        ),
        head: snapshot('rev@head', []),
      }),
    ).toThrow(/total intervals/);

    expect(() =>
      assessQueuePartitionRebalanceOverlap({
        window: { startMs: 0, endMs: 100 },
        base: snapshot('rev@base', []),
        head: snapshot('rev@head', []),
        extra: true,
      }),
    ).toThrow(/unexpected fields/);
  });
});
