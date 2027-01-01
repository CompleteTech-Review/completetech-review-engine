/** Bounded offline comparison of source queue and dead-letter destination message size limits. */
import {
  type ByteUnit,
  type MessageLocation,
  type MessageSize,
  reviewQueueMessageSize,
} from './queue-message-size-review.js';

export type { ByteUnit, MessageLocation, MessageSize };

export interface QueueIdentity {
  readonly scope: string;
  readonly name: string;
}

export interface QueueRedriveQueue {
  readonly queue: QueueIdentity;
  readonly revision: string;
  readonly location: MessageLocation;
  readonly maximum: MessageSize | { readonly kind: 'unknown' };
  readonly representation: string | { readonly kind: 'unknown' };
}

export interface QueueRedriveBinding {
  readonly source: QueueIdentity;
  readonly destination: QueueIdentity;
  readonly revision: string;
  readonly location: MessageLocation;
  readonly forwardingOverhead:
    | { readonly kind: 'known'; readonly value: number; readonly unit: ByteUnit }
    | { readonly kind: 'unknown' };
}

export interface QueueRedriveMessageSizeFitInput {
  readonly headSha: string;
  readonly queues: readonly QueueRedriveQueue[];
  readonly bindings: readonly QueueRedriveBinding[];
}

export type QueueRedriveMessageSizeUnresolvedReason =
  | 'unresolved-source'
  | 'unresolved-target'
  | 'unknown-limit'
  | 'unknown-representation'
  | 'unknown-overhead'
  | 'different-representation';

export interface QueueRedriveMessageSizeFitObservation {
  readonly code: 'destination-size-exceeded' | 'unresolved';
  readonly source: QueueIdentity;
  readonly destination: QueueIdentity;
  readonly revision: string;
  readonly headSha: string;
  readonly evidenceLevel: 'model_inferred';
  readonly bindingFile: string;
  readonly bindingLine?: number;
  readonly sourceFile?: string;
  readonly sourceLine?: number;
  readonly destinationFile?: string;
  readonly destinationLine?: number;
  readonly sourceMaximum?: MessageSize;
  readonly destinationMaximum?: MessageSize;
  readonly forwardingOverhead?: MessageSize;
  readonly requiredBytes?: number;
  readonly availableBytes?: number;
  readonly byteDeficit?: number;
  readonly reason?: QueueRedriveMessageSizeUnresolvedReason;
  readonly explanation: string;
}

const MAX_ENTRIES = 1000;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const factors: Record<ByteUnit, bigint> = {
  bytes: 1n,
  KiB: 1024n,
  MiB: 1024n ** 2n,
  GiB: 1024n ** 3n,
};

function fail(message: string): never {
  throw new Error(`Invalid queue redrive message size fit input: ${message}`);
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function str(value: unknown, label: string, max = 512): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    fail(`${label} must be a non-empty string up to ${max} characters`);
  }
  return value.trim();
}

function loc(value: unknown, label: string): MessageLocation {
  if (!record(value) || !exactKeys(value, ['file', 'line'])) {
    fail(`invalid ${label} location`);
  }
  const file = str(value.file, `${label}.file`, 1024);
  if (value.line === undefined) return { file };
  if (typeof value.line !== 'number' || !Number.isSafeInteger(value.line) || value.line < 1) {
    fail(`${label}.line must be a positive safe integer`);
  }
  return { file, line: value.line };
}

function size(value: unknown, label: string): MessageSize | { readonly kind: 'unknown' } {
  if (record(value) && value.kind === 'unknown' && exactKeys(value, ['kind'])) {
    return { kind: 'unknown' };
  }
  if (
    !record(value) ||
    !exactKeys(value, ['value', 'unit']) ||
    typeof value.value !== 'number' ||
    !Number.isSafeInteger(value.value) ||
    value.value < 0 ||
    typeof value.unit !== 'string' ||
    !Object.hasOwn(factors, value.unit)
  ) {
    fail(`${label} must be unknown or a non-negative integer with an explicit byte unit`);
  }
  return { value: value.value as number, unit: value.unit as ByteUnit };
}

function representation(value: unknown, label: string): string | { readonly kind: 'unknown' } {
  if (record(value) && value.kind === 'unknown' && exactKeys(value, ['kind'])) {
    return { kind: 'unknown' };
  }
  return str(value, label, 128);
}

function queueId(value: unknown, label: string): QueueIdentity {
  if (!record(value) || !exactKeys(value, ['scope', 'name'])) {
    fail(`${label} must contain only scope and name`);
  }
  return { scope: str(value.scope, `${label}.scope`), name: str(value.name, `${label}.name`) };
}

