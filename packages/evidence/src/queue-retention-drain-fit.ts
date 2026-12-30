export interface QueueRetentionDrainFitObservation {
  readonly code:
    | 'empty-queue'
    | 'age-unknown'
    | 'capacity-missing'
    | 'already-expired'
    | 'within-retention'
    | 'projected-shortfall';
  readonly queue: { readonly scope: string; readonly name: string };
  readonly revision: string;
  readonly file: string;
  readonly line?: number;
  readonly evidenceLevel: 'model_inferred';
  readonly retentionMilliseconds: number;
  readonly oldestAgeMilliseconds?: number;
  readonly backlogMessages: number;
  readonly netDrainMessagesPerSecond?: number;
  readonly projectedDrainMilliseconds?: string;
  readonly remainingLifetimeMilliseconds?: string;
  readonly shortfallMilliseconds?: string;
  readonly explanation: string;
}

type RecordValue = Record<string, unknown>;

function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(message: string): never {
  throw new Error(`Invalid queue retention drain fit input: ${message}`);
}

function exactKeys(value: RecordValue, keys: readonly string[], label: string): void {
  if (Object.keys(value).length !== keys.length || keys.some((key) => !(key in value))) {
    fail(`${label} contains missing or unexpected fields`);
  }
}

function parseString(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) {
    fail(`${label} must be a non-empty string up to ${maxLength} characters`);
  }
  return value.trim();
}

function parseSafeInteger(value: unknown, label: string, minimum = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    fail(`${label} must be a safe integer greater than or equal to ${minimum}`);
  }
  return value;
}

function parseQueue(value: unknown, label: string): { scope: string; name: string } {
  if (!isRecord(value)) fail(`${label} must be an object`);
  exactKeys(value, ['scope', 'name'], label);
  return {
    scope: parseString(value.scope, `${label}.scope`, 512),
    name: parseString(value.name, `${label}.name`, 512),
  };
}

