/** Offline comparison of configured queue consumer parallelism and topic partitions. */
export const QUEUE_PARTITION_PARALLELISM_VERSION = '1.0.0';

const MAX_GROUPS = 500;
const MAX_IDENTITY_LENGTH = 128;

export interface QueueConsumerGroup {
  readonly environment: string;
  readonly topic: string;
  readonly group: string;
  /** Only `exclusive` guarantees one consumer owns each partition at a time. */
  readonly assignment: string;
  readonly partitions: number;
  readonly replicas: number;
  readonly consumersPerReplica: number;
}

export interface CompareQueuePartitionParallelismInput {
  readonly before: readonly QueueConsumerGroup[];
  readonly after: readonly QueueConsumerGroup[];
}

export interface QueueParallelismCoordinates {
  readonly replicas: number;
  readonly consumersPerReplica: number;
  readonly partitions: number;
  readonly configuredConsumers: number;
  readonly activeConsumers: number;
  readonly idleSlots: number;
}

export type QueuePartitionParallelismObservation =
  | {
      readonly code: 'partition-shortfall';
      readonly environment: string;
      readonly topic: string;
      readonly group: string;
      readonly before: QueueParallelismCoordinates;
      readonly after: QueueParallelismCoordinates;
      readonly evidenceLevel: 'model_inferred';
      readonly explanation: string;
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'unknown-assignment';
      readonly environment: string;
      readonly topic: string;
      readonly group: string;
      readonly evidenceLevel: 'model_inferred';
      readonly explanation: string;
    };

function fail(): never {
  throw new Error('invalid queue partition parallelism input');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validIdentity(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_IDENTITY_LENGTH &&
    value.trim() === value
  );
}

function validPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function groupKey(group: Pick<QueueConsumerGroup, 'environment' | 'topic' | 'group'>): string {
  return JSON.stringify([group.environment, group.topic, group.group]);
}

function inventory(value: unknown): Map<string, QueueConsumerGroup> {
  if (!Array.isArray(value) || value.length > MAX_GROUPS) fail();
  const result = new Map<string, QueueConsumerGroup>();
  for (const candidate of value) {
    if (
      !isRecord(candidate) ||
      Object.keys(candidate).some(
        (key) =>
          ![
            'environment',
            'topic',
            'group',
            'assignment',
            'partitions',
            'replicas',
            'consumersPerReplica',
          ].includes(key),
      ) ||
      !validIdentity(candidate.environment) ||
      !validIdentity(candidate.topic) ||
      !validIdentity(candidate.group) ||
      !validIdentity(candidate.assignment) ||
      !validPositiveInteger(candidate.partitions) ||
      !validPositiveInteger(candidate.replicas) ||
      !validPositiveInteger(candidate.consumersPerReplica)
    ) {
      fail();
    }
    const configuredConsumers = candidate.replicas * candidate.consumersPerReplica;
    if (!Number.isSafeInteger(configuredConsumers)) fail();
    const parsed: QueueConsumerGroup = {
      environment: candidate.environment,
      topic: candidate.topic,
      group: candidate.group,
      assignment: candidate.assignment,
      partitions: candidate.partitions,
      replicas: candidate.replicas,
      consumersPerReplica: candidate.consumersPerReplica,
    };
    const key = groupKey(parsed);
    const existing = result.get(key);
    if (
      existing &&
      (existing.assignment !== parsed.assignment ||
        existing.partitions !== parsed.partitions ||
        existing.replicas !== parsed.replicas ||
        existing.consumersPerReplica !== parsed.consumersPerReplica)
    ) {
      throw new Error('conflicting queue consumer group inventory');
    }
    if (!existing) result.set(key, parsed);
  }
  return result;
}

function coordinates(group: QueueConsumerGroup): QueueParallelismCoordinates {
  const configuredConsumers = group.replicas * group.consumersPerReplica;
  return {
    replicas: group.replicas,
    consumersPerReplica: group.consumersPerReplica,
    partitions: group.partitions,
    configuredConsumers,
    activeConsumers: Math.min(configuredConsumers, group.partitions),
    idleSlots: Math.max(0, configuredConsumers - group.partitions),
  };
}

/**
 * Compares bounded, caller-normalized inventories for the same environment,
 * topic and consumer group. It infers only the exclusive-assignment partition cap.
 */
export function compareQueuePartitionParallelism(input: unknown): {
  readonly validatorVersion: typeof QUEUE_PARTITION_PARALLELISM_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly observations: readonly QueuePartitionParallelismObservation[];
} {
  if (!isRecord(input) || Object.keys(input).some((key) => key !== 'before' && key !== 'after'))
    fail();
  const before = inventory(input.before);
  const after = inventory(input.after);
  const observations: QueuePartitionParallelismObservation[] = [];
  const keys = [...before.keys()]
    .filter((key) => after.has(key))
    .sort((a, b) => {
      const left = before.get(a)!;
      const right = before.get(b)!;
      return (
        compare(left.environment, right.environment) ||
        compare(left.topic, right.topic) ||
        compare(left.group, right.group)
      );
    });
  for (const key of keys) {
    const oldGroup = before.get(key)!;
    const newGroup = after.get(key)!;
    if (oldGroup.assignment !== 'exclusive' || newGroup.assignment !== 'exclusive') {
      observations.push({
        code: 'inconclusive',
        reason: 'unknown-assignment',
        environment: newGroup.environment,
        topic: newGroup.topic,
        group: newGroup.group,
        evidenceLevel: 'model_inferred',
        explanation:
          'Partition parallelism requires explicit exclusive assignment semantics in both inventories.',
      });
      continue;
    }
    const afterCoordinates = coordinates(newGroup);
    if (afterCoordinates.idleSlots === 0) continue;
    observations.push({
      code: 'partition-shortfall',
      environment: newGroup.environment,
      topic: newGroup.topic,
      group: newGroup.group,
      before: coordinates(oldGroup),
      after: afterCoordinates,
      evidenceLevel: 'model_inferred',
      explanation:
        'Configured consumer slots exceed available partitions, so some slots cannot own a partition concurrently.',
    });
  }
  return {
    validatorVersion: QUEUE_PARTITION_PARALLELISM_VERSION,
    evidenceLevel: 'model_inferred',
    observations,
  };
}
