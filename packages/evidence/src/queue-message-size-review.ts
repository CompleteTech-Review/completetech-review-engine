/** Bounded offline comparison of declared message sizes along a supplied queue path. */
export type ByteUnit = 'bytes' | 'KiB' | 'MiB' | 'GiB';
export interface MessageSize {
  readonly value: number;
  readonly unit: ByteUnit;
}
export interface MessageLocation {
  readonly file: string;
  readonly line?: number;
}
export interface QueueMessageSizeStage {
  readonly queue: { readonly scope: string; readonly name: string };
  readonly revision: string;
  readonly location: MessageLocation;
  readonly maximum: MessageSize | { readonly kind: 'unknown' };
  readonly representation: string | { readonly kind: 'unknown' };
  readonly overhead:
    | { readonly kind: 'known'; readonly value: number; readonly unit: ByteUnit }
    | { readonly kind: 'unknown' };
}
export interface QueueMessageConsumerStage extends QueueMessageSizeStage {
  readonly consumer: { readonly group: string; readonly name: string };
}
export interface QueueMessageSizeInput {
  readonly headSha: string;
  readonly producer: {
    readonly revision: string;
    readonly location: MessageLocation;
    readonly maximum: MessageSize | { readonly kind: 'unknown' };
    readonly representation: string | { readonly kind: 'unknown' };
  };
  readonly queues: readonly QueueMessageSizeStage[];
  readonly consumers: readonly QueueMessageConsumerStage[];
}
export interface QueueMessageSizeObservation {
  readonly code: 'producer-size-exceeds-limit' | 'unresolved';
  readonly stage: 'queue' | 'consumer';
  readonly queue: QueueMessageSizeStage['queue'];
  readonly consumer?: QueueMessageConsumerStage['consumer'];
  readonly revision: string;
  readonly file: string;
  readonly line?: number;
  readonly producerFile: string;
  readonly producerLine?: number;
  readonly headSha: string;
  readonly evidenceLevel: 'model_inferred';
  readonly producerMaximum?: MessageSize;
  readonly maximum?: MessageSize;
  readonly reason?: 'unknown-setting' | 'unknown-overhead' | 'different-representation';
  readonly explanation: string;
}

