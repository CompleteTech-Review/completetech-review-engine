import { describe, expect, it } from 'vitest';
import { reviewQueueConsumerPartitionFit } from '../src/queue-consumer-partition-fit.js';

const partition = (
  id: string,
  backlog: number,
  throughput = 1,
): { id: string; snapshot: Record<string, unknown>; capacity: Record<string, unknown> } => ({
  id,
  snapshot: {
    queue: { scope: 'billing', name: 'invoices' },
    revision: 'queue@head02',
    location: { file: 'queues.yaml', line: 12 },
    retentionMilliseconds: 10_000,
    oldestAge: { kind: 'known', milliseconds: 2_000 },
    backlogMessages: backlog,
  },
  capacity: {
    queue: { scope: 'billing', name: 'invoices' },
    revision: 'queue@head02',
    netDrainThroughput: { kind: 'known', messagesPerSecond: throughput },
  },
});

const aggregate = {
  snapshot: {
    queue: { scope: 'billing', name: 'invoices' },
    revision: 'queue@head02',
    location: { file: 'queues.yaml' },
    retentionMilliseconds: 10_000,
    oldestAge: { kind: 'known', milliseconds: 2_000 },
    backlogMessages: 5,
  },
  capacity: {
    queue: { scope: 'billing', name: 'invoices' },
    revision: 'queue@head02',
    netDrainThroughput: { kind: 'known', messagesPerSecond: 1 },
  },
};

describe('offline queue consumer partition fit', () => {
  it('finds a partition shortfall hidden by an aggregate fit under asymmetric load', () => {
    const result = reviewQueueConsumerPartitionFit({
      aggregate,
      inventory: 'complete',
      partitions: [partition('hot', 9, 1), partition('quiet', 1, 1)],
    });
    expect(result.aggregate.code).toBe('within-retention');
    expect(result.shortfallPartitionIds).toEqual(['hot']);
    expect(result.concealedShortfall).toBe(true);
  });

  it('preserves the equal lifetime boundary as a fit', () => {
    const equal = partition('equal', 5, 1);
    equal.snapshot.oldestAge = { kind: 'known', milliseconds: 5_000 };
    expect(
      reviewQueueConsumerPartitionFit({ aggregate, inventory: 'complete', partitions: [equal] })
        .partitions[0]?.observation.code,
    ).toBe('within-retention');
  });

  it('accepts empty and partial inventories and preserves unknown and expired outcomes', () => {
    expect(
      reviewQueueConsumerPartitionFit({ aggregate, inventory: 'complete', partitions: [] })
        .partitions,
    ).toEqual([]);
    const unknown = partition('unknown', 1);
    unknown.snapshot.oldestAge = { kind: 'unknown' };
    const expired = partition('expired', 1);
    expired.snapshot.oldestAge = { kind: 'known', milliseconds: 10_001 };
    const missingCapacity = partition('missing-capacity', 1);
    missingCapacity.capacity.netDrainThroughput = { kind: 'missing' };
    expect(
      reviewQueueConsumerPartitionFit({
        aggregate,
        inventory: 'partial',
        partitions: [unknown, expired, missingCapacity],
      }),
    ).toMatchObject({
      inventory: 'partial',
      partitions: [
        { id: 'expired', observation: { code: 'already-expired' } },
        { id: 'missing-capacity', observation: { code: 'capacity-missing' } },
        { id: 'unknown', observation: { code: 'age-unknown' } },
      ],
    });
  });

  it('rejects duplicate identities and oversized inventories', () => {
    expect(() =>
      reviewQueueConsumerPartitionFit({
        aggregate,
        inventory: 'complete',
        partitions: [partition('same', 1), partition('same', 2)],
      }),
    ).toThrow(/duplicate partition identity/);
    expect(() =>
      reviewQueueConsumerPartitionFit({
        aggregate,
        inventory: 'complete',
        partitions: Array.from({ length: 129 }, (_, index) => partition(`p${index}`, 0)),
      }),
    ).toThrow(/at most 128/);
  });

  it('is deterministic when caller input order changes', () => {
    const partitions = [partition('z', 9), partition('a', 1)];
    expect(
      reviewQueueConsumerPartitionFit({ aggregate, inventory: 'partial', partitions }),
    ).toEqual(
      reviewQueueConsumerPartitionFit({
        aggregate,
        inventory: 'partial',
        partitions: [...partitions].reverse(),
      }),
    );
  });
});
