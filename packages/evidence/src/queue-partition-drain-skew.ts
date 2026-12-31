const MAX_ENTRIES = 128;
const MAX_ID_LENGTH = 256;

interface Partition {
  readonly id: string;
  readonly backlogMessages: number;
}

interface Assignment {
  readonly id: string;
  readonly messagesPerSecond: number;
  readonly partitions: readonly Partition[];
}

interface ConsumerDrain extends Assignment {
  readonly backlogMessages: string;
  readonly requiredMilliseconds: string;
}

function invalid(reason: string): never {
  throw new Error(`Invalid queue partition drain skew input: ${reason}`);
}

function record(value: unknown, keys: string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(value, key))
  )
    invalid(`expected exactly ${keys.join(', ')}`);
  return value as Record<string, unknown>;
}

function entries(value: unknown, label: string, minimum = 1): readonly unknown[] {
  if (!Array.isArray(value) || value.length < minimum || value.length > MAX_ENTRIES) {
    invalid(`${label} must contain ${minimum} to ${MAX_ENTRIES} entries`);
  }
  return value;
}

function identity(value: unknown): string {
  if (typeof value !== 'string' || value.length > MAX_ID_LENGTH || !value.trim()) {
    invalid(`expected a nonblank ID of at most ${MAX_ID_LENGTH} characters`);
  }
  return value.trim();
}

function integer(value: unknown, label: string, minimum = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    invalid(`${label} must be a safe integer of at least ${minimum}`);
  }
  return value;
}

function byId(a: { id: string }, b: { id: string }): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function duration(messages: bigint, rate: bigint): bigint {
  return (messages * 1000n + rate - 1n) / rate;
}

function parseSnapshot(value: unknown) {
  const snapshot = record(value, ['partitions', 'consumers']);
  const inventory = new Map<string, number>();
  for (const item of entries(snapshot.partitions, 'partitions')) {
    const partition = record(item, ['id', 'backlogMessages']);
    const id = identity(partition.id);
    if (inventory.has(id)) invalid('duplicate partition');
    inventory.set(id, integer(partition.backlogMessages, 'backlogMessages'));
  }

  const assigned = new Set<string>();
  const consumerIds = new Set<string>();
  const consumers: Assignment[] = [];
  for (const item of entries(snapshot.consumers, 'consumers')) {
    const consumer = record(item, ['id', 'messagesPerSecond', 'partitionIds']);
    const id = identity(consumer.id);
    if (consumerIds.has(id)) invalid('duplicate consumer');
    consumerIds.add(id);
    const messagesPerSecond = integer(consumer.messagesPerSecond, 'messagesPerSecond', 1);
    const partitions: Partition[] = [];
    for (const key of entries(consumer.partitionIds, 'partitionIds', 0)) {
      const partitionId = identity(key);
      const backlogMessages = inventory.get(partitionId);
      if (backlogMessages === undefined) invalid('unknown partition');
      if (assigned.has(partitionId)) invalid('partition assigned more than once');
      assigned.add(partitionId);
      partitions.push({ id: partitionId, backlogMessages });
    }
    consumers.push({ id, messagesPerSecond, partitions: partitions.sort(byId) });
  }
  if (assigned.size !== inventory.size) invalid('unassigned partition');
  return { inventory, consumers: consumers.sort(byId) };
}

function project(assignments: readonly Assignment[], deadline: bigint) {
  const consumers: ConsumerDrain[] = [];
  const limiting: ConsumerDrain[] = [];
  let totalMessages = 0n;
  let totalRate = 0n;
  let slowestWork = 0n;
  let slowestRate = 1n;
  for (const assignment of assignments) {
    const rate = BigInt(assignment.messagesPerSecond);
    const work = assignment.partitions.reduce(
      (sum, partition) => sum + BigInt(partition.backlogMessages),
      0n,
    );
    const drain = {
      ...assignment,
      backlogMessages: work.toString(),
      requiredMilliseconds: duration(work, rate).toString(),
    };
    consumers.push(drain);
    totalMessages += work;
    totalRate += rate;

    // Compare exact durations before rounding so near ties do not add false contributors.
    const difference = work * slowestRate - slowestWork * rate;
    if (difference > 0n) {
      limiting.length = 0;
      slowestWork = work;
      slowestRate = rate;
    }
    if (difference >= 0n) limiting.push(drain);
  }

  const required = duration(slowestWork, slowestRate);
  const aggregate = duration(totalMessages, totalRate);
  return {
    limiting,
    required,
    projection: {
      consumers,
      backlogMessages: totalMessages.toString(),
      messagesPerSecond: totalRate.toString(),
      aggregateRequiredMilliseconds: aggregate.toString(),
      aggregateFits: aggregate <= deadline,
      requiredMilliseconds: required.toString(),
      fits: required <= deadline,
    },
  };
}

/** Compare complete exclusive assignments for one queue under a shared drain deadline. */
export function compareQueuePartitionDrainSkew(input: unknown) {
  const data = record(input, ['queueId', 'deadlineMilliseconds', 'before', 'after']);
  const queueId = identity(data.queueId);
  const deadlineMilliseconds = integer(data.deadlineMilliseconds, 'deadlineMilliseconds');
  const deadline = BigInt(deadlineMilliseconds);
  const base = parseSnapshot(data.before);
  const head = parseSnapshot(data.after);
  if (
    base.inventory.size !== head.inventory.size ||
    [...base.inventory.keys()].some((id) => !head.inventory.has(id))
  ) {
    invalid('partition inventory differs between snapshots');
  }

  const before = project(base.consumers, deadline);
  const after = project(head.consumers, deadline);
  const evidenceLevel = 'model_inferred' as const;
  const newlyMissed = before.projection.fits && !after.projection.fits;
  const findings = newlyMissed
    ? after.limiting.map((consumer) => ({
        code: 'new-drain-deadline-miss' as const,
        limitingConsumerId: consumer.id,
        contributingPartitions: consumer.partitions.filter(
          (partition) => partition.backlogMessages > 0,
        ),
        requiredMilliseconds: consumer.requiredMilliseconds,
        shortfallMilliseconds: (after.required - deadline).toString(),
        aggregateFits: after.projection.aggregateFits,
        evidenceLevel,
      }))
    : [];

  return {
    queueId,
    deadlineMilliseconds,
    before: before.projection,
    after: after.projection,
    findings,
    evidenceLevel,
  };
}
