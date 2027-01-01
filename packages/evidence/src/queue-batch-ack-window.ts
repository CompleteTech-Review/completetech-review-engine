export interface QueueBatchAckWindowObservation {
  readonly code:
    | 'fits-end-of-batch'
    | 'risks-expiry-before-batch-ack'
    | 'late-at-completion'
    | 'batch-ack-offset-unknown'
    | 'processing-bound-missing';
  readonly queue: { readonly scope: string; readonly name: string };
  readonly consumer: string;
  readonly revision: string;
  readonly file: string;
  readonly line?: number;
  readonly evidenceLevel: 'model_inferred';
  readonly messageId: string;
  readonly position: number;
  readonly remainingVisibilityMilliseconds: string;
  readonly processingBoundMilliseconds?: string;
  readonly completionOffsetMilliseconds?: string;
  readonly batchAckOffsetMilliseconds?: string;
  readonly perMessageOverrunMilliseconds?: string;
  readonly batchAckOverrunMilliseconds?: string;
  readonly explanation: string;
}

type RecordValue = Record<string, unknown>;
const UNIT_MILLISECONDS: Readonly<Record<string, bigint>> = {
  milliseconds: 1n,
  seconds: 1_000n,
  minutes: 60_000n,
};
const MAX_ENTRIES = 1_000;

