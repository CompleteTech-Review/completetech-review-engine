export interface QueueConsumerBatchMemoryObservation {
  readonly code:
    'within-budget' | 'budget-crossed' | 'budget-already-crossed' | 'decoded-size-missing';
  readonly process: string;
  readonly revision: string;
  readonly file: string;
  readonly line?: number;
  readonly evidenceLevel: 'model_inferred';
  readonly budgetBytes: string;
  readonly before?: QueueConsumerBatchMemorySnapshot;
  readonly after: QueueConsumerBatchMemorySnapshot;
  readonly explanation: string;
}

export interface QueueConsumerBatchMemorySnapshot {
  readonly concurrentBatches: number;
  readonly decodedBytesUpperBound?: string;
  readonly retainedEncodedBytes?: string;
  readonly contributions: readonly {
    readonly batch: string;
    readonly messagesPerBatch: string;
    readonly decodedBytesPerMessage?: string;
    readonly decodedBytesUpperBound?: string;
    readonly retainedEncodedBytes?: string;
  }[];
}

type RecordValue = Record<string, unknown>;
const MAX_ENTRIES = 1_000;

function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(message: string): never {
  throw new Error(`Invalid queue consumer batch memory input: ${message}`);
}

function exactKeys(value: RecordValue, keys: readonly string[], label: string): void {
  if (Object.keys(value).length !== keys.length || keys.some((key) => !(key in value))) {
    fail(`${label} contains missing or unexpected fields`);
  }
}

function string(value: unknown, label: string, max = 512): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    fail(`${label} must be a non-empty string up to ${max} characters`);
  }
  return value.trim();
}

function integer(value: unknown, label: string): bigint {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    fail(`${label} must be a non-negative safe integer`);
  }
  return BigInt(value);
}

function snapshot(value: unknown, label: string): QueueConsumerBatchMemorySnapshot {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) {
    fail(`${label} must be an array with at most ${MAX_ENTRIES} entries`);
  }
  const seen = new Set<string>();
  let decoded = 0n;
  let encoded = 0n;
  let decodedKnown = true;
  const contributions = value.map((entry, index) => {
    const at = `${label}[${index}]`;
    if (!isRecord(entry)) fail(`${at} must be an object`);
    if (
      Object.keys(entry).some(
        (key) =>
          !['id', 'messagesPerBatch', 'decodedBytesPerMessage', 'retainedEncodedBytes'].includes(
            key,
          ),
      ) ||
      !('id' in entry) ||
      !('messagesPerBatch' in entry) ||
      !('decodedBytesPerMessage' in entry)
    ) {
      fail(`${at} contains missing or unexpected fields`);
    }
    const id = string(entry.id, `${at}.id`);
    if (seen.has(id)) fail(`${label} contains duplicate batch identity ${id}`);
    seen.add(id);
    const messages = integer(entry.messagesPerBatch, `${at}.messagesPerBatch`);
    let bytesPerMessage: bigint | undefined;
    if (!isRecord(entry.decodedBytesPerMessage))
      fail(`${at}.decodedBytesPerMessage must be an object`);
    if (entry.decodedBytesPerMessage.kind === 'known') {
      exactKeys(entry.decodedBytesPerMessage, ['kind', 'bytes'], `${at}.decodedBytesPerMessage`);
      bytesPerMessage = integer(
        entry.decodedBytesPerMessage.bytes,
        `${at}.decodedBytesPerMessage.bytes`,
      );
    } else if (entry.decodedBytesPerMessage.kind === 'missing') {
      exactKeys(entry.decodedBytesPerMessage, ['kind'], `${at}.decodedBytesPerMessage`);
    } else fail(`${at}.decodedBytesPerMessage.kind must be known or missing`);
    if (bytesPerMessage === undefined) decodedKnown = false;
    const contribution = bytesPerMessage === undefined ? undefined : messages * bytesPerMessage;
    if (contribution !== undefined) decoded += contribution;
    let retained: bigint | undefined;
    if (entry.retainedEncodedBytes !== undefined)
      retained = integer(entry.retainedEncodedBytes, `${at}.retainedEncodedBytes`);
    if (retained !== undefined) encoded += retained;
    return {
      batch: id,
      messagesPerBatch: messages.toString(),
      ...(bytesPerMessage === undefined
        ? {}
        : { decodedBytesPerMessage: bytesPerMessage.toString() }),
      ...(contribution === undefined ? {} : { decodedBytesUpperBound: contribution.toString() }),
      ...(retained === undefined ? {} : { retainedEncodedBytes: retained.toString() }),
    };
  });
  contributions.sort((a, b) => (a.batch < b.batch ? -1 : a.batch > b.batch ? 1 : 0));
  return {
    concurrentBatches: value.length,
    ...(decodedKnown ? { decodedBytesUpperBound: decoded.toString() } : {}),
    ...(contributions.some((item) => item.retainedEncodedBytes !== undefined)
      ? { retainedEncodedBytes: encoded.toString() }
      : {}),
    contributions,
  };
}

