/** Offline comparison of configured queue producer batches against explicit transport byte limits. */
export const QUEUE_BATCH_BYTE_FIT_VERSION = '1.0.0';

const MAX_ENTRIES = 1_000;
const MAX_IDENTITY_LENGTH = 256;

export interface QueueBatchByteFitEntry {
  readonly queueIdentity: string;
  readonly producerIdentity: string;
  readonly itemCount: number;
  readonly fixedFramingBytes: number;
  readonly perItemFramingBytes: number;
  readonly maxSerializedItemBytes?: number;
  readonly transportByteLimit: number;
}

export interface QueueBatchByteFitSnapshot {
  readonly complete: boolean;
  readonly entries: readonly QueueBatchByteFitEntry[];
}

export interface QueueBatchByteFitInput {
  readonly before: QueueBatchByteFitSnapshot;
  readonly after: QueueBatchByteFitSnapshot;
}

export type QueueBatchByteFitDiagnostic =
  | {
      readonly code: 'single-item-exceeds-transport-limit' | 'batch-exceeds-transport-limit';
      readonly queueIdentity: string;
      readonly producerIdentity: string;
      readonly estimatedBatchBytes: number;
      readonly singleItemBytes: number;
      readonly transportByteLimit: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'incomplete-input'; readonly evidenceLevel: 'model_inferred' };

export interface QueueBatchByteFitResult {
  readonly validatorVersion: typeof QUEUE_BATCH_BYTE_FIT_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly QueueBatchByteFitDiagnostic[];
}

function invalid(): never {
  throw new Error('invalid or oversized queue batch byte fit input');
}

function validBytes(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function validIdentity(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_IDENTITY_LENGTH &&
    value.trim() === value &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function key(entry: QueueBatchByteFitEntry): string {
  return `${entry.queueIdentity.length}:${entry.queueIdentity}${entry.producerIdentity}`;
}

function normalizeSnapshot(
  snapshot: QueueBatchByteFitSnapshot,
): Map<string, QueueBatchByteFitEntry> {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.entries) ||
    snapshot.entries.length > MAX_ENTRIES
  )
    return invalid();

  const entries = new Map<string, QueueBatchByteFitEntry>();
  for (const candidate of snapshot.entries) {
    if (
      !candidate ||
      typeof candidate !== 'object' ||
      Array.isArray(candidate) ||
      !validIdentity(candidate.queueIdentity) ||
      !validIdentity(candidate.producerIdentity) ||
      !validBytes(candidate.itemCount) ||
      !validBytes(candidate.fixedFramingBytes) ||
      !validBytes(candidate.perItemFramingBytes) ||
      !validBytes(candidate.transportByteLimit) ||
      (candidate.maxSerializedItemBytes !== undefined &&
        !validBytes(candidate.maxSerializedItemBytes))
    )
      return invalid();
    const identity = key(candidate);
    if (entries.has(identity)) return invalid();
    entries.set(identity, { ...candidate });
  }
  return entries;
}

function incomplete(): QueueBatchByteFitResult {
  return {
    validatorVersion: QUEUE_BATCH_BYTE_FIT_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'incomplete-input', evidenceLevel: 'model_inferred' }],
  };
}

function safeBatchBytes(entry: QueueBatchByteFitEntry): number | undefined {
  const itemBytes = entry.perItemFramingBytes + (entry.maxSerializedItemBytes ?? 0);
  const repeatedBytes = entry.itemCount * itemBytes;
  const total = entry.fixedFramingBytes + repeatedBytes;
  if (
    !Number.isSafeInteger(itemBytes) ||
    !Number.isSafeInteger(repeatedBytes) ||
    !Number.isSafeInteger(total)
  )
    return undefined;
  return total;
}

/** Compares retained queue/producer pairs; all findings are possible configuration mismatches. */
export function compareQueueBatchByteFit(input: QueueBatchByteFitInput): QueueBatchByteFitResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  if (!input.before.complete || !input.after.complete) return incomplete();

  const retained = [...after.entries()]
    .filter(([identity]) => before.has(identity))
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  const diagnostics: QueueBatchByteFitDiagnostic[] = [];
  for (const [, entry] of retained) {
    if (entry.maxSerializedItemBytes === undefined) return incomplete();
    const singleItemBytes = entry.perItemFramingBytes + entry.maxSerializedItemBytes;
    const estimatedBatchBytes = safeBatchBytes(entry);
    if (!Number.isSafeInteger(singleItemBytes) || estimatedBatchBytes === undefined)
      return incomplete();
    if (entry.itemCount === 0) continue;
    if (singleItemBytes > entry.transportByteLimit) {
      diagnostics.push({
        code: 'single-item-exceeds-transport-limit',
        queueIdentity: entry.queueIdentity,
        producerIdentity: entry.producerIdentity,
        estimatedBatchBytes,
        singleItemBytes,
        transportByteLimit: entry.transportByteLimit,
        evidenceLevel: 'model_inferred',
      });
    } else if (estimatedBatchBytes > entry.transportByteLimit) {
      diagnostics.push({
        code: 'batch-exceeds-transport-limit',
        queueIdentity: entry.queueIdentity,
        producerIdentity: entry.producerIdentity,
        estimatedBatchBytes,
        singleItemBytes,
        transportByteLimit: entry.transportByteLimit,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  return {
    validatorVersion: QUEUE_BATCH_BYTE_FIT_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
