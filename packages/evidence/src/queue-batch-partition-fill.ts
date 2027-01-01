type RecordValue = Record<string, unknown>;

export type QueueBatchComparisonCode = 'batch-before-timeout' | 'timeout-before-batch' | 'tie';

export interface QueueBatchPartitionFillSchedule {
  readonly mode: 'deterministic-round-robin';
  readonly configuredCycle: readonly string[];
  readonly startPosition: number;
  readonly effectiveCycle: readonly string[];
  readonly cycleLength: number;
}

export interface QueueBatchPartitionFillAggregate {
  readonly code: QueueBatchComparisonCode;
  readonly earliestFullBatchMilliseconds: string;
  readonly accumulatedStrictlyBeforeTimeout: string;
}

export interface QueueBatchPartitionFillEntry {
  readonly partition: string;
  readonly code: QueueBatchComparisonCode | 'absent-from-cycle';
  readonly occurrencesPerCycle: number;
  readonly firstArrivalMilliseconds?: string;
  readonly fillDurationFromFirstArrivalMilliseconds?: string;
  readonly earliestFullBatchGlobalMilliseconds?: string;
  readonly accumulatedStrictlyBeforeTimeout: string;
}

export interface QueueBatchPartitionFillObservation {
  readonly code:
    | 'batch-before-timeout'
    | 'tie'
    | 'absent-partition'
    | 'partition-timeout'
    | 'aggregate-feasible-partition-timeout'
    | 'incomplete-settings';
  readonly queue: { readonly scope: string; readonly name: string };
  readonly revision: string;
  readonly file: string;
  readonly line?: number;
  readonly evidenceLevel: 'model_inferred';
  readonly routingSchedule: QueueBatchPartitionFillSchedule;
  readonly minimumBatchSize?: number;
  readonly arrivalIntervalMilliseconds?: string;
  readonly flushTimeoutMilliseconds?: string;
  readonly aggregate?: QueueBatchPartitionFillAggregate;
  readonly aggregateFeasiblePartitionTimeout?: boolean;
  readonly timedOutPartitions?: readonly string[];
  readonly absentPartitions?: readonly string[];
  readonly partitions?: readonly QueueBatchPartitionFillEntry[];
  readonly explanation: string;
}

const MAX_ENTRIES = 1_000;
const MAX_PARTITIONS = 1_000;
const MAX_CYCLE_LENGTH = 1_000;

function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(message: string): never {
  throw new Error(`Invalid queue batch partition fill input: ${message}`);
}

function exactKeys(value: RecordValue, keys: readonly string[], label: string): void {
  if (Object.keys(value).length !== keys.length || keys.some((key) => !(key in value))) {
    fail(`${label} contains missing or unexpected fields`);
  }
}

function parseString(value: unknown, label: string, maximum: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) {
    fail(`${label} must be a non-empty string up to ${maximum} characters`);
  }
  return value.trim();
}

function parseSafeInteger(value: unknown, label: string, minimum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    fail(`${label} must be a safe integer greater than or equal to ${minimum}`);
  }
  return value;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareDuration(duration: bigint, timeout: bigint): QueueBatchComparisonCode {
  if (duration < timeout) return 'batch-before-timeout';
  if (duration > timeout) return 'timeout-before-batch';
  return 'tie';
}

function parsePartitions(value: unknown, label: string): readonly string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_PARTITIONS) {
    fail(`${label} must be a non-empty array with at most ${MAX_PARTITIONS} partitions`);
  }
  const seen = new Set<string>();
  return value.map((item, index) => {
    const partition = parseString(item, `${label}[${index}]`, 256);
    if (seen.has(partition)) fail(`${label} contains duplicate partition "${partition}"`);
    seen.add(partition);
    return partition;
  });
}

function parseRoutingCycle(
  value: unknown,
  declared: ReadonlySet<string>,
  label: string,
): readonly string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_CYCLE_LENGTH) {
    fail(`${label} must be a non-empty array with at most ${MAX_CYCLE_LENGTH} entries`);
  }
  return value.map((item, index) => {
    const destination = parseString(item, `${label}[${index}]`, 256);
    if (!declared.has(destination)) {
      fail(`${label}[${index}] references undeclared partition "${destination}"`);
    }
    return destination;
  });
}

function rotateCycle(cycle: readonly string[], startPosition: number): readonly string[] {
  return cycle.map((_, index) => cycle[(startPosition + index) % cycle.length]!);
}

