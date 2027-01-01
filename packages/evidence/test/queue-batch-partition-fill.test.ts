import { describe, expect, it } from 'vitest';
import { reviewQueueBatchPartitionFill } from '../src/queue-batch-partition-fill.js';

const entry = (name: string, overrides: Record<string, unknown> = {}) => ({
  scope: 'billing',
  name,
  revision: 'queues@head01',
  location: { file: 'queues.yaml', line: 12 },
  partitions: ['p0', 'p1'],
  routingCycle: ['p0', 'p1'],
  startPosition: 0,
  minimumBatchSize: 3,
  arrivalIntervalMilliseconds: 100,
  flushTimeoutMilliseconds: 350,
  ...overrides,
});

const review = (queues: unknown[]) => reviewQueueBatchPartitionFill({ queues });

describe('offline queue batch partition fill time', () => {
  it('computes per-partition fill from first arrival and matches single-queue baseline for one partition', () => {
    const result = review([
      entry('single-partition', {
        partitions: ['only'],
        routingCycle: ['only'],
        minimumBatchSize: 4,
        arrivalIntervalMilliseconds: 100,
        flushTimeoutMilliseconds: 250,
      }),
    ]).observations[0]!;

    expect(result).toMatchObject({
      code: 'partition-timeout',
      evidenceLevel: 'model_inferred',
      aggregateFeasiblePartitionTimeout: false,
      aggregate: {
        code: 'timeout-before-batch',
        earliestFullBatchMilliseconds: '300',
        accumulatedStrictlyBeforeTimeout: '3',
      },
      routingSchedule: {
        mode: 'deterministic-round-robin',
        configuredCycle: ['only'],
        startPosition: 0,
        effectiveCycle: ['only'],
        cycleLength: 1,
      },
      partitions: [
        {
          partition: 'only',
          code: 'timeout-before-batch',
          occurrencesPerCycle: 1,
          firstArrivalMilliseconds: '0',
          fillDurationFromFirstArrivalMilliseconds: '300',
          earliestFullBatchGlobalMilliseconds: '300',
          accumulatedStrictlyBeforeTimeout: '3',
        },
      ],
    });
  });

  it('reports when aggregate fill looks feasible but a skewed partition times out', () => {
    const result = review([
      entry('skewed', {
        partitions: ['hot', 'cold'],
        routingCycle: ['hot', 'hot', 'hot', 'cold'],
        minimumBatchSize: 3,
        arrivalIntervalMilliseconds: 100,
        flushTimeoutMilliseconds: 500,
      }),
    ]).observations[0]!;

    expect(result).toMatchObject({
      code: 'aggregate-feasible-partition-timeout',
      aggregateFeasiblePartitionTimeout: true,
      timedOutPartitions: ['cold'],
      absentPartitions: [],
      aggregate: {
        code: 'batch-before-timeout',
        earliestFullBatchMilliseconds: '200',
        accumulatedStrictlyBeforeTimeout: '5',
      },
    });
    const byPartition = new Map(result.partitions!.map((p) => [p.partition, p]));
    expect(byPartition.get('hot')).toMatchObject({
      code: 'batch-before-timeout',
      occurrencesPerCycle: 3,
      firstArrivalMilliseconds: '0',
      fillDurationFromFirstArrivalMilliseconds: '200',
      earliestFullBatchGlobalMilliseconds: '200',
      accumulatedStrictlyBeforeTimeout: '4',
    });
    expect(byPartition.get('cold')).toMatchObject({
      code: 'timeout-before-batch',
      occurrencesPerCycle: 1,
      firstArrivalMilliseconds: '300',
      fillDurationFromFirstArrivalMilliseconds: '800',
      earliestFullBatchGlobalMilliseconds: '1100',
      accumulatedStrictlyBeforeTimeout: '2',
    });
  });

  it('handles noncontiguous repeated destinations using cycle arithmetic', () => {
    const result = review([
      entry('noncontiguous', {
        partitions: ['a', 'b', 'c'],
        routingCycle: ['a', 'b', 'a', 'c'],
        minimumBatchSize: 5,
        arrivalIntervalMilliseconds: 100,
        flushTimeoutMilliseconds: 800,
      }),
    ]).observations[0]!;

    const byPartition = new Map(result.partitions!.map((p) => [p.partition, p]));
    // a lands at indices 0, 2, 4, 6, 8 -> fill duration from index 0 is 800ms (tie)
    expect(byPartition.get('a')).toMatchObject({
      code: 'tie',
      occurrencesPerCycle: 2,
      firstArrivalMilliseconds: '0',
      fillDurationFromFirstArrivalMilliseconds: '800',
      earliestFullBatchGlobalMilliseconds: '800',
      accumulatedStrictlyBeforeTimeout: '4',
    });
    // b lands at indices 1, 5, 9, 13, 17 -> fill duration from index 1 is 1600ms
    expect(byPartition.get('b')).toMatchObject({
      code: 'timeout-before-batch',
      occurrencesPerCycle: 1,
      firstArrivalMilliseconds: '100',
      fillDurationFromFirstArrivalMilliseconds: '1600',
      earliestFullBatchGlobalMilliseconds: '1700',
      accumulatedStrictlyBeforeTimeout: '2',
    });
    // c lands at indices 3, 7, 11, 15, 19 -> fill duration from index 3 is 1600ms
    expect(byPartition.get('c')).toMatchObject({
      code: 'timeout-before-batch',
      occurrencesPerCycle: 1,
      firstArrivalMilliseconds: '300',
      fillDurationFromFirstArrivalMilliseconds: '1600',
      earliestFullBatchGlobalMilliseconds: '1900',
      accumulatedStrictlyBeforeTimeout: '2',
    });
  });

  it('rotates the routing cycle from the specified start position', () => {
    const result = review([
      entry('rotated', {
        partitions: ['a', 'b', 'c'],
        routingCycle: ['a', 'b', 'a', 'c'],
        startPosition: 2,
        minimumBatchSize: 3,
        arrivalIntervalMilliseconds: 100,
        flushTimeoutMilliseconds: 500,
      }),
    ]).observations[0]!;

    // Rotated from index 2: ['a', 'c', 'a', 'b']
    expect(result.routingSchedule).toEqual({
      mode: 'deterministic-round-robin',
      configuredCycle: ['a', 'b', 'a', 'c'],
      startPosition: 2,
      effectiveCycle: ['a', 'c', 'a', 'b'],
      cycleLength: 4,
    });
    const byPartition = new Map(result.partitions!.map((p) => [p.partition, p]));
    expect(byPartition.get('a')).toMatchObject({
      firstArrivalMilliseconds: '0',
      fillDurationFromFirstArrivalMilliseconds: '400',
    });
    expect(byPartition.get('c')).toMatchObject({
      firstArrivalMilliseconds: '100',
      fillDurationFromFirstArrivalMilliseconds: '800',
    });
    expect(byPartition.get('b')).toMatchObject({
      firstArrivalMilliseconds: '300',
      fillDurationFromFirstArrivalMilliseconds: '800',
    });

    // Rotating to startPosition 1 changes a's relative gap sequence from [0,2,4,...] to [0,1,4,...]
    const asymmetric = review([
      entry('rotated-gap', {
        partitions: ['a', 'b', 'c'],
        routingCycle: ['a', 'b', 'c', 'a'],
        startPosition: 1,
        minimumBatchSize: 2,
        arrivalIntervalMilliseconds: 100,
        flushTimeoutMilliseconds: 250,
      }),
    ]).observations[0]!;
    // Effective cycle: ['b', 'c', 'a', 'a'] -> a lands at 2, 3 (gap 100ms)
    expect(asymmetric.routingSchedule?.effectiveCycle).toEqual(['b', 'c', 'a', 'a']);
    const asymA = asymmetric.partitions!.find((p) => p.partition === 'a')!;
    expect(asymA).toMatchObject({
      code: 'batch-before-timeout',
      firstArrivalMilliseconds: '200',
      fillDurationFromFirstArrivalMilliseconds: '100',
      earliestFullBatchGlobalMilliseconds: '300',
      accumulatedStrictlyBeforeTimeout: '2',
    });
  });

  it('reports exact ties and excludes the timeout instant from strict counts', () => {
    const result = review([
      entry('tie', {
        partitions: ['p0', 'p1'],
        routingCycle: ['p0', 'p1'],
        minimumBatchSize: 3,
        arrivalIntervalMilliseconds: 100,
        flushTimeoutMilliseconds: 400,
      }),
    ]).observations[0]!;

    expect(result).toMatchObject({
      code: 'tie',
      aggregateFeasiblePartitionTimeout: false,
      aggregate: {
        code: 'batch-before-timeout',
        earliestFullBatchMilliseconds: '200',
        accumulatedStrictlyBeforeTimeout: '4',
      },
    });
    for (const partition of result.partitions!) {
      expect(partition).toMatchObject({
        code: 'tie',
        fillDurationFromFirstArrivalMilliseconds: '400',
        accumulatedStrictlyBeforeTimeout: '2',
      });
    }
  });

  it('reports absent partitions that never appear in the routing cycle', () => {
    const result = review([
      entry('absent', {
        partitions: ['p0', 'p1', 'orphan'],
        routingCycle: ['p0', 'p1'],
        minimumBatchSize: 2,
        arrivalIntervalMilliseconds: 100,
        flushTimeoutMilliseconds: 500,
      }),
    ]).observations[0]!;

    expect(result).toMatchObject({
      code: 'absent-partition',
      absentPartitions: ['orphan'],
      timedOutPartitions: [],
    });
    const orphan = result.partitions!.find((p) => p.partition === 'orphan')!;
    expect(orphan).toEqual({
      partition: 'orphan',
      code: 'absent-from-cycle',
      occurrencesPerCycle: 0,
      accumulatedStrictlyBeforeTimeout: '0',
    });
  });

  it('fills a one-message batch immediately and treats zero timeout as a tie', () => {
    const nonZero = review([
      entry('one', {
        minimumBatchSize: 1,
        flushTimeoutMilliseconds: 100,
      }),
    ]).observations[0]!;
    expect(nonZero.code).toBe('batch-before-timeout');
    expect(nonZero.partitions![0]).toMatchObject({
      code: 'batch-before-timeout',
      fillDurationFromFirstArrivalMilliseconds: '0',
      earliestFullBatchGlobalMilliseconds: '0',
      accumulatedStrictlyBeforeTimeout: '1',
    });

    const zero = review([
      entry('one-zero', {
        minimumBatchSize: 1,
        flushTimeoutMilliseconds: 0,
      }),
    ]).observations[0]!;
    expect(zero.code).toBe('tie');
    expect(zero.partitions![0]).toMatchObject({
      code: 'tie',
      fillDurationFromFirstArrivalMilliseconds: '0',
      accumulatedStrictlyBeforeTimeout: '0',
    });
  });

  it('uses exact cycle arithmetic for large batch sizes beyond safe Number products', () => {
    const result = review([
      entry('large', {
        partitions: ['hot', 'cold'],
        routingCycle: ['hot', 'hot', 'cold'],
        minimumBatchSize: Number.MAX_SAFE_INTEGER,
        arrivalIntervalMilliseconds: Number.MAX_SAFE_INTEGER,
        flushTimeoutMilliseconds: Number.MAX_SAFE_INTEGER,
      }),
    ]).observations[0]!;

    // For cold: occurrencesPerCycle = 1, cycleLength = 3
    // fillDuration = (MAX_SAFE_INTEGER - 1) * 3 * MAX_SAFE_INTEGER
    const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
    const expectedColdFill = (maxSafe - 1n) * 3n * maxSafe;
    const cold = result.partitions!.find((p) => p.partition === 'cold')!;
    expect(cold).toMatchObject({
      code: 'timeout-before-batch',
      fillDurationFromFirstArrivalMilliseconds: expectedColdFill.toString(),
      accumulatedStrictlyBeforeTimeout: '1',
    });
  });

  it('marks incomplete settings and sorts observations deterministically', () => {
    const complete = entry('a');
    const incomplete = {
      scope: 'billing',
      name: 'b',
      revision: 'queues@head01',
      location: { file: 'queues.yaml' },
      partitions: ['p0'],
      routingCycle: ['p0'],
      startPosition: 0,
      minimumBatchSize: 2,
    };
    const forward = review([incomplete, complete]);
    const reverse = review([complete, incomplete]);
    expect(forward).toEqual(reverse);
    expect(forward.observations[1]).toMatchObject({
      code: 'incomplete-settings',
      queue: { scope: 'billing', name: 'b' },
      evidenceLevel: 'model_inferred',
    });
  });

  it('rejects invalid inputs, unknown destinations, out-of-range start positions, duplicates and extra keys', () => {
    for (const bad of [
      entry('empty-partitions', { partitions: [] }),
      entry('dup-partitions', { partitions: ['p0', 'p0'], routingCycle: ['p0'] }),
      entry('empty-cycle', { routingCycle: [] }),
      entry('unknown-dest', { routingCycle: ['p0', 'unknown'] }),
      entry('neg-start', { startPosition: -1 }),
      entry('oob-start', { startPosition: 2 }),
      entry('bad-batch', { minimumBatchSize: 0 }),
      entry('bad-interval', { arrivalIntervalMilliseconds: 0 }),
      entry('bad-timeout', { flushTimeoutMilliseconds: Number.MAX_SAFE_INTEGER + 1 }),
      entry('bad-line', { location: { file: 'queues.yaml', line: 0 } }),
      { ...entry('extra'), unexpected: true },
      { ...entry('missing-scope'), scope: undefined },
    ]) {
      expect(() => review([bad])).toThrow();
    }
    expect(() => review([entry('dup'), entry('dup')])).toThrow(/Duplicate/);
    expect(() => reviewQueueBatchPartitionFill({ queues: [], extra: true })).toThrow(/unexpected/);
  });
});
