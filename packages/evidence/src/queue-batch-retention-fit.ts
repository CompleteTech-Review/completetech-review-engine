export const QUEUE_BATCH_RETENTION_FIT_MAX_ENTRIES = 1_000;

export interface QueueBatchRetentionFitObservation {
  readonly code:
    | 'age-unknown'
    | 'already-expired'
    | 'processing-bound-missing'
    | 'within-retention'
    | 'possible-expiry';
  readonly queue: { readonly scope: string; readonly name: string };
  readonly consumer: string;
  readonly revision: string;
  readonly file: string;
  readonly line?: number;
  readonly evidenceLevel: 'model_inferred';
  readonly retentionMilliseconds: string;
  readonly oldestMessageAgeAtOpenMilliseconds?: string;
  readonly remainingRetentionMilliseconds?: string;
  readonly maxRemainingLingerMilliseconds: string;
  readonly processingBoundMilliseconds?: string;
  readonly completionAgeMilliseconds?: string;
  readonly slackMilliseconds?: string;
  readonly overrunMilliseconds?: string;
  readonly exhaustionStage?: 'linger' | 'processing';
  readonly explanation: string;
}

export interface QueueBatchRetentionFitResult {
  readonly evidenceLevel: 'model_inferred';
  readonly observations: readonly QueueBatchRetentionFitObservation[];
  readonly firstExhaustedWindow?: {
    readonly queue: { readonly scope: string; readonly name: string };
    readonly consumer: string;
    readonly revision: string;
    readonly exhaustionStage: 'linger' | 'processing';
    readonly explanation: string;
  };
}

type RecordValue = Record<string, unknown>;

const UNIT_MILLISECONDS: Readonly<Record<string, bigint>> = {
  milliseconds: 1n,
  seconds: 1_000n,
  minutes: 60_000n,
};

function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(message: string): never {
  throw new Error(`Invalid queue batch retention fit input: ${message}`);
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

function parseInteger(value: unknown, label: string): bigint {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    fail(`${label} must be a non-negative safe integer`);
  }
  return BigInt(value);
}

function parseDuration(value: unknown, label: string): bigint {
  if (!isRecord(value)) fail(`${label} must be a duration object`);
  exactKeys(value, ['value', 'unit'], label);
  const unit = parseString(value.unit, `${label}.unit`, 32);
  if (!Object.hasOwn(UNIT_MILLISECONDS, unit)) fail(`${label}.unit is unsupported`);
  return parseInteger(value.value, `${label}.value`) * UNIT_MILLISECONDS[unit]!;
}

function parseLocation(value: unknown, label: string): { file: string; line?: number } {
  if (!isRecord(value) || Object.keys(value).some((key) => key !== 'file' && key !== 'line')) {
    fail(`${label} must contain a file and optional line`);
  }
  if (!('file' in value)) fail(`${label}.file is required`);
  const file = parseString(value.file, `${label}.file`, 1_024);
  if (value.line === undefined) return { file };
  const line = parseInteger(value.line, `${label}.line`);
  if (line === 0n) fail(`${label}.line must be positive`);
  return { file, line: Number(line) };
}

