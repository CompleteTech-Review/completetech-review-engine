type RecordValue = Record<string, unknown>;

export interface QueueBatchFillTimeObservation {
  readonly code: 'batch-before-timeout' | 'timeout-before-batch' | 'tie' | 'incomplete-settings';
  readonly queue: { readonly scope: string; readonly name: string };
  readonly revision: string;
  readonly file: string;
  readonly line?: number;
  readonly evidenceLevel: 'model_inferred';
  readonly minimumBatchSize?: number;
  readonly arrivalIntervalMilliseconds?: string;
  readonly flushTimeoutMilliseconds?: string;
  readonly earliestFullBatchMilliseconds?: string;
  readonly accumulatedStrictlyBeforeTimeout?: string;
  readonly explanation: string;
}

const MAX_ENTRIES = 1_000;

function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(message: string): never {
  throw new Error(`Invalid queue batch fill time input: ${message}`);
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

/** Model configured batch fill from a deterministic steady-arrival fixture, without runtime claims. */
export function reviewQueueBatchFillTime(input: unknown): {
  readonly observations: readonly QueueBatchFillTimeObservation[];
} {
  if (!isRecord(input)) fail('input must be an object');
  exactKeys(input, ['queues'], 'input');
  if (!Array.isArray(input.queues) || input.queues.length > MAX_ENTRIES) {
    fail(`queues must be an array with at most ${MAX_ENTRIES} entries`);
  }

  const seen = new Set<string>();
  const observations = input.queues.map((item, index): QueueBatchFillTimeObservation => {
    const label = `queues[${index}]`;
    if (!isRecord(item)) fail(`${label} must be an object`);
    const allowedKeys = [
      'scope',
      'name',
      'revision',
      'location',
      'minimumBatchSize',
      'arrivalIntervalMilliseconds',
      'flushTimeoutMilliseconds',
    ];
    if (['scope', 'name', 'revision', 'location'].some((key) => !(key in item))) {
      fail(`${label} is missing required identity or source fields`);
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
    if (seen.has(identity)) fail('Duplicate queue batch policy identity');
    seen.add(identity);

    const base = {
      queue,
      revision,
      file,
      ...(line === undefined ? {} : { line }),
      evidenceLevel: 'model_inferred' as const,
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
          'A minimum batch size, steady arrival interval, or finite flush timeout is missing, so batch fill timing cannot be compared.',
      };
    }
    const minimumBatchSize = parseSafeInteger(
      item.minimumBatchSize,
      `${label}.minimumBatchSize`,
      1,
    );
    const interval = parseSafeInteger(
      item.arrivalIntervalMilliseconds,
      `${label}.arrivalIntervalMilliseconds`,
      1,
    );
    const timeout = parseSafeInteger(
      item.flushTimeoutMilliseconds,
      `${label}.flushTimeoutMilliseconds`,
      0,
    );
    const earliest = BigInt(minimumBatchSize - 1) * BigInt(interval);
    const timeoutBig = BigInt(timeout);
    // Arrival times are 0, interval, ...; count only times strictly less than timeout.
    const accumulated =
      timeoutBig === 0n ? 0n : (timeoutBig + BigInt(interval) - 1n) / BigInt(interval);
    const common = {
      ...base,
      minimumBatchSize,
      arrivalIntervalMilliseconds: String(interval),
      flushTimeoutMilliseconds: String(timeout),
      earliestFullBatchMilliseconds: earliest.toString(),
      accumulatedStrictlyBeforeTimeout: accumulated.toString(),
    };
    if (earliest < timeoutBig) {
      return {
        ...common,
        code: 'batch-before-timeout',
        explanation:
          'The deterministic fixture reaches the configured minimum batch before the finite flush timeout.',
      };
    }
    if (earliest > timeoutBig) {
      return {
        ...common,
        code: 'timeout-before-batch',
        explanation:
          'The finite flush timeout occurs before the deterministic fixture reaches the configured minimum batch.',
      };
    }
    return {
      ...common,
      code: 'tie',
      explanation:
        'The deterministic fixture reaches the configured minimum batch exactly at the finite flush timeout; scheduler priority is unspecified.',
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