function computePartitionEntry(
  partition: string,
  positions: readonly number[],
  cycleLength: number,
  minimumBatchSize: number,
  interval: bigint,
  timeout: bigint,
): QueueBatchPartitionFillEntry {
  const occurrencesPerCycle = positions.length;
  if (occurrencesPerCycle === 0) {
    return {
      partition,
      code: 'absent-from-cycle',
      occurrencesPerCycle: 0,
      accumulatedStrictlyBeforeTimeout: '0',
    };
  }

  const firstPosition = BigInt(positions[0]!);
  const cycleLengthBig = BigInt(cycleLength);
  const occurrencesBig = BigInt(occurrencesPerCycle);
  const zeroBasedTarget = BigInt(minimumBatchSize - 1);

  // Cycle arithmetic avoids iterating over large batch sizes.
  const fullCycles = zeroBasedTarget / occurrencesBig;
  const remainder = Number(zeroBasedTarget % occurrencesBig);
  const targetGlobalIndex = fullCycles * cycleLengthBig + BigInt(positions[remainder]!);
  const firstArrivalMilliseconds = firstPosition * interval;
  const earliestFullBatchGlobalMilliseconds = targetGlobalIndex * interval;
  const fillDurationFromFirstArrivalMilliseconds =
    earliestFullBatchGlobalMilliseconds - firstArrivalMilliseconds;

  let accumulated = 0n;
  if (timeout > 0n) {
    // Count arrivals with (q * L + (pos - firstPos)) * interval < timeout.
    const slotsStrictlyBeforeTimeout = (timeout + interval - 1n) / interval;
    const fullTimeoutCycles = slotsStrictlyBeforeTimeout / cycleLengthBig;
    const partialSlots = Number(slotsStrictlyBeforeTimeout % cycleLengthBig);
    let partialCount = 0;
    for (const pos of positions) {
      if (pos - positions[0]! < partialSlots) partialCount += 1;
    }
    accumulated = fullTimeoutCycles * occurrencesBig + BigInt(partialCount);
  }

  return {
    partition,
    code: compareDuration(fillDurationFromFirstArrivalMilliseconds, timeout),
    occurrencesPerCycle,
    firstArrivalMilliseconds: firstArrivalMilliseconds.toString(),
    fillDurationFromFirstArrivalMilliseconds: fillDurationFromFirstArrivalMilliseconds.toString(),
    earliestFullBatchGlobalMilliseconds: earliestFullBatchGlobalMilliseconds.toString(),
    accumulatedStrictlyBeforeTimeout: accumulated.toString(),
  };
}