/** Project caller-supplied backlog drain against the oldest message's remaining retention. */
export function reviewQueueRetentionDrainFit(input: unknown): QueueRetentionDrainFitObservation {
  if (!isRecord(input)) fail('input must be an object');
  exactKeys(input, ['snapshot', 'capacity'], 'input');
  if (!isRecord(input.snapshot)) fail('snapshot must be an object');
  if (!isRecord(input.capacity)) fail('capacity must be an object');
  const snapshot = input.snapshot;
  const capacity = input.capacity;
  exactKeys(
    snapshot,
    ['queue', 'revision', 'location', 'retentionMilliseconds', 'oldestAge', 'backlogMessages'],
    'snapshot',
  );
  exactKeys(capacity, ['queue', 'revision', 'netDrainThroughput'], 'capacity');

  const queue = parseQueue(snapshot.queue, 'snapshot.queue');
  const capacityQueue = parseQueue(capacity.queue, 'capacity.queue');
  if (queue.scope !== capacityQueue.scope || queue.name !== capacityQueue.name) {
    fail('capacity queue identity does not match snapshot queue identity');
  }
  const revision = parseString(snapshot.revision, 'snapshot.revision', 256);
  if (parseString(capacity.revision, 'capacity.revision', 256) !== revision) {
    fail('capacity revision does not match snapshot revision');
  }

  if (!isRecord(snapshot.location)) fail('snapshot.location must be an object');
  if (
    Object.keys(snapshot.location).some((key) => key !== 'file' && key !== 'line') ||
    !('file' in snapshot.location)
  ) {
    fail('snapshot.location contains unexpected fields');
  }
  const file = parseString(snapshot.location.file, 'snapshot.location.file', 1024);
  const line =
    snapshot.location.line === undefined
      ? undefined
      : parseSafeInteger(snapshot.location.line, 'snapshot.location.line', 1);
  const retentionMilliseconds = parseSafeInteger(
    snapshot.retentionMilliseconds,
    'snapshot.retentionMilliseconds',
  );
  const backlogMessages = parseSafeInteger(snapshot.backlogMessages, 'snapshot.backlogMessages');

  let oldestAgeMilliseconds: number | undefined;
  if (!isRecord(snapshot.oldestAge)) fail('snapshot.oldestAge must be an object');
  if (snapshot.oldestAge.kind === 'known') {
    exactKeys(snapshot.oldestAge, ['kind', 'milliseconds'], 'snapshot.oldestAge');
    oldestAgeMilliseconds = parseSafeInteger(
      snapshot.oldestAge.milliseconds,
      'snapshot.oldestAge.milliseconds',
    );
  } else if (snapshot.oldestAge.kind === 'unknown') {
    exactKeys(snapshot.oldestAge, ['kind'], 'snapshot.oldestAge');
  } else {
    fail('snapshot.oldestAge.kind must be known or unknown');
  }

  let netDrainMessagesPerSecond: number | undefined;
  if (!isRecord(capacity.netDrainThroughput)) fail('capacity.netDrainThroughput must be an object');
  if (capacity.netDrainThroughput.kind === 'known') {
    exactKeys(capacity.netDrainThroughput, ['kind', 'messagesPerSecond'], 'netDrainThroughput');
    netDrainMessagesPerSecond = parseSafeInteger(
      capacity.netDrainThroughput.messagesPerSecond,
      'netDrainThroughput.messagesPerSecond',
      1,
    );
  } else if (capacity.netDrainThroughput.kind === 'missing') {
    exactKeys(capacity.netDrainThroughput, ['kind'], 'netDrainThroughput');
  } else {
    fail('capacity.netDrainThroughput.kind must be known or missing');
  }

  const common = {
    queue,
    revision,
    file,
    ...(line === undefined ? {} : { line }),
    evidenceLevel: 'model_inferred' as const,
    retentionMilliseconds,
    ...(oldestAgeMilliseconds === undefined ? {} : { oldestAgeMilliseconds }),
    backlogMessages,
    ...(netDrainMessagesPerSecond === undefined ? {} : { netDrainMessagesPerSecond }),
  };

  if (backlogMessages === 0) {
    return { ...common, code: 'empty-queue', explanation: 'The supplied queue backlog is empty.' };
  }
  if (oldestAgeMilliseconds === undefined) {
    return {
      ...common,
      code: 'age-unknown',
      explanation:
        'The oldest message age is unknown, so its remaining retention cannot be projected.',
    };
  }
  if (oldestAgeMilliseconds > retentionMilliseconds) {
    return {
      ...common,
      code: 'already-expired',
      remainingLifetimeMilliseconds: '0',
      explanation:
        'The supplied oldest age is beyond retention; this does not establish broker deletion or observed message loss.',
    };
  }
  if (netDrainMessagesPerSecond === undefined) {
    return {
      ...common,
      code: 'capacity-missing',
      explanation: 'No caller-supplied positive lower bound on net drain throughput is available.',
    };
  }

  const remaining = BigInt(Math.max(0, retentionMilliseconds - oldestAgeMilliseconds));
  const projected =
    (BigInt(backlogMessages) * 1000n + BigInt(netDrainMessagesPerSecond) - 1n) /
    BigInt(netDrainMessagesPerSecond);
  const projectionText = projected.toString();
  const remainingText = remaining.toString();
  const shortfall = projected > remaining ? projected - remaining : 0n;

  if (projected > remaining) {
    return {
      ...common,
      code: 'projected-shortfall',
      projectedDrainMilliseconds: projectionText,
      remainingLifetimeMilliseconds: remainingText,
      shortfallMilliseconds: shortfall.toString(),
      explanation:
        'Under the supplied constant net drain lower bound, projected full drain exceeds remaining oldest-message lifetime by this budget shortfall; this does not guarantee message loss.',
    };
  }
  return {
    ...common,
    code: 'within-retention',
    projectedDrainMilliseconds: projectionText,
    remainingLifetimeMilliseconds: remainingText,
    shortfallMilliseconds: '0',
    explanation:
      'Under the supplied net drain lower bound, projected full drain fits within the oldest message remaining lifetime.',
  };
}
