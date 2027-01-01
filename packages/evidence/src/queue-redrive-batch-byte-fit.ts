/** Offline worst-case sizing for explicitly configured queue redrive batches. */
export const QUEUE_REDRIVE_BATCH_BYTE_FIT_VERSION = '1.0.0';

const MAX_ROUTES = 1_000;
const MAX_OVERHEADS = 20;

export interface QueueRedriveBatchByteFitSource {
  readonly file: string;
  readonly line?: number;
}

export interface QueueRedriveBatchByteFitRoute {
  readonly id: string;
  readonly revision: string;
  readonly source: QueueRedriveBatchByteFitSource;
  readonly sourceBatchCount: number;
  readonly perRecordMaximumBytes: number;
  readonly metadataOverheads: readonly {
    readonly scope: 'per-record' | 'per-batch';
    readonly bytes: number;
  }[];
  /** Omit when the transport envelope size is not known from configuration. */
  readonly envelopeBytes?: number;
  readonly destination: {
    readonly source: QueueRedriveBatchByteFitSource;
    readonly maximumBatchCount: number;
    readonly maximumBatchBytes: number;
  };
}

export interface QueueRedriveBatchByteFitObservation {
  readonly routeId: string;
  readonly revision: string;
  readonly source: QueueRedriveBatchByteFitSource;
  readonly destinationSource: QueueRedriveBatchByteFitSource;
  readonly sourceBatchCount: number;
  readonly destinationMaximumBatchCount: number;
  readonly destinationMaximumBatchBytes: string;
  readonly envelopeBytes: string | null;
  readonly perRecordMaximumBytes: string;
  readonly perRecordMetadataBytes: string;
  readonly perBatchMetadataBytes: string;
  readonly worstCaseBatchBytes: string | null;
  readonly largestFittingCount: string | null;
  readonly overflow: 'none' | 'possible' | 'guaranteed' | 'unknown';
  readonly evidenceLevel: 'model_inferred';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(): never {
  throw new Error('Invalid queue redrive batch byte fit input');
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 1_024;
}

function safeInteger(value: unknown, minimum: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum;
}

function parseSource(value: unknown): QueueRedriveBatchByteFitSource {
  if (!isRecord(value) || !text(value.file)) fail();
  if (value.line !== undefined && !safeInteger(value.line, 1)) fail();
  if (Object.keys(value).some((key) => key !== 'file' && key !== 'line')) fail();
  return { file: value.file, ...(value.line === undefined ? {} : { line: value.line }) };
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Calculate deterministic configured bounds; no provider defaults or traffic are inferred. */
export function reviewQueueRedriveBatchByteFit(input: unknown): {
  readonly validatorVersion: typeof QUEUE_REDRIVE_BATCH_BYTE_FIT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly observations: readonly QueueRedriveBatchByteFitObservation[];
} {
  if (!isRecord(input) || Object.keys(input).length !== 1 || !Array.isArray(input.routes)) fail();
  if (input.routes.length > MAX_ROUTES) fail();
  const seen = new Set<string>();
  const observations = input.routes.map((value): QueueRedriveBatchByteFitObservation => {
    if (!isRecord(value)) fail();
    const required = [
      'id',
      'revision',
      'source',
      'sourceBatchCount',
      'perRecordMaximumBytes',
      'metadataOverheads',
      'destination',
    ];
    if (
      required.some((key) => !(key in value)) ||
      Object.keys(value).some((key) => ![...required, 'envelopeBytes'].includes(key))
    )
      fail();
    if (
      !text(value.id) ||
      !text(value.revision) ||
      !safeInteger(value.sourceBatchCount, 1) ||
      !safeInteger(value.perRecordMaximumBytes, 0) ||
      !Array.isArray(value.metadataOverheads) ||
      value.metadataOverheads.length > MAX_OVERHEADS ||
      (value.envelopeBytes !== undefined && !safeInteger(value.envelopeBytes, 0))
    )
      fail();
    if (seen.has(value.id)) fail();
    seen.add(value.id);
    const source = parseSource(value.source);
    if (
      !isRecord(value.destination) ||
      Object.keys(value.destination).length !== 3 ||
      !('source' in value.destination) ||
      !('maximumBatchCount' in value.destination) ||
      !('maximumBatchBytes' in value.destination) ||
      !safeInteger(value.destination.maximumBatchCount, 1) ||
      !safeInteger(value.destination.maximumBatchBytes, 0)
    )
      fail();
    const destinationSource = parseSource(value.destination.source);
    let perRecordMetadata = 0n;
    let perBatchMetadata = 0n;
    for (const overhead of value.metadataOverheads) {
      if (
        !isRecord(overhead) ||
        Object.keys(overhead).length !== 2 ||
        (overhead.scope !== 'per-record' && overhead.scope !== 'per-batch') ||
        !safeInteger(overhead.bytes, 0)
      )
        fail();
      if (overhead.scope === 'per-record') perRecordMetadata += BigInt(overhead.bytes);
      else perBatchMetadata += BigInt(overhead.bytes);
    }
    const count = BigInt(value.sourceBatchCount);
    const perRecord = BigInt(value.perRecordMaximumBytes) + perRecordMetadata;
    const envelope = value.envelopeBytes === undefined ? null : BigInt(value.envelopeBytes);
    const destinationBytes = BigInt(value.destination.maximumBatchBytes);
    const destinationCount = BigInt(value.destination.maximumBatchCount);
    const fixedBytes = perBatchMetadata + (envelope ?? 0n);
    const worst = envelope === null ? null : count * perRecord + fixedBytes;
    const byBytes =
      envelope === null
        ? null
        : perRecord === 0n
          ? destinationCount
          : destinationBytes < fixedBytes
            ? 0n
            : (destinationBytes - fixedBytes) / perRecord;
    const largest =
      byBytes === null ? null : byBytes < destinationCount ? byBytes : destinationCount;
    const countExceeded = count > destinationCount;
    const byteExceeded = worst !== null && worst > destinationBytes;
    return {
      routeId: value.id,
      revision: value.revision,
      source,
      destinationSource,
      sourceBatchCount: value.sourceBatchCount,
      destinationMaximumBatchCount: value.destination.maximumBatchCount,
      destinationMaximumBatchBytes: destinationBytes.toString(),
      envelopeBytes: envelope?.toString() ?? null,
      perRecordMaximumBytes: BigInt(value.perRecordMaximumBytes).toString(),
      perRecordMetadataBytes: perRecordMetadata.toString(),
      perBatchMetadataBytes: perBatchMetadata.toString(),
      worstCaseBatchBytes: worst?.toString() ?? null,
      largestFittingCount: largest?.toString() ?? null,
      overflow: countExceeded
        ? 'guaranteed'
        : byteExceeded
          ? 'possible'
          : worst === null
            ? 'unknown'
            : 'none',
      evidenceLevel: 'model_inferred',
    };
  });
  observations.sort((a, b) => compare(a.routeId, b.routeId));
  return {
    validatorVersion: QUEUE_REDRIVE_BATCH_BYTE_FIT_VERSION,
    evidenceLevel: 'model_inferred',
    observations,
  };
}