function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(message: string): never {
  throw new Error(`Invalid queue batch ack window input: ${message}`);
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
  const multiplier = UNIT_MILLISECONDS[unit];
  if (multiplier === undefined) fail(`${label}.unit is unsupported`);
  return parseInteger(value.value, `${label}.value`) * multiplier;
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

interface ParsedMessage {
  readonly id: string;
  readonly position: number;
  readonly location: { file: string; line?: number };
  readonly remainingVisibility: bigint;
  readonly processingBound?: bigint;
}

function parseMessageKeys(value: RecordValue, label: string): void {
  const keys = Object.keys(value);
  const required = ['id', 'remainingVisibilityWindow', 'processingBound'];
  if (
    required.some((key) => !(key in value)) ||
    keys.some((key) => !required.includes(key) && key !== 'location')
  ) {
    fail(`${label} contains missing or unexpected fields`);
  }
}

/**
 * Compare per-message acknowledgement with end-of-batch acknowledgement for a
 * sequential consumer with no concurrent execution or implicit visibility renewal.
 */
export function reviewQueueBatchAckWindow(input: unknown): {
  readonly observations: readonly QueueBatchAckWindowObservation[];
} {
  if (!isRecord(input)) fail('input must be an object');
  exactKeys(input, ['queue', 'consumer', 'messages'], 'input');

  if (!isRecord(input.queue)) fail('queue must be an object');
  exactKeys(input.queue, ['scope', 'name', 'revision', 'location'], 'queue');
  const queue = {
    scope: parseString(input.queue.scope, 'queue.scope', 512),
    name: parseString(input.queue.name, 'queue.name', 512),
  };
  const revision = parseString(input.queue.revision, 'queue.revision', 256);
  parseLocation(input.queue.location, 'queue.location');

  if (!isRecord(input.consumer)) fail('consumer must be an object');
  exactKeys(input.consumer, ['scope', 'name', 'revision', 'location'], 'consumer');
  const consumerScope = parseString(input.consumer.scope, 'consumer.scope', 512);
  if (consumerScope !== queue.scope) fail('consumer scope does not match queue scope');
  const consumer = parseString(input.consumer.name, 'consumer.name', 512);
  const consumerRevision = parseString(input.consumer.revision, 'consumer.revision', 256);
  if (consumerRevision !== revision) fail('consumer revision does not match queue revision');
  const consumerLocation = parseLocation(input.consumer.location, 'consumer.location');

  if (!Array.isArray(input.messages) || input.messages.length > MAX_ENTRIES) {
    fail(`messages must be an array with at most ${MAX_ENTRIES} entries`);
  }

  const seenIds = new Set<string>();
  const parsed: ParsedMessage[] = input.messages.map((entry, index) => {
    const label = `messages[${index}]`;
    if (!isRecord(entry)) fail(`${label} must be an object`);
    parseMessageKeys(entry, label);
    const id = parseString(entry.id, `${label}.id`, 256);
    if (seenIds.has(id)) fail(`Duplicate message id: ${id}`);
    seenIds.add(id);
    const location =
      entry.location === undefined
        ? consumerLocation
        : parseLocation(entry.location, `${label}.location`);
    const remainingVisibility = parseDuration(
      entry.remainingVisibilityWindow,
      `${label}.remainingVisibilityWindow`,
    );
    if (!isRecord(entry.processingBound)) fail(`${label}.processingBound must be an object`);
    if (entry.processingBound.kind === 'missing') {
      exactKeys(entry.processingBound, ['kind'], `${label}.processingBound`);
      return { id, position: index + 1, location, remainingVisibility };
    }
    if (entry.processingBound.kind !== 'known') {
      fail(`${label}.processingBound.kind must be known or missing`);
    }
    exactKeys(entry.processingBound, ['kind', 'value', 'unit'], `${label}.processingBound`);
    const processingBound = parseDuration(
      { value: entry.processingBound.value, unit: entry.processingBound.unit },
      `${label}.processingBound`,
    );
    return { id, position: index + 1, location, remainingVisibility, processingBound };
  });

  const hasAnyMissing = parsed.some((item) => item.processingBound === undefined);
  const batchAckOffset = hasAnyMissing
    ? undefined
    : parsed.reduce((total, item) => total + (item.processingBound ?? 0n), 0n);

  let runningOffset = 0n;
  let seenMissing = false;

  const observations = parsed.map((item): QueueBatchAckWindowObservation => {
    const base = {
      queue,
      consumer,
      revision,
      file: item.location.file,
      ...(item.location.line === undefined ? {} : { line: item.location.line }),
      evidenceLevel: 'model_inferred' as const,
      messageId: item.id,
      position: item.position,
      remainingVisibilityMilliseconds: item.remainingVisibility.toString(),
      ...(item.processingBound === undefined
        ? {}
        : { processingBoundMilliseconds: item.processingBound.toString() }),
    };

    if (item.processingBound === undefined) {
      seenMissing = true;
      return {
        ...base,
        code: 'processing-bound-missing',
        explanation:
          'This message has no caller-declared processing bound, so completion and end-of-batch acknowledgement offsets cannot be computed from this position onward.',
      };
    }

    if (seenMissing) {
      return {
        ...base,
        code: 'processing-bound-missing',
        explanation:
          'An earlier message in the batch is missing a processing bound, so this message completion offset and the end-of-batch acknowledgement offset cannot be computed.',
      };
    }

    runningOffset += item.processingBound;
    const completionOffset = runningOffset;
    const perMessageOverrun =
      completionOffset > item.remainingVisibility
        ? completionOffset - item.remainingVisibility
        : 0n;
    const withCompletion = {
      ...base,
      completionOffsetMilliseconds: completionOffset.toString(),
      perMessageOverrunMilliseconds: perMessageOverrun.toString(),
    };

    if (perMessageOverrun > 0n) {
      const batchFields =
        batchAckOffset === undefined
          ? {}
          : {
              batchAckOffsetMilliseconds: batchAckOffset.toString(),
              batchAckOverrunMilliseconds: (batchAckOffset > item.remainingVisibility
                ? batchAckOffset - item.remainingVisibility
                : 0n
              ).toString(),
            };
      return {
        ...withCompletion,
        ...batchFields,
        code: 'late-at-completion',
        explanation:
          'The sequential completion offset exceeds the remaining visibility window even with per-message acknowledgement; this is a modeled overrun, not an observed expiry.',
      };
    }

    if (batchAckOffset === undefined) {
      return {
        ...withCompletion,
        code: 'batch-ack-offset-unknown',
        explanation:
          'This message fits within its remaining visibility window at individual completion, but a later message is missing a processing bound so end-of-batch acknowledgement risk cannot be determined.',
      };
    }

    const batchAckOverrun =
      batchAckOffset > item.remainingVisibility ? batchAckOffset - item.remainingVisibility : 0n;
    return {
      ...withCompletion,
      batchAckOffsetMilliseconds: batchAckOffset.toString(),
      batchAckOverrunMilliseconds: batchAckOverrun.toString(),
      code: batchAckOverrun > 0n ? 'risks-expiry-before-batch-ack' : 'fits-end-of-batch',
      explanation:
        batchAckOverrun > 0n
          ? 'This message fits at individual completion, but waiting for end-of-batch acknowledgement while later items run exceeds its remaining visibility window; this is a modeled expiry risk, not an observed redelivery.'
          : 'This message fits within its remaining visibility window both at individual completion and at end-of-batch acknowledgement.',
    };
  });

  return { observations };
}
