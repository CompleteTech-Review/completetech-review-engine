export interface QueueBatchLingerFitObservation {
  readonly code: 'within-allowance' | 'possible-overrun' | 'processing-bound-missing';
  readonly queue: { readonly scope: string; readonly name: string };
  readonly consumer: string;
  readonly revision: string;
  readonly file: string;
  readonly line?: number;
  readonly evidenceLevel: 'model_inferred';
  readonly lingerMilliseconds: string;
  readonly processingBoundMilliseconds?: string;
  readonly allowanceMilliseconds: string;
  readonly requiredMilliseconds?: string;
  readonly overrunMilliseconds?: string;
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
  throw new Error(`Invalid queue batch linger fit input: ${message}`);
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

/** Compare explicit batch linger plus caller-declared processing bounds to per-consumer latency allowances. */
export function reviewQueueBatchLingerFit(input: unknown): {
  readonly observations: readonly QueueBatchLingerFitObservation[];
} {
  if (!isRecord(input)) fail('input must be an object');
  exactKeys(input, ['queue', 'consumers'], 'input');
  if (!isRecord(input.queue)) fail('queue must be an object');
  exactKeys(input.queue, ['scope', 'name', 'revision', 'location', 'maxCollectionDelay'], 'queue');
  const queue = {
    scope: parseString(input.queue.scope, 'queue.scope', 512),
    name: parseString(input.queue.name, 'queue.name', 512),
  };
  const revision = parseString(input.queue.revision, 'queue.revision', 256);
  const queueLocation = parseLocation(input.queue.location, 'queue.location');
  const linger = parseDuration(input.queue.maxCollectionDelay, 'queue.maxCollectionDelay');
  if (!Array.isArray(input.consumers) || input.consumers.length > MAX_ENTRIES) {
    fail(`consumers must be an array with at most ${MAX_ENTRIES} entries`);
  }

  const seen = new Set<string>();
  const observations = input.consumers.map((entry, index): QueueBatchLingerFitObservation => {
    const label = `consumers[${index}]`;
    if (!isRecord(entry)) fail(`${label} must be an object`);
    exactKeys(
      entry,
      ['scope', 'name', 'revision', 'location', 'deliveryLatencyAllowance', 'processingBound'],
      label,
    );
    const scope = parseString(entry.scope, `${label}.scope`, 512);
    if (scope !== queue.scope) fail(`${label} scope does not match queue scope`);
    const consumer = parseString(entry.name, `${label}.name`, 512);
    const consumerRevision = parseString(entry.revision, `${label}.revision`, 256);
    if (consumerRevision !== revision) fail(`${label} revision does not match queue revision`);
    const key = JSON.stringify([scope, consumer, consumerRevision]);
    if (seen.has(key)) fail(`Duplicate consumer policy identity`);
    seen.add(key);
    const location = parseLocation(entry.location, `${label}.location`);
    const allowance = parseDuration(
      entry.deliveryLatencyAllowance,
      `${label}.deliveryLatencyAllowance`,
    );
    const base = {
      queue,
      consumer,
      revision,
      file: location.file || queueLocation.file,
      ...(location.line === undefined ? {} : { line: location.line }),
      evidenceLevel: 'model_inferred' as const,
      lingerMilliseconds: linger.toString(),
      allowanceMilliseconds: allowance.toString(),
    };
    if (!isRecord(entry.processingBound)) fail(`${label}.processingBound must be an object`);
    if (entry.processingBound.kind === 'missing') {
      exactKeys(entry.processingBound, ['kind'], `${label}.processingBound`);
      return {
        ...base,
        code: 'processing-bound-missing',
        explanation:
          'No caller-declared processing bound is available, so total delivery latency cannot be compared.',
      };
    }
    if (entry.processingBound.kind !== 'known')
      fail(`${label}.processingBound.kind must be known or missing`);
    exactKeys(entry.processingBound, ['kind', 'value', 'unit'], `${label}.processingBound`);
    const processing = parseDuration(
      { value: entry.processingBound.value, unit: entry.processingBound.unit },
      `${label}.processingBound`,
    );
    const required = linger + processing;
    const overrun = required > allowance ? required - allowance : 0n;
    return {
      ...base,
      code: overrun > 0n ? 'possible-overrun' : 'within-allowance',
      processingBoundMilliseconds: processing.toString(),
      requiredMilliseconds: required.toString(),
      overrunMilliseconds: overrun.toString(),
      explanation:
        overrun > 0n
          ? 'The supplied maximum collection delay plus processing bound exceeds the caller-declared delivery latency allowance; this is a possible configuration overrun, not an observed failure.'
          : 'The supplied maximum collection delay plus processing bound fits within the caller-declared delivery latency allowance.',
    };
  });
  return { observations };
}