/** Compare caller-bounded decoded memory for active batches grouped by explicit process scope. */
export function reviewQueueConsumerBatchMemory(input: unknown): {
  readonly observations: readonly QueueConsumerBatchMemoryObservation[];
} {
  if (!isRecord(input)) fail('input must be an object');
  exactKeys(input, ['processes'], 'input');
  if (!Array.isArray(input.processes) || input.processes.length > MAX_ENTRIES)
    fail(`processes must be an array with at most ${MAX_ENTRIES} entries`);
  const seen = new Set<string>();
  const observations = input.processes.map((entry, index): QueueConsumerBatchMemoryObservation => {
    const at = `processes[${index}]`;
    if (!isRecord(entry)) fail(`${at} must be an object`);
    exactKeys(entry, ['id', 'revision', 'location', 'budgetBytes', 'before', 'after'], at);
    const process = string(entry.id, `${at}.id`);
    if (seen.has(process)) fail(`duplicate process identity ${process}`);
    seen.add(process);
    const revision = string(entry.revision, `${at}.revision`, 256);
    if (
      !isRecord(entry.location) ||
      Object.keys(entry.location).some((key) => key !== 'file' && key !== 'line') ||
      !('file' in entry.location)
    )
      fail(`${at}.location must contain a file and optional line`);
    const file = string(entry.location.file, `${at}.location.file`, 1_024);
    let line: number | undefined;
    if (entry.location.line !== undefined) {
      const parsed = integer(entry.location.line, `${at}.location.line`);
      if (parsed === 0n) fail(`${at}.location.line must be positive`);
      line = Number(parsed);
    }
    const budget = integer(entry.budgetBytes, `${at}.budgetBytes`);
    const before = entry.before === undefined ? undefined : snapshot(entry.before, `${at}.before`);
    const after = snapshot(entry.after, `${at}.after`);
    const code =
      after.decodedBytesUpperBound === undefined
        ? 'decoded-size-missing'
        : BigInt(after.decodedBytesUpperBound) <= budget
          ? 'within-budget'
          : before?.decodedBytesUpperBound !== undefined &&
              BigInt(before.decodedBytesUpperBound) > budget
            ? 'budget-already-crossed'
            : 'budget-crossed';
    const amount = after.decodedBytesUpperBound;
    const explanation =
      code === 'decoded-size-missing'
        ? 'At least one active batch has no decoded size bound, so the process decoded-memory upper bound cannot be calculated.'
        : code === 'within-budget'
          ? `The decoded-memory upper bound is ${amount} bytes against a ${budget} byte process budget; equality fits.`
          : code === 'budget-already-crossed'
            ? `The decoded-memory upper bound is ${amount} bytes against a ${budget} byte process budget; the supplied baseline also exceeds it.`
            : `The decoded-memory upper bound is ${amount} bytes against a ${budget} byte process budget; this bound exceeds budget but does not establish exhaustion.`;
    return {
      code,
      process,
      revision,
      file,
      ...(line === undefined ? {} : { line }),
      evidenceLevel: 'model_inferred',
      budgetBytes: budget.toString(),
      ...(before === undefined ? {} : { before }),
      after,
      explanation,
    };
  });
  observations.sort((a, b) => (a.process < b.process ? -1 : a.process > b.process ? 1 : 0));
  return { observations };
}