function toSafeBytes(value: MessageSize, label: string): bigint {
  const bytes = BigInt(value.value) * factors[value.unit];
  if (bytes > MAX_SAFE) {
    fail(`unsafe arithmetic: ${label} exceeds Number.MAX_SAFE_INTEGER bytes`);
  }
  return bytes;
}

function queueKey(queue: QueueIdentity): string {
  return JSON.stringify([queue.scope, queue.name]);
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function parseQueue(value: unknown): QueueRedriveQueue {
  if (
    !record(value) ||
    !exactKeys(value, ['queue', 'revision', 'location', 'maximum', 'representation'])
  ) {
    fail('queue entry contains unexpected fields');
  }
  const maximum = size(value.maximum, 'queue.maximum');
  if (!('kind' in maximum)) toSafeBytes(maximum, 'queue.maximum');
  return {
    queue: queueId(value.queue, 'queue'),
    revision: str(value.revision, 'queue.revision', 256),
    location: loc(value.location, 'queue.location'),
    maximum,
    representation: representation(value.representation, 'queue.representation'),
  };
}

function parseBinding(value: unknown): QueueRedriveBinding {
  if (
    !record(value) ||
    !exactKeys(value, ['source', 'destination', 'revision', 'location', 'forwardingOverhead'])
  ) {
    fail('binding entry contains unexpected fields');
  }
  let forwardingOverhead: QueueRedriveBinding['forwardingOverhead'];
  if (
    record(value.forwardingOverhead) &&
    value.forwardingOverhead.kind === 'unknown' &&
    exactKeys(value.forwardingOverhead, ['kind'])
  ) {
    forwardingOverhead = { kind: 'unknown' };
  } else if (
    record(value.forwardingOverhead) &&
    exactKeys(value.forwardingOverhead, ['kind', 'value', 'unit']) &&
    value.forwardingOverhead.kind === 'known'
  ) {
    const parsed = size(
      { value: value.forwardingOverhead.value, unit: value.forwardingOverhead.unit },
      'binding.forwardingOverhead',
    );
    if ('kind' in parsed) fail('binding.forwardingOverhead must be known or unknown');
    toSafeBytes(parsed, 'binding.forwardingOverhead');
    forwardingOverhead = { kind: 'known', ...parsed };
  } else {
    fail('binding.forwardingOverhead must be known or unknown');
  }
  return {
    source: queueId(value.source, 'binding.source'),
    destination: queueId(value.destination, 'binding.destination'),
    revision: str(value.revision, 'binding.revision', 256),
    location: loc(value.location, 'binding.location'),
    forwardingOverhead,
  };
}

/**
 * Checks whether each declared dead-letter destination can accept the largest message permitted by
 * its source queue plus caller-specified forwarding overhead accounted for exactly once.
 */
export function reviewQueueRedriveMessageSizeFit(input: unknown): {
  readonly observations: readonly QueueRedriveMessageSizeFitObservation[];
} {
  if (!record(input) || !exactKeys(input, ['headSha', 'queues', 'bindings'])) {
    fail('input must contain headSha, queues, and bindings');
  }
  if (typeof input.headSha !== 'string' || !/^[a-f0-9]{40}$/.test(input.headSha)) {
    fail('headSha must be a 40-character lowercase hexadecimal SHA');
  }
  if (!Array.isArray(input.queues) || input.queues.length > MAX_ENTRIES) {
    fail(`queues must contain at most ${MAX_ENTRIES} entries`);
  }
  if (!Array.isArray(input.bindings) || input.bindings.length > MAX_ENTRIES) {
    fail(`bindings must contain at most ${MAX_ENTRIES} entries`);
  }

  const queues = input.queues.map(parseQueue);
  const bindings = input.bindings.map(parseBinding);

  const revisions = new Set([
    ...queues.map((entry) => entry.revision),
    ...bindings.map((entry) => entry.revision),
  ]);
  if (revisions.size > 1) fail('mixed revisions in supplied topology');

  const queueMap = new Map<string, QueueRedriveQueue>();
  for (const entry of queues) {
    const k = queueKey(entry.queue);
    if (queueMap.has(k)) fail('duplicate queue definition');
    queueMap.set(k, entry);
  }

  const seenSources = new Set<string>();
  for (const entry of bindings) {
    const k = queueKey(entry.source);
    if (seenSources.has(k)) fail('duplicate redrive binding for source queue');
    seenSources.add(k);
  }

  const headSha = input.headSha;
  const observations: QueueRedriveMessageSizeFitObservation[] = [];

  for (const binding of bindings) {
    const source = queueMap.get(queueKey(binding.source));
    const destination = queueMap.get(queueKey(binding.destination));
    const base = {
      source: { ...binding.source },
      destination: { ...binding.destination },
      revision: binding.revision,
      headSha,
      evidenceLevel: 'model_inferred' as const,
      bindingFile: binding.location.file,
      ...(binding.location.line === undefined ? {} : { bindingLine: binding.location.line }),
      ...(source
        ? {
            sourceFile: source.location.file,
            ...(source.location.line === undefined ? {} : { sourceLine: source.location.line }),
          }
        : {}),
      ...(destination
        ? {
            destinationFile: destination.location.file,
            ...(destination.location.line === undefined
              ? {}
              : { destinationLine: destination.location.line }),
          }
        : {}),
    };

    if (!source) {
      observations.push({
        ...base,
        code: 'unresolved',
        reason: 'unresolved-source',
        explanation:
          'Redrive size fit is unresolved because the binding source queue is not declared.',
      });
      continue;
    }

    if (!destination) {
      observations.push({
        ...base,
        code: 'unresolved',
        reason: 'unresolved-target',
        explanation:
          'Redrive size fit is unresolved because the declared dead-letter destination is not declared.',
      });
      continue;
    }

    let sourceBytes: bigint | undefined;
    let destinationBytes: bigint | undefined;
    let overheadBytes: bigint | undefined;
    if (!('kind' in source.maximum)) sourceBytes = toSafeBytes(source.maximum, 'source.maximum');
    if (!('kind' in destination.maximum)) {
      destinationBytes = toSafeBytes(destination.maximum, 'destination.maximum');
    }
    if (binding.forwardingOverhead.kind === 'known') {
      overheadBytes = toSafeBytes(
        { value: binding.forwardingOverhead.value, unit: binding.forwardingOverhead.unit },
        'binding.forwardingOverhead',
      );
    }
    if (sourceBytes !== undefined && overheadBytes !== undefined) {
      if (sourceBytes + overheadBytes > MAX_SAFE) {
        fail('unsafe arithmetic: source maximum plus forwarding overhead exceeds safe integer');
      }
    }

    let unresolvedReason: QueueRedriveMessageSizeUnresolvedReason | undefined;
    if ('kind' in source.maximum || 'kind' in destination.maximum) {
      unresolvedReason = 'unknown-limit';
    } else if (
      typeof source.representation !== 'string' ||
      typeof destination.representation !== 'string'
    ) {
      unresolvedReason = 'unknown-representation';
    } else if (binding.forwardingOverhead.kind === 'unknown') {
      unresolvedReason = 'unknown-overhead';
    } else if (source.representation !== destination.representation) {
      unresolvedReason = 'different-representation';
    }

    if (unresolvedReason) {
      observations.push({
        ...base,
        code: 'unresolved',
        reason: unresolvedReason,
        explanation:
          'Redrive size fit is unresolved because a required limit, representation, or forwarding overhead is unknown or differs.',
      });
      continue;
    }

    const review = reviewQueueMessageSize({
      headSha,
      producer: {
        revision: source.revision,
        location: source.location,
        maximum: source.maximum,
        representation: source.representation,
      },
      queues: [
        {
          queue: destination.queue,
          revision: destination.revision,
          location: destination.location,
          maximum: destination.maximum,
          representation: destination.representation,
          overhead: binding.forwardingOverhead,
        },
      ],
      consumers: [],
    });

    const mismatch = review.observations.find(
      (observation) => observation.code === 'producer-size-exceeds-limit',
    );
    if (!mismatch || sourceBytes === undefined || destinationBytes === undefined) continue;
    if (overheadBytes === undefined || binding.forwardingOverhead.kind !== 'known') continue;

    const requiredBytes = sourceBytes + overheadBytes;
    const byteDeficit = requiredBytes - destinationBytes;
    observations.push({
      ...base,
      code: 'destination-size-exceeded',
      sourceMaximum: { ...(source.maximum as MessageSize) },
      destinationMaximum: { ...(destination.maximum as MessageSize) },
      forwardingOverhead: {
        value: binding.forwardingOverhead.value,
        unit: binding.forwardingOverhead.unit,
      },
      requiredBytes: Number(requiredBytes),
      availableBytes: Number(destinationBytes),
      byteDeficit: Number(byteDeficit),
      explanation:
        'The source queue maximum plus caller-specified forwarding overhead exceeds the declared dead-letter destination maximum.',
    });
  }

  observations.sort(
    (a, b) =>
      cmp(a.source.scope, b.source.scope) ||
      cmp(a.source.name, b.source.name) ||
      cmp(a.destination.scope, b.destination.scope) ||
      cmp(a.destination.name, b.destination.name) ||
      cmp(a.code, b.code) ||
      cmp(a.reason ?? '', b.reason ?? ''),
  );

  return { observations };
}
