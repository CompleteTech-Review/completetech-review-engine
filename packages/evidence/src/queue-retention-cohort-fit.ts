/** Offline FIFO queue retention projection over caller-supplied age cohorts. */
export const QUEUE_RETENTION_COHORT_FIT_MAX_COHORTS = 1_000;

export interface QueueRetentionCohortFitEntry {
  readonly ageMilliseconds?: number;
  readonly count: number;
  readonly cumulativeMessages: number;
  readonly projectedCompletionMilliseconds?: string;
  readonly remainingLifetimeMilliseconds?: string;
  readonly shortfallMilliseconds?: string;
  readonly status:
    | 'within-retention'
    | 'projected-shortfall'
    | 'already-expired'
    | 'age-unknown'
    | 'capacity-missing';
}

export interface QueueRetentionCohortFitObservation {
  readonly code:
    | 'empty-queue'
    | 'projected-shortfall'
    | 'already-expired'
    | 'capacity-missing'
    | 'age-incomplete'
    | 'within-retention';
  readonly queue: { readonly scope: string; readonly name: string };
  readonly revision: string;
  readonly file: string;
  readonly line?: number;
  readonly evidenceLevel: 'model_inferred';
  readonly retentionMilliseconds: number;
  readonly totalMessages: number;
  readonly netDrainMessagesPerSecond?: number;
  readonly cohorts: readonly QueueRetentionCohortFitEntry[];
  readonly firstShortfallAgeMilliseconds?: number;
  readonly unknownMessages?: number;
  readonly explanation: string;
}

type RecordValue = Record<string, unknown>;

