import {
  reviewQueueRetentionDrainFit,
  type QueueRetentionDrainFitObservation,
} from './queue-retention-drain-fit.js';

export const QUEUE_CONSUMER_PARTITION_FIT_MAX_PARTITIONS = 128;

export interface QueueConsumerPartitionFitObservation {
  readonly aggregate: QueueRetentionDrainFitObservation;
  readonly inventory: 'complete' | 'partial';
  readonly partitions: readonly {
    readonly id: string;
    readonly observation: QueueRetentionDrainFitObservation;
  }[];
  readonly shortfallPartitionIds: readonly string[];
  readonly concealedShortfall: boolean;
  readonly evidenceLevel: 'model_inferred';
  readonly explanation: string;
}

type RecordValue = Record<string, unknown>;

function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function invalid(message: string): never {
  throw new Error(`Invalid queue consumer partition fit input: ${message}`);
}

/** Compare aggregate fit with caller-normalized, independently serviced partitions. */
export function reviewQueueConsumerPartitionFit(
  input: unknown,
): QueueConsumerPartitionFitObservation {
  if (!isRecord(input)) invalid('input must be an object');
  const inputKeys = ['aggregate', 'inventory', 'partitions'];
  if (Object.keys(input).length !== inputKeys.length || inputKeys.some((key) => !(key in input))) {
    invalid('input contains missing or unexpected fields');
  }
  if (input.inventory !== 'complete' && input.inventory !== 'partial') {
    invalid('inventory must be complete or partial');
  }
  if (!Array.isArray(input.partitions)) invalid('partitions must be an array');
  if (input.partitions.length > QUEUE_CONSUMER_PARTITION_FIT_MAX_PARTITIONS) {
    invalid(
      `partitions must contain at most ${QUEUE_CONSUMER_PARTITION_FIT_MAX_PARTITIONS} entries`,
    );
  }

  const aggregate = reviewQueueRetentionDrainFit(input.aggregate);
  const seen = new Set<string>();
  const partitions = input.partitions.map((entry, index) => {
    if (!isRecord(entry)) invalid(`partitions[${index}] must be an object`);
    if (
      Object.keys(entry).length !== 3 ||
      !('id' in entry) ||
      !('snapshot' in entry) ||
      !('capacity' in entry)
    ) {
      invalid(`partitions[${index}] contains missing or unexpected fields`);
    }
    if (typeof entry.id !== 'string' || !entry.id.trim() || entry.id.length > 256) {
      invalid(`partitions[${index}].id must be a non-empty string up to 256 characters`);
    }
    const id = entry.id.trim();
    if (seen.has(id)) invalid(`duplicate partition identity ${id}`);
    seen.add(id);
    const observation = reviewQueueRetentionDrainFit({
      snapshot: entry.snapshot,
      capacity: entry.capacity,
    });
    if (
      observation.queue.scope !== aggregate.queue.scope ||
      observation.queue.name !== aggregate.queue.name ||
      observation.revision !== aggregate.revision
    ) {
      invalid(`partition ${id} queue identity or revision does not match aggregate`);
    }
    return { id, observation };
  });

  partitions.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  const shortfallPartitionIds = partitions
    .filter(({ observation }) => observation.code === 'projected-shortfall')
    .map(({ id }) => id);
  const concealedShortfall =
    aggregate.code === 'within-retention' && shortfallPartitionIds.length > 0;
  return {
    aggregate,
    inventory: input.inventory,
    partitions,
    shortfallPartitionIds,
    concealedShortfall,
    evidenceLevel: 'model_inferred',
    explanation: concealedShortfall
      ? 'The aggregate projection fits, but one or more independently bounded partitions project a retention shortfall; this is not observed message loss.'
      : 'Partition projections use only caller-supplied dedicated net drain bounds; missing shared capacity is not apportioned.',
  };
}