const MAX_STAGES = 1000;
const factors: Record<ByteUnit, bigint> = {
  bytes: 1n,
  KiB: 1024n,
  MiB: 1024n ** 2n,
  GiB: 1024n ** 3n,
};
function fail(message: string): never {
  throw new Error(`Invalid queue message size review input: ${message}`);
}
function record(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function exactKeys(v: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(v).every((key) => keys.includes(key));
}
function str(v: unknown, label: string, max = 512): string {
  if (typeof v !== 'string' || !v.trim() || v.trim().length > max)
    fail(`${label} must be a non-empty string up to ${max} characters`);
  return v.trim();
}
function loc(v: unknown): MessageLocation {
  if (!record(v) || !exactKeys(v, ['file', 'line'])) fail('invalid source location');
  const file = str(v.file, 'location.file', 1024);
  if (v.line === undefined) return { file };
  if (typeof v.line !== 'number' || !Number.isSafeInteger(v.line) || v.line < 1)
    fail('location.line must be a positive safe integer');
  return { file, line: v.line };
}
function size(v: unknown, label: string): MessageSize | { readonly kind: 'unknown' } {
  if (record(v) && v.kind === 'unknown' && exactKeys(v, ['kind'])) return { kind: 'unknown' };
  if (
    !record(v) ||
    !exactKeys(v, ['value', 'unit']) ||
    typeof v.value !== 'number' ||
    !Number.isSafeInteger(v.value) ||
    v.value < 0 ||
    typeof v.unit !== 'string' ||
    !Object.hasOwn(factors, v.unit)
  )
    fail(`${label} must be unknown or a non-negative integer with an explicit byte unit`);
  return { value: v.value as number, unit: v.unit as ByteUnit };
}
function representation(v: unknown): string | { readonly kind: 'unknown' } {
  if (record(v) && v.kind === 'unknown' && exactKeys(v, ['kind'])) return { kind: 'unknown' };
  return str(v, 'representation', 128);
}
function queueId(v: unknown): QueueMessageSizeStage['queue'] {
  if (!record(v) || !exactKeys(v, ['scope', 'name']))
    fail('queue identity must contain only scope and name');
  return { scope: str(v.scope, 'queue.scope'), name: str(v.name, 'queue.name') };
}
function stage(
  v: unknown,
  consumerStage: boolean,
): QueueMessageSizeStage | QueueMessageConsumerStage {
  const allowed = [
    'queue',
    'revision',
    'location',
    'maximum',
    'representation',
    'overhead',
    ...(consumerStage ? ['consumer'] : []),
  ];
  if (!record(v) || !exactKeys(v, allowed)) fail('stage contains unexpected fields');
  let overhead: QueueMessageSizeStage['overhead'];
  if (record(v.overhead) && v.overhead.kind === 'unknown' && exactKeys(v.overhead, ['kind']))
    overhead = { kind: 'unknown' };
  else if (
    record(v.overhead) &&
    exactKeys(v.overhead, ['kind', 'value', 'unit']) &&
    v.overhead.kind === 'known'
  ) {
    const parsed = size({ value: v.overhead.value, unit: v.overhead.unit }, 'overhead');
    if ('kind' in parsed) fail('overhead must be known or unknown');
    overhead = { kind: 'known', ...parsed };
  } else fail('overhead must be known or unknown');
  const common = {
    queue: queueId(v.queue),
    revision: str(v.revision, 'revision', 256),
    location: loc(v.location),
    maximum: size(v.maximum, 'maximum'),
    representation: representation(v.representation),
    overhead,
  };
  if (!consumerStage) return common;
  if (!record(v.consumer) || !exactKeys(v.consumer, ['group', 'name']))
    fail('consumer identity must contain only group and name');
  return {
    ...common,
    consumer: {
      group: str(v.consumer.group, 'consumer.group'),
      name: str(v.consumer.name, 'consumer.name'),
    },
  };
}
function key(queue: QueueMessageSizeStage['queue']): string {
  return JSON.stringify([queue.scope, queue.name]);
}
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Compare only caller-normalized declarations; the helper does not inspect payloads or runtime traffic. */
export function reviewQueueMessageSize(input: unknown): {
  readonly observations: readonly QueueMessageSizeObservation[];
} {
  if (!record(input) || !exactKeys(input, ['headSha', 'producer', 'queues', 'consumers']))
    fail('input must contain headSha, producer, queues, and consumers');
  if (typeof input.headSha !== 'string' || !/^[a-f0-9]{40}$/.test(input.headSha))
    fail('headSha must be a 40-character lowercase hexadecimal SHA');
  if (
    !record(input.producer) ||
    !exactKeys(input.producer, ['revision', 'location', 'maximum', 'representation'])
  )
    fail('invalid producer');
  const producer = {
    revision: str(input.producer.revision, 'producer.revision', 256),
    location: loc(input.producer.location),
    maximum: size(input.producer.maximum, 'producer.maximum'),
    representation: representation(input.producer.representation),
  };
  const parseList = (v: unknown, consumerStage: boolean) => {
    if (!Array.isArray(v) || v.length > MAX_STAGES)
      fail(`stage list must contain at most ${MAX_STAGES} entries`);
    return v.map(
      (item) => stage(item, consumerStage) as QueueMessageSizeStage | QueueMessageConsumerStage,
    );
  };
  const queues = parseList(input.queues, false) as QueueMessageSizeStage[];
  const consumers = parseList(input.consumers, true) as QueueMessageConsumerStage[];
  const revisions = new Set([
    producer.revision,
    ...queues.map((s) => s.revision),
    ...consumers.map((s) => s.revision),
  ]);
  if (revisions.size > 1) fail('mixed revisions in supplied path');
  const queueKeys = new Set<string>();
  for (const q of queues) {
    const k = key(q.queue);
    if (queueKeys.has(k)) fail('duplicate queue binding');
    queueKeys.add(k);
  }
  const consumerKeys = new Set<string>();
  for (const c of consumers) {
    const k = JSON.stringify([key(c.queue), c.consumer.group, c.consumer.name]);
    if (consumerKeys.has(k)) fail('duplicate consumer binding');
    consumerKeys.add(k);
    if (!queueKeys.has(key(c.queue)))
      fail('consumer binding references a queue outside the supplied path');
  }
  const observations: QueueMessageSizeObservation[] = [];
  const add = (
    s: QueueMessageSizeStage,
    stageName: 'queue' | 'consumer',
    consumer?: QueueMessageConsumerStage['consumer'],
  ) => {
    const base = {
      stage: stageName,
      queue: s.queue,
      ...(consumer ? { consumer } : {}),
      revision: s.revision,
      file: s.location.file,
      ...(s.location.line === undefined ? {} : { line: s.location.line }),
      producerFile: producer.location.file,
      ...(producer.location.line === undefined ? {} : { producerLine: producer.location.line }),
      headSha: input.headSha as string,
      evidenceLevel: 'model_inferred' as const,
    };
    let reason: QueueMessageSizeObservation['reason'];
    if (
      'kind' in producer.maximum ||
      'kind' in s.maximum ||
      typeof producer.representation !== 'string' ||
      typeof s.representation !== 'string'
    )
      reason = 'unknown-setting';
    else if (s.overhead.kind === 'unknown') reason = 'unknown-overhead';
    else if (producer.representation !== s.representation) reason = 'different-representation';
    if (reason) {
      observations.push({
        ...base,
        code: 'unresolved',
        reason,
        explanation:
          'Declared size compatibility is unresolved because a required setting, encoding overhead, or payload representation is unknown or differs.',
      });
      return;
    }
    if (s.overhead.kind !== 'known') return;
    const limit = s.maximum as MessageSize;
    const overhead: MessageSize = { value: s.overhead.value, unit: s.overhead.unit };
    const adjusted = {
      value: (producer.maximum as MessageSize).value,
      unit: (producer.maximum as MessageSize).unit,
    };
    // Compare with exact integer arithmetic, adding known overhead in bytes without rounding.
    const required =
      BigInt(adjusted.value) * factors[adjusted.unit] +
      BigInt(overhead.value) * factors[overhead.unit];
    const available = BigInt(limit.value) * factors[limit.unit];
    if (required > available)
      observations.push({
        ...base,
        code: 'producer-size-exceeds-limit',
        producerMaximum: producer.maximum as MessageSize,
        maximum: limit,
        explanation:
          'The caller supplied producer maximum plus known encoding overhead exceeds this downstream declared maximum.',
      });
  };
  for (const q of queues) add(q, 'queue');
  for (const c of consumers) add(c, 'consumer', c.consumer);
  observations.sort(
    (a, b) =>
      (a.stage === b.stage ? 0 : a.stage === 'queue' ? -1 : 1) ||
      cmp(a.queue.scope, b.queue.scope) ||
      cmp(a.queue.name, b.queue.name) ||
      cmp(a.consumer?.group ?? '', b.consumer?.group ?? '') ||
      cmp(a.consumer?.name ?? '', b.consumer?.name ?? '') ||
      cmp(a.code, b.code),
  );
  return { observations };
}
