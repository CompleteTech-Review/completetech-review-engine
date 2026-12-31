import { describe, expect, it } from 'vitest';
import {
  compareQueuePartitionParallelism,
  QUEUE_PARTITION_PARALLELISM_VERSION,
  type QueueConsumerGroup,
} from '../src/queue-partition-parallelism.js';

const group = (patch: Partial<QueueConsumerGroup> = {}): QueueConsumerGroup => ({
  environment: 'prod',
  topic: 'orders',
  group: 'billing',
  assignment: 'exclusive',
  partitions: 8,
  replicas: 2,
  consumersPerReplica: 2,
  ...patch,
});

const compare = (before: QueueConsumerGroup[], after: QueueConsumerGroup[]) =>
  compareQueuePartitionParallelism({ before, after });

describe('compareQueuePartitionParallelism', () => {
  it('reports newly added replicas with before and after coordinates', () => {
    const result = compare([group()], [group({ replicas: 5 })]);
    expect(result.validatorVersion).toBe(QUEUE_PARTITION_PARALLELISM_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.observations).toEqual([
      expect.objectContaining({
        code: 'partition-shortfall',
        environment: 'prod',
        topic: 'orders',
        group: 'billing',
        before: {
          replicas: 2,
          consumersPerReplica: 2,
          partitions: 8,
          configuredConsumers: 4,
          activeConsumers: 4,
          idleSlots: 0,
        },
        after: {
          replicas: 5,
          consumersPerReplica: 2,
          partitions: 8,
          configuredConsumers: 10,
          activeConsumers: 8,
          idleSlots: 2,
        },
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('reports reduced partitions and computes unavoidable idle slots', () => {
    const result = compare(
      [group({ partitions: 10, replicas: 2, consumersPerReplica: 4 })],
      [group({ partitions: 5, replicas: 2, consumersPerReplica: 4 })],
    );
    expect(result.observations[0]).toMatchObject({
      code: 'partition-shortfall',
      after: { partitions: 5, configuredConsumers: 8, activeConsumers: 5, idleSlots: 3 },
    });
  });

  it('does not report exact fits and isolates groups and environments', () => {
    expect(compare([group({ partitions: 4 })], [group({ partitions: 4 })]).observations).toEqual(
      [],
    );
    expect(
      compare(
        [group()],
        [group({ environment: 'stage', replicas: 5 }), group({ group: 'shipping', replicas: 5 })],
      ).observations,
    ).toEqual([]);
  });

  it('requires exclusive assignment semantics and marks unknown modes inconclusive', () => {
    const result = compare(
      [group({ assignment: 'unknown' })],
      [group({ assignment: 'unknown', replicas: 8 })],
    );
    expect(result.observations).toEqual([
      expect.objectContaining({
        code: 'inconclusive',
        reason: 'unknown-assignment',
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('rejects invalid counts and conflicting inventories', () => {
    expect(() => compare([group({ partitions: 0 })], [group()])).toThrow(
      'invalid queue partition parallelism input',
    );
    expect(() => compare([group({ replicas: -1 })], [group()])).toThrow(
      'invalid queue partition parallelism input',
    );
    expect(() => compare([group()], [group(), group({ replicas: 3 })])).toThrow(
      'conflicting queue consumer group inventory',
    );
  });

  it('guards configured consumer products against safe integer overflow', () => {
    expect(() =>
      compare([group()], [group({ replicas: Number.MAX_SAFE_INTEGER, consumersPerReplica: 2 })]),
    ).toThrow('invalid queue partition parallelism input');
  });

  it('sorts observations deterministically and accepts exact repeated inventories', () => {
    const result = compare(
      [group({ group: 'z' }), group({ group: 'a' })],
      [group({ group: 'z', replicas: 5 }), group({ group: 'a', replicas: 5 })],
    );
    expect(result.observations.map((item) => item.group)).toEqual(['a', 'z']);
    expect(compare([group(), group()], [group(), group()]).observations).toEqual([]);
  });
});