function compareCodePoints(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Compare caller-supplied message age at batch opening, maximum remaining linger,
 * and bounded processing duration against queue retention for each consumer sharing
 * the queue. Results are capped at model_inferred and do not model redelivery,
 * throughput, or observed message loss.
 */
export function reviewQueueBatchRetentionFit(input: unknown): QueueBatchRetentionFitResult {
  if (!isRecord(input)) fail('input must be an object');
  exactKeys(input, ['queue', 'consumers'], 'input');
  if (!isRecord(input.queue)) fail('queue must be an object');
  exactKeys(
    input.queue,
    [
      'scope',
      'name',
      'revision',
      'location',
      'retention',
      'oldestMessageAgeAtOpen',
      'maxRemainingLinger',
    ],
    'queue',
  );

  const queue = {
    scope: parseString(input.queue.scope, 'queue.scope', 512),
    name: parseString(input.queue.name, 'queue.name', 512),
  };
  const revision = parseString(input.queue.revision, 'queue.revision', 256);
  const queueLocation = parseLocation(input.queue.location, 'queue.location');
  const retention = parseDuration(input.queue.retention, 'queue.retention');
  const linger = parseDuration(input.queue.maxRemainingLinger, 'queue.maxRemainingLinger');

  let oldestAge: bigint | undefined;
  if (!isRecord(input.queue.oldestMessageAgeAtOpen)) {
    fail('queue.oldestMessageAgeAtOpen must be an object');
  }
  if (input.queue.oldestMessageAgeAtOpen.kind === 'known') {
    exactKeys(
      input.queue.oldestMessageAgeAtOpen,
      ['kind', 'value', 'unit'],
      'queue.oldestMessageAgeAtOpen',
    );
    oldestAge = parseDuration(
      {
        value: input.queue.oldestMessageAgeAtOpen.value,
        unit: input.queue.oldestMessageAgeAtOpen.unit,
      },
      'queue.oldestMessageAgeAtOpen',
    );
  } else if (input.queue.oldestMessageAgeAtOpen.kind === 'unknown') {
    exactKeys(input.queue.oldestMessageAgeAtOpen, ['kind'], 'queue.oldestMessageAgeAtOpen');
  } else {
    fail('queue.oldestMessageAgeAtOpen.kind must be known or unknown');
  }

  if (
    !Array.isArray(input.consumers) ||
    input.consumers.length > QUEUE_BATCH_RETENTION_FIT_MAX_ENTRIES
  ) {
    fail(
      `consumers must be an array with at most ${QUEUE_BATCH_RETENTION_FIT_MAX_ENTRIES} entries`,
    );
  }

  const seen = new Set<string>();
  const observations = input.consumers.map((entry, index): QueueBatchRetentionFitObservation => {
    const label = `consumers[${index}]`;
    if (!isRecord(entry)) fail(`${label} must be an object`);
    exactKeys(entry, ['scope', 'name', 'revision', 'location', 'processingBound'], label);
    const scope = parseString(entry.scope, `${label}.scope`, 512);
    if (scope !== queue.scope) fail(`${label} scope does not match queue scope`);
    const consumer = parseString(entry.name, `${label}.name`, 512);
    const consumerRevision = parseString(entry.revision, `${label}.revision`, 256);
    if (consumerRevision !== revision) fail(`${label} revision does not match queue revision`);
    const key = JSON.stringify([scope, consumer, consumerRevision]);
    if (seen.has(key)) fail('Duplicate consumer policy identity');
    seen.add(key);

    const location = parseLocation(entry.location, `${label}.location`);
    const base = {
      queue,
      consumer,
      revision,
      file: location.file || queueLocation.file,
      ...(location.line === undefined ? {} : { line: location.line }),
      evidenceLevel: 'model_inferred' as const,
      retentionMilliseconds: retention.toString(),
      ...(oldestAge === undefined
        ? {}
        : { oldestMessageAgeAtOpenMilliseconds: oldestAge.toString() }),
      maxRemainingLingerMilliseconds: linger.toString(),
    };

    if (!isRecord(entry.processingBound)) fail(`${label}.processingBound must be an object`);
    let processing: bigint | undefined;
    if (entry.processingBound.kind === 'known') {
      exactKeys(entry.processingBound, ['kind', 'value', 'unit'], `${label}.processingBound`);
      processing = parseDuration(
        { value: entry.processingBound.value, unit: entry.processingBound.unit },
        `${label}.processingBound`,
      );
    } else if (entry.processingBound.kind === 'missing') {
      exactKeys(entry.processingBound, ['kind'], `${label}.processingBound`);
    } else {
      fail(`${label}.processingBound.kind must be known or missing`);
    }

    if (oldestAge === undefined) {
      return {
        ...base,
        code: 'age-unknown',
        explanation:
          'The oldest message age at batch opening is unknown, so remaining retention cannot be compared.',
      };
    }

    if (oldestAge > retention) {
      return {
        ...base,
        code: 'already-expired',
        remainingRetentionMilliseconds: '0',
        explanation:
          'The supplied oldest message age at batch opening already exceeds retention; this does not establish broker deletion or observed message loss.',
      };
    }

    const remainingRetention = retention - oldestAge;
    if (processing === undefined) {
      return {
        ...base,
        code: 'processing-bound-missing',
        remainingRetentionMilliseconds: remainingRetention.toString(),
        explanation:
          'No caller-declared processing bound is available, so batch completion against retention cannot be compared.',
      };
    }

    const ageAfterLinger = oldestAge + linger;
    const completionAge = ageAfterLinger + processing;
    if (completionAge > retention) {
      const exhaustionStage = ageAfterLinger > retention ? 'linger' : 'processing';
      return {
        ...base,
        code: 'possible-expiry',
        remainingRetentionMilliseconds: remainingRetention.toString(),
        processingBoundMilliseconds: processing.toString(),
        completionAgeMilliseconds: completionAge.toString(),
        slackMilliseconds: '0',
        overrunMilliseconds: (completionAge - retention).toString(),
        exhaustionStage,
        explanation:
          exhaustionStage === 'linger'
            ? 'The oldest message age at batch opening plus maximum remaining linger exceeds retention before processing starts, even when consumer visibility is sufficient; this does not claim observed message loss or model redelivery.'
            : 'The oldest message remains within retention after batch linger, but age plus maximum remaining linger and bounded processing duration exceeds retention, even when consumer visibility is sufficient; this does not claim observed message loss or model redelivery.',
      };
    }

    return {
      ...base,
      code: 'within-retention',
      remainingRetentionMilliseconds: remainingRetention.toString(),
      processingBoundMilliseconds: processing.toString(),
      completionAgeMilliseconds: completionAge.toString(),
      slackMilliseconds: (retention - completionAge).toString(),
      overrunMilliseconds: '0',
      explanation:
        'The supplied oldest message age at batch opening plus maximum remaining linger and bounded processing duration fits within retention.',
    };
  });

  observations.sort((left, right) => compareCodePoints(left.consumer, right.consumer));

  const firstExhausted = observations.find((item) => item.code === 'possible-expiry');
  const firstExhaustedWindow =
    firstExhausted && firstExhausted.exhaustionStage
      ? {
          queue: firstExhausted.queue,
          consumer: firstExhausted.consumer,
          revision: firstExhausted.revision,
          exhaustionStage: firstExhausted.exhaustionStage,
          explanation: firstExhausted.explanation,
        }
      : undefined;

  return {
    evidenceLevel: 'model_inferred',
    observations,
    ...(firstExhaustedWindow === undefined ? {} : { firstExhaustedWindow }),
  };
}
