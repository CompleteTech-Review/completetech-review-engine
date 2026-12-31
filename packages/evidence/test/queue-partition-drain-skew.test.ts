import { describe, expect, it } from 'vitest';
import { compareQueuePartitionDrainSkew } from '../src/queue-partition-drain-skew.js';

const partition = (id: string, backlogMessages: number) => ({ id, backlogMessages });
const consumer = (id: string, messagesPerSecond: number, ...partitionIds: string[]) => ({
  id,
  messagesPerSecond,
  partitionIds,
});

const partitions = [partition('z', 4), partition('a', 2), partition('empty', 0)];
const balanced = {
  partitions,
  consumers: [consumer('fast', 4, 'z'), consumer('slow', 2, 'a', 'empty')],
};
const skewed = {
  partitions,
  consumers: [consumer('slow', 2, 'z', 'empty', 'a'), consumer('fast', 4)],
};
const input = {
  queueId: 'billing/invoices',
  deadlineMilliseconds: 1000,
  before: balanced,
  after: skewed,
};

describe('offline queue partition drain skew', () => {
  it('finds a new miss hidden by unchanged aggregate capacity and an idle consumer', () => {
    const result = compareQueuePartitionDrainSkew(input);
    const aggregate = {
      backlogMessages: '6',
      messagesPerSecond: '6',
      aggregateRequiredMilliseconds: '1000',
      aggregateFits: true,
    };
    expect(result).toMatchObject({
      queueId: input.queueId,
      deadlineMilliseconds: 1000,
      evidenceLevel: 'model_inferred',
      before: {
        ...aggregate,
        fits: true,
        requiredMilliseconds: '1000',
        consumers: [
          { id: 'fast', backlogMessages: '4', requiredMilliseconds: '1000' },
          { id: 'slow', backlogMessages: '2', requiredMilliseconds: '1000' },
        ],
      },
      after: {
        ...aggregate,
        fits: false,
        requiredMilliseconds: '3000',
        consumers: [
          { id: 'fast', backlogMessages: '0', requiredMilliseconds: '0', partitions: [] },
          { id: 'slow', backlogMessages: '6', requiredMilliseconds: '3000' },
        ],
      },
      findings: [
        {
          code: 'new-drain-deadline-miss',
          limitingConsumerId: 'slow',
          contributingPartitions: [partition('a', 2), partition('z', 4)],
          requiredMilliseconds: '3000',
          shortfallMilliseconds: '2000',
          aggregateFits: true,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('accepts exact equality and suppresses existing misses and improvements', () => {
    for (const [before, after] of [
      [balanced, balanced],
      [skewed, skewed],
      [skewed, balanced],
    ]) {
      expect(compareQueuePartitionDrainSkew({ ...input, before, after }).findings).toEqual([]);
    }
    expect(
      compareQueuePartitionDrainSkew({ ...input, deadlineMilliseconds: 3000 }).findings,
    ).toEqual([]);
  });

  it('finds skew with both consumers busy and no change in total work or rate', () => {
    const after = {
      partitions,
      consumers: [consumer('fast', 4, 'a'), consumer('slow', 2, 'z', 'empty')],
    };
    const result = compareQueuePartitionDrainSkew({ ...input, after });
    expect(result.after.consumers).toMatchObject([
      { id: 'fast', requiredMilliseconds: '500' },
      { id: 'slow', requiredMilliseconds: '2000' },
    ]);
    expect(result.findings).toMatchObject([
      {
        limitingConsumerId: 'slow',
        contributingPartitions: [partition('z', 4)],
        aggregateFits: true,
      },
    ]);
    expect(compareQueuePartitionDrainSkew({ ...input, before: after }).findings).toEqual([]);
  });

  it('accepts zero work at a zero deadline up to the inventory bounds', () => {
    const snapshot = {
      partitions: Array.from({ length: 128 }, (_, i) => partition(String(i), 0)),
      consumers: Array.from({ length: 128 }, (_, i) => consumer(String(i), 1, String(i))),
    };
    const data = { ...input, deadlineMilliseconds: 0, before: snapshot, after: snapshot };
    expect(compareQueuePartitionDrainSkew(data)).toMatchObject({
      after: { fits: true, requiredMilliseconds: '0', aggregateFits: true },
      findings: [],
    });
    snapshot.consumers.push(consumer('extra', 1));
    expect(() => compareQueuePartitionDrainSkew(data)).toThrow(/consumers.*128/);
    snapshot.consumers.pop();
    snapshot.partitions.push(partition('extra', 0));
    expect(() => compareQueuePartitionDrainSkew(data)).toThrow(/partitions.*128/);
  });

  it('sums before rounding and reports only the slowest consumers in stable order', () => {
    const after = {
      partitions: [partition('z', 2), partition('a', 2), partition('empty', 2)],
      consumers: [consumer('b', 6, 'z', 'a'), consumer('a', 3, 'empty')],
    };
    const before = {
      partitions: [...after.partitions],
      consumers: [consumer('all', 10, 'z', 'a', 'empty')],
    };
    const data = { ...input, deadlineMilliseconds: 666, before, after };
    const original = structuredClone(data);
    const result = compareQueuePartitionDrainSkew(data);
    expect(data).toEqual(original);
    expect(result.findings).toMatchObject([
      {
        limitingConsumerId: 'a',
        requiredMilliseconds: '667',
        shortfallMilliseconds: '1',
        aggregateFits: false,
      },
      {
        limitingConsumerId: 'b',
        requiredMilliseconds: '667',
        shortfallMilliseconds: '1',
        aggregateFits: false,
      },
    ]);
    for (const snapshot of [before, after]) {
      snapshot.partitions.reverse();
      snapshot.consumers.reverse();
      for (const item of snapshot.consumers) item.partitionIds.reverse();
    }
    expect(compareQueuePartitionDrainSkew(data)).toEqual(result);
  });

  it('isolates the longest drain even when other consumers miss by the same rounded millisecond', () => {
    const after = {
      partitions,
      consumers: [consumer('a', 1999, 'z'), consumer('b', 900, 'a', 'empty')],
    };
    const result = compareQueuePartitionDrainSkew({
      ...input,
      deadlineMilliseconds: 2,
      before: { partitions, consumers: [consumer('all', 3000, 'z', 'a', 'empty')] },
      after,
    });
    expect(result.findings).toMatchObject([{ limitingConsumerId: 'b', requiredMilliseconds: '3' }]);
  });

  it('keeps unsafe sums and products exact across a one-message boundary', () => {
    const max = Number.MAX_SAFE_INTEGER;
    const partitions = [partition('x', max), partition('y', 1)];
    const before = { partitions, consumers: [consumer('a', max, 'x'), consumer('b', max, 'y')] };
    const after = { partitions, consumers: [consumer('a', max, 'x', 'y'), consumer('b', max)] };
    const result = compareQueuePartitionDrainSkew({ ...input, before, after });
    expect(result.after).toMatchObject({
      backlogMessages: '9007199254740992',
      messagesPerSecond: '18014398509481982',
      requiredMilliseconds: '1001',
      aggregateFits: true,
    });
    expect(result.findings).toMatchObject([
      { limitingConsumerId: 'a', shortfallMilliseconds: '1' },
    ]);
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });

  it('preserves durations beyond the safe integer range', () => {
    const partitions = [partition('x', Number.MAX_SAFE_INTEGER)];
    const after = { partitions, consumers: [consumer('a', 1, 'x')] };
    const result = compareQueuePartitionDrainSkew({ ...input, before: after, after });
    expect(result.after.requiredMilliseconds).toBe('9007199254740991000');
  });

  it.each(['before', 'after'])('rejects incomplete or ambiguous %s assignments', (side) => {
    for (const consumers of [
      [consumer('a', 1, 'z', 'a')],
      [consumer('a', 1, 'z', 'a', 'empty'), consumer('b', 1, 'z')],
      [consumer('a', 1, 'z', 'a', 'empty', 'a')],
      [consumer('a', 1, 'z', 'a', 'empty', 'other')],
      [consumer('a', 1, 'z'), consumer('a', 1, 'a', 'empty')],
    ]) {
      expect(() =>
        compareQueuePartitionDrainSkew({ ...input, [side]: { partitions, consumers } }),
      ).toThrow(/partition|consumer/i);
    }
  });

  it('rejects mismatched inventories even when each assignment is locally complete', () => {
    const after = { partitions: [partition('z', 4)], consumers: [consumer('only', 1, 'z')] };
    expect(() => compareQueuePartitionDrainSkew({ ...input, after })).toThrow(/inventory/);
    const renamed = {
      partitions: [partition('x', 4), ...partitions.slice(1)],
      consumers: [consumer('only', 1, 'x', 'a', 'empty')],
    };
    expect(() => compareQueuePartitionDrainSkew({ ...input, after: renamed })).toThrow(/inventory/);
  });

  it('rejects malformed, duplicate and oversized inputs', () => {
    for (const after of [
      null,
      { ...balanced, inventory: 'partial' },
      { ...balanced, partitions: [...partitions, partition('a', 1)] },
      { ...balanced, consumers: [] },
      { ...balanced, consumers: [consumer(' ', 1, 'a', 'z', 'empty')] },
      { ...balanced, consumers: [consumer('x'.repeat(257), 1, 'a', 'z', 'empty')] },
      { ...balanced, partitions: [] },
      { ...balanced, partitions: [...partitions, partition(' z ', 1)] },
      {
        ...balanced,
        consumers: [consumer('a', 1, 'a', 'z', 'empty', ...Array<string>(126).fill('z'))],
      },
    ]) {
      expect(() => compareQueuePartitionDrainSkew({ ...input, after })).toThrow();
    }
    for (const value of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() =>
        compareQueuePartitionDrainSkew({ ...input, deadlineMilliseconds: value }),
      ).toThrow();
      const after = { ...balanced, partitions: [partition('z', value), ...partitions.slice(1)] };
      expect(() => compareQueuePartitionDrainSkew({ ...input, after })).toThrow();
    }
    for (const rate of [0, -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
      const after = { partitions, consumers: [consumer('a', rate, 'z', 'a', 'empty')] };
      expect(() => compareQueuePartitionDrainSkew({ ...input, after })).toThrow();
    }
    expect(() =>
      compareQueuePartitionDrainSkew({ ...input, evidenceLevel: 'runtime_verified' }),
    ).toThrow();
  });
});