/** Model per-partition batch fill under an explicit deterministic round-robin schedule, without runtime claims. */
export function reviewQueueBatchPartitionFill(input: unknown): {
  readonly observations: readonly QueueBatchPartitionFillObservation[];
} {
  if (!isRecord(input)) fail('input must be an object');
  exactKeys(input, ['queues'], 'input');
  if (!Array.isArray(input.queues) || input.queues.length > MAX_ENTRIES) {
    fail(`queues must be an array with at most ${MAX_ENTRIES} entries`);
  }

  const requiredKeys = [
    'scope',
    'name',
    'revision',
    'location',
    'partitions',
    'routingCycle',
    'startPosition',
  ];
  const allowedKeys = [
    ...requiredKeys,
    'minimumBatchSize',
    'arrivalIntervalMilliseconds',
    'flushTimeoutMilliseconds',
  ];

  const seen = new Set<string>();
  const observations = input.queues.map((item, index): QueueBatchPartitionFillObservation => {
    const label = `queues[${index}]`;
    if (!isRecord(item)) fail(`${label} must be an object`);
    if (requiredKeys.some((key) => !(key in item))) {
      fail(`${label} is missing required identity, source, or routing fields`);
    }
    if (Object.keys(item).some((key) => !allowedKeys.includes(key))) {
      fail(`${label} contains unexpected fields`);
    }

    const queue = {
      scope: parseString(item.scope, `${label}.scope`, 512),
      name: parseString(item.name, `${label}.name`, 512),
    };
    const revision = parseString(item.revision, `${label}.revision`, 256);
    if (!isRecord(item.location)) fail(`${label}.location must be an object`);
    if (
      Object.keys(item.location).some((key) => key !== 'file' && key !== 'line') ||
      !('file' in item.location)
    ) {
      fail(`${label}.location must contain a file and optional line`);
    }
    const file = parseString(item.location.file, `${label}.location.file`, 1_024);
    const line =
      item.location.line === undefined
        ? undefined
        : parseSafeInteger(item.location.line, `${label}.location.line`, 1);

    const identity = JSON.stringify([queue.scope, queue.name, revision]);
    if (seen.has(identity)) fail('Duplicate queue batch partition policy identity');
    seen.add(identity);

    const declaredPartitions = parsePartitions(item.partitions, `${label}.partitions`);
    const declaredSet = new Set(declaredPartitions);
    const configuredCycle = parseRoutingCycle(
      item.routingCycle,
      declaredSet,
      `${label}.routingCycle`,
    );
    const startPosition = parseSafeInteger(item.startPosition, `${label}.startPosition`, 0);
    if (startPosition >= configuredCycle.length) {
      fail(`${label}.startPosition must be less than routingCycle length`);
    }
    const effectiveCycle = rotateCycle(configuredCycle, startPosition);
    const routingSchedule: QueueBatchPartitionFillSchedule = {
      mode: 'deterministic-round-robin',
      configuredCycle,
      startPosition,
      effectiveCycle,
      cycleLength: effectiveCycle.length,
    };

    const base = {
      queue,
      revision,
      file,
      ...(line === undefined ? {} : { line }),
      evidenceLevel: 'model_inferred' as const,
      routingSchedule,
    };

    const supplied = [
      item.minimumBatchSize,
      item.arrivalIntervalMilliseconds,
      item.flushTimeoutMilliseconds,
    ];
    if (supplied.some((value) => value === undefined)) {
      return {
        ...base,
        code: 'incomplete-settings',
        explanation:
          'A minimum batch size, steady arrival interval, or finite flush timeout is missing, so per-partition batch fill timing cannot be compared under the assumed deterministic round-robin schedule.',
      };
    }

    const minimumBatchSize = parseSafeInteger(
      item.minimumBatchSize,
      `${label}.minimumBatchSize`,
      1,
    );
    const intervalNum = parseSafeInteger(
      item.arrivalIntervalMilliseconds,
      `${label}.arrivalIntervalMilliseconds`,
      1,
    );
    const timeoutNum = parseSafeInteger(
      item.flushTimeoutMilliseconds,
      `${label}.flushTimeoutMilliseconds`,
      0,
    );
    const interval = BigInt(intervalNum);
    const timeout = BigInt(timeoutNum);

    const aggregateEarliest = BigInt(minimumBatchSize - 1) * interval;
    const aggregateAccumulated = timeout === 0n ? 0n : (timeout + interval - 1n) / interval;
    const aggregate: QueueBatchPartitionFillAggregate = {
      code: compareDuration(aggregateEarliest, timeout),
      earliestFullBatchMilliseconds: aggregateEarliest.toString(),
      accumulatedStrictlyBeforeTimeout: aggregateAccumulated.toString(),
    };

    const positionsByPartition = new Map<string, number[]>();
    for (const partition of declaredPartitions) positionsByPartition.set(partition, []);
    for (let pos = 0; pos < effectiveCycle.length; pos += 1) {
      positionsByPartition.get(effectiveCycle[pos]!)!.push(pos);
    }

    const sortedPartitions = [...declaredPartitions].sort(compareStrings);
    const partitions = sortedPartitions.map((partition) =>
      computePartitionEntry(
        partition,
        positionsByPartition.get(partition)!,
        effectiveCycle.length,
        minimumBatchSize,
        interval,
        timeout,
      ),
    );
    const timedOutPartitions = partitions
      .filter((entry) => entry.code === 'timeout-before-batch')
      .map((entry) => entry.partition);
    const absentPartitions = partitions
      .filter((entry) => entry.code === 'absent-from-cycle')
      .map((entry) => entry.partition);
    const hasTie = partitions.some((entry) => entry.code === 'tie');
    const aggregateFeasiblePartitionTimeout =
      aggregate.code === 'batch-before-timeout' && timedOutPartitions.length > 0;

    let code: QueueBatchPartitionFillObservation['code'];
    let explanation: string;
    if (aggregateFeasiblePartitionTimeout) {
      code = 'aggregate-feasible-partition-timeout';
      explanation =
        'Aggregate fill reaches the minimum batch before the flush timeout, but at least one partition times out under the explicit deterministic round-robin routing schedule.';
    } else if (timedOutPartitions.length > 0) {
      code = 'partition-timeout';
      explanation =
        'At least one partition reaches its per-partition flush timeout before filling its minimum batch under the explicit deterministic round-robin routing schedule.';
    } else if (absentPartitions.length > 0) {
      code = 'absent-partition';
      explanation =
        'At least one declared partition never appears in the explicit deterministic round-robin routing schedule, so it receives no arrivals.';
    } else if (hasTie) {
      code = 'tie';
      explanation =
        'At least one partition reaches its minimum batch exactly at its per-partition flush timeout under the explicit deterministic round-robin routing schedule; scheduler priority is unspecified.';
    } else {
      code = 'batch-before-timeout';
      explanation =
        'Every declared partition reaches its minimum batch before its per-partition flush timeout under the explicit deterministic round-robin routing schedule.';
    }

    return {
      ...base,
      code,
      minimumBatchSize,
      arrivalIntervalMilliseconds: String(intervalNum),
      flushTimeoutMilliseconds: String(timeoutNum),
      aggregate,
      aggregateFeasiblePartitionTimeout,
      timedOutPartitions,
      absentPartitions,
      partitions,
      explanation,
    };
  });

  observations.sort(
    (a, b) =>
      compareStrings(a.queue.scope, b.queue.scope) ||
      compareStrings(a.queue.name, b.queue.name) ||
      compareStrings(a.revision, b.revision),
  );
  return { observations };
}