function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(message: string): never {
  throw new Error(`Invalid queue retention cohort fit input: ${message}`);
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

/** Check cumulative FIFO completion at every known cohort deadline. */
export function reviewQueueRetentionCohortFit(input: unknown): QueueRetentionCohortFitObservation {
  if (!isRecord(input)) fail('input must be an object');
  exactKeys(input, ['snapshot', 'capacity'], 'input');
  if (!isRecord(input.snapshot) || !isRecord(input.capacity))
    fail('snapshot and capacity must be objects');
  const snapshot = input.snapshot;
  const capacity = input.capacity;
  exactKeys(
    snapshot,
    [
      'queue',
      'revision',
      'location',
      'retentionMilliseconds',
      'fifo',
      'ageInventory',
      'totalMessages',
      'cohorts',
    ],
    'snapshot',
  );
  exactKeys(capacity, ['queue', 'revision', 'netDrainThroughput'], 'capacity');

  const queue = parseQueue(snapshot.queue, 'snapshot.queue');
  const capacityQueue = parseQueue(capacity.queue, 'capacity.queue');
  if (queue.scope !== capacityQueue.scope || queue.name !== capacityQueue.name)
    fail('capacity queue identity does not match snapshot queue identity');
  const revision = parseString(snapshot.revision, 'snapshot.revision', 256);
  if (parseString(capacity.revision, 'capacity.revision', 256) !== revision)
    fail('capacity revision does not match snapshot revision');
  if (snapshot.fifo !== true) fail('an explicit FIFO assumption is required');
  if (snapshot.ageInventory !== 'complete' && snapshot.ageInventory !== 'partial')
    fail('ageInventory must be complete or partial');
  if (!isRecord(snapshot.location)) fail('snapshot.location must be an object');
  if (
    Object.keys(snapshot.location).some((key) => key !== 'file' && key !== 'line') ||
    !('file' in snapshot.location)
  )
    fail('snapshot.location contains unexpected fields');
  const file = parseString(snapshot.location.file, 'snapshot.location.file', 1024);
  const line =
    snapshot.location.line === undefined
      ? undefined
      : parseSafeInteger(snapshot.location.line, 'snapshot.location.line', 1);
  const retentionMilliseconds = parseSafeInteger(
    snapshot.retentionMilliseconds,
    'snapshot.retentionMilliseconds',
  );
  const totalMessages = parseSafeInteger(snapshot.totalMessages, 'snapshot.totalMessages');

  if (
    !Array.isArray(snapshot.cohorts) ||
    snapshot.cohorts.length > QUEUE_RETENTION_COHORT_FIT_MAX_COHORTS
  )
    fail(`cohorts must contain at most ${QUEUE_RETENTION_COHORT_FIT_MAX_COHORTS} entries`);
  const grouped = new Map<number, number>();
  let unknownMessages = 0;
  let previousAge = Number.POSITIVE_INFINITY;
  for (const [index, raw] of snapshot.cohorts.entries()) {
    if (!isRecord(raw)) fail(`cohorts[${index}] must be an object`);
    exactKeys(raw, ['age', 'count'], `cohorts[${index}]`);
    const count = parseSafeInteger(raw.count, `cohorts[${index}].count`, 1);
    if (!isRecord(raw.age)) fail(`cohorts[${index}].age must be an object`);
    if (raw.age.kind === 'known') {
      exactKeys(raw.age, ['kind', 'milliseconds'], `cohorts[${index}].age`);
      const age = parseSafeInteger(raw.age.milliseconds, `cohorts[${index}].age.milliseconds`);
      if (unknownMessages > 0) fail('known ages must precede unknown ages');
      if (age > previousAge) fail('cohorts must be ordered oldest-to-youngest');
      previousAge = age;
      const sum = (grouped.get(age) ?? 0) + count;
      if (!Number.isSafeInteger(sum)) fail('cohort count total is unsafe');
      grouped.set(age, sum);
    } else if (raw.age.kind === 'unknown') {
      exactKeys(raw.age, ['kind'], `cohorts[${index}].age`);
      if (snapshot.ageInventory !== 'partial') fail('unknown ages require a partial age inventory');
      unknownMessages += count;
      if (!Number.isSafeInteger(unknownMessages)) fail('unknown cohort count total is unsafe');
    } else fail(`cohorts[${index}].age.kind must be known or unknown`);
  }
  const knownMessages = [...grouped.values()].reduce((sum, count) => sum + count, 0);
  if (!Number.isSafeInteger(knownMessages) || knownMessages + unknownMessages !== totalMessages)
    fail('cohort counts must equal totalMessages');
  if (snapshot.ageInventory === 'complete' && unknownMessages !== 0)
    fail('complete age inventory cannot contain unknown ages');

  let netDrainMessagesPerSecond: number | undefined;
  if (!isRecord(capacity.netDrainThroughput)) fail('capacity.netDrainThroughput must be an object');
  if (capacity.netDrainThroughput.kind === 'known') {
    exactKeys(capacity.netDrainThroughput, ['kind', 'messagesPerSecond'], 'netDrainThroughput');
    netDrainMessagesPerSecond = parseSafeInteger(
      capacity.netDrainThroughput.messagesPerSecond,
      'netDrainThroughput.messagesPerSecond',
      1,
    );
  } else if (capacity.netDrainThroughput.kind === 'missing')
    exactKeys(capacity.netDrainThroughput, ['kind'], 'netDrainThroughput');
  else fail('capacity.netDrainThroughput.kind must be known or missing');

  const common = {
    queue,
    revision,
    file,
    ...(line === undefined ? {} : { line }),
    evidenceLevel: 'model_inferred' as const,
    retentionMilliseconds,
    totalMessages,
    ...(netDrainMessagesPerSecond === undefined ? {} : { netDrainMessagesPerSecond }),
  };
  if (totalMessages === 0)
    return {
      ...common,
      code: 'empty-queue',
      cohorts: [],
      explanation: 'The supplied queue inventory is empty.',
    };

  let cumulative = 0;
  let firstShortfallAgeMilliseconds: number | undefined;
  const cohorts: QueueRetentionCohortFitEntry[] = [...grouped.entries()].map(
    ([ageMilliseconds, count]) => {
      cumulative += count;
      if (ageMilliseconds > retentionMilliseconds)
        return {
          ageMilliseconds,
          count,
          cumulativeMessages: cumulative,
          status: 'already-expired',
        };
      const remaining = BigInt(retentionMilliseconds - ageMilliseconds);
      if (netDrainMessagesPerSecond === undefined)
        return {
          ageMilliseconds,
          count,
          cumulativeMessages: cumulative,
          remainingLifetimeMilliseconds: remaining.toString(),
          status: 'capacity-missing',
        };
      const rate = BigInt(netDrainMessagesPerSecond);
      const projected = (BigInt(cumulative) * 1000n + rate - 1n) / rate;
      const shortfall = projected > remaining ? projected - remaining : 0n;
      const status =
        shortfall > 0n ? ('projected-shortfall' as const) : ('within-retention' as const);
      if (status === 'projected-shortfall' && firstShortfallAgeMilliseconds === undefined)
        firstShortfallAgeMilliseconds = ageMilliseconds;
      return {
        ageMilliseconds,
        count,
        cumulativeMessages: cumulative,
        projectedCompletionMilliseconds: projected.toString(),
        remainingLifetimeMilliseconds: remaining.toString(),
        shortfallMilliseconds: shortfall.toString(),
        status,
      };
    },
  );
  if (unknownMessages > 0)
    cohorts.push({
      count: unknownMessages,
      cumulativeMessages: totalMessages,
      status: 'age-unknown',
    });
  const code =
    firstShortfallAgeMilliseconds !== undefined
      ? 'projected-shortfall'
      : cohorts.some((cohort) => cohort.status === 'already-expired')
        ? 'already-expired'
        : netDrainMessagesPerSecond === undefined
          ? 'capacity-missing'
          : unknownMessages > 0
            ? 'age-incomplete'
            : 'within-retention';
  return {
    ...common,
    code,
    cohorts,
    ...(firstShortfallAgeMilliseconds === undefined ? {} : { firstShortfallAgeMilliseconds }),
    ...(unknownMessages === 0 ? {} : { unknownMessages }),
    explanation:
      code === 'projected-shortfall'
        ? 'The first reported cohort misses its remaining deadline under the supplied constant FIFO net drain lower bound; this does not guarantee message loss.'
        : code === 'already-expired'
          ? 'At least one supplied cohort age exceeds retention; this does not establish broker deletion or observed message loss.'
          : code === 'capacity-missing'
            ? 'No caller-supplied positive lower bound on net drain throughput is available.'
            : code === 'age-incomplete'
              ? 'Some cohort ages are unknown, so the FIFO deadline comparison is incomplete.'
              : 'Every known cohort boundary fits under the supplied FIFO net drain lower bound.',
  };
}
