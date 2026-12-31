export type QueueInflightPrefetchSemantics =
  'per-consumer' | 'per-connection' | 'per-channel' | 'unknown';

export interface QueueInflightAllocation {
  readonly queue: { readonly scope: string; readonly name: string };
  readonly consumer: { readonly group: string; readonly name: string };
  readonly replica: string;
  readonly revision: string;
  readonly location: { readonly file: string; readonly line?: number };
  readonly connectionId?: string;
  readonly channelId?: string;
  readonly prefetch:
    | {
        readonly kind: 'finite';
        readonly value: number;
        readonly unit: string;
        readonly semantics: QueueInflightPrefetchSemantics;
      }
    | { readonly kind: 'unlimited'; readonly semantics: QueueInflightPrefetchSemantics }
    | { readonly kind: 'unknown' };
  readonly concurrency:
    { readonly kind: 'finite'; readonly value: number } | { readonly kind: 'unknown' };
  readonly replicas:
    { readonly kind: 'finite'; readonly value: number } | { readonly kind: 'unknown' };
}

export interface QueueInflightLimit {
  readonly queue: { readonly scope: string; readonly name: string };
  readonly revision: string;
  readonly location: { readonly file: string; readonly line?: number };
  readonly maximum: { readonly value: number; readonly unit: string };
}

export type QueueInflightTotal =
  | { readonly kind: 'finite'; readonly value: number }
  | { readonly kind: 'overflow'; readonly exact: string }
  | { readonly kind: 'unlimited' }
  | { readonly kind: 'unknown' };

export interface QueueInflightObservation {
  readonly code:
    'within-limit' | 'capacity-exceeded' | 'capacity-exceeded-unverified' | 'observation-missing';
  readonly queue: { readonly scope: string; readonly name: string };
  readonly revision: string;
  readonly headSha: string;
  readonly groups: readonly {
    readonly group: string;
    readonly consumer: string;
    readonly replica: string;
    readonly maximum: QueueInflightTotal;
  }[];
  readonly total: QueueInflightTotal;
  readonly limit: {
    readonly maximum: { readonly value: number; readonly unit: string };
    readonly file: string;
    readonly line?: number;
  };
  readonly explanation: string;
}

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const MAX_ENTRIES = 1000;
const semantics = new Set<QueueInflightPrefetchSemantics>([
  'per-consumer',
  'per-connection',
  'per-channel',
  'unknown',
]);
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const keys = (value: Record<string, unknown>, allowed: readonly string[]) =>
  Object.keys(value).every((key) => allowed.includes(key));
function fail(message: string): never {
  throw new Error(`Invalid queue in-flight budget input: ${message}`);
}
function str(value: unknown, label: string, max = 512): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max)
    fail(`${label} must be a non-empty string up to ${max} characters`);
  return value.trim();
}
function count(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    fail(`${label} must be a non-negative safe integer`);
  return value;
}
function parseAllocation(raw: unknown): QueueInflightAllocation {
  const fields = [
    'queue',
    'consumer',
    'replica',
    'revision',
    'location',
    'connectionId',
    'channelId',
    'prefetch',
    'concurrency',
    'replicas',
  ];
  if (!record(raw) || !keys(raw, fields)) fail('allocation contains unexpected fields');
  const identity = (value: unknown, names: readonly string[], label: string) => {
    if (!record(value) || !keys(value, names)) fail(`${label} is malformed`);
    return Object.fromEntries(names.map((name) => [name, str(value[name], `${label}.${name}`)]));
  };
  if (!record(raw.location) || !keys(raw.location, ['file', 'line'])) fail('location is malformed');
  const location = {
    file: str(raw.location.file, 'location.file', 1024),
    ...(raw.location.line === undefined ? {} : { line: count(raw.location.line, 'location.line') }),
  };
  if (location.line !== undefined && location.line < 1) fail('location.line must be positive');
  if (!record(raw.prefetch)) fail('prefetch must be an object');
  let prefetch: QueueInflightAllocation['prefetch'];
  if (raw.prefetch.kind === 'unknown' && keys(raw.prefetch, ['kind']))
    prefetch = { kind: 'unknown' };
  else if (
    (raw.prefetch.kind === 'finite' || raw.prefetch.kind === 'unlimited') &&
    typeof raw.prefetch.semantics === 'string' &&
    semantics.has(raw.prefetch.semantics as QueueInflightPrefetchSemantics)
  ) {
    const common = { semantics: raw.prefetch.semantics as QueueInflightPrefetchSemantics };
    if (
      raw.prefetch.kind === 'finite' &&
      keys(raw.prefetch, ['kind', 'value', 'unit', 'semantics'])
    )
      prefetch = {
        kind: 'finite',
        value: count(raw.prefetch.value, 'prefetch.value'),
        unit: str(raw.prefetch.unit, 'prefetch.unit', 64),
        ...common,
      };
    else if (raw.prefetch.kind === 'unlimited' && keys(raw.prefetch, ['kind', 'semantics']))
      prefetch = { kind: 'unlimited', ...common };
    else return fail('prefetch is malformed');
  } else return fail('prefetch is malformed');
  const topology = (value: unknown, label: string) => {
    if (!record(value) || !keys(value, ['kind', 'value'])) fail(`${label} is malformed`);
    if (value.kind === 'unknown' && value.value === undefined) return { kind: 'unknown' as const };
    if (value.kind === 'finite')
      return { kind: 'finite' as const, value: count(value.value, `${label}.value`) };
    return fail(`${label} is malformed`);
  };
  return {
    queue: identity(raw.queue, ['scope', 'name'], 'queue') as QueueInflightAllocation['queue'],
    consumer: identity(
      raw.consumer,
      ['group', 'name'],
      'consumer',
    ) as QueueInflightAllocation['consumer'],
    replica: str(raw.replica, 'replica'),
    revision: str(raw.revision, 'revision', 256),
    location,
    ...(raw.connectionId === undefined
      ? {}
      : { connectionId: str(raw.connectionId, 'connectionId') }),
    ...(raw.channelId === undefined ? {} : { channelId: str(raw.channelId, 'channelId') }),
    prefetch,
    concurrency: topology(raw.concurrency, 'concurrency'),
    replicas: topology(raw.replicas, 'replicas'),
  };
}
function allocationKey(a: QueueInflightAllocation): string {
  return JSON.stringify([
    a.queue.scope,
    a.queue.name,
    a.consumer.group,
    a.consumer.name,
    a.replica,
  ]);
}
function scopeKey(a: { queue: { scope: string; name: string }; revision: string }): string {
  return JSON.stringify([a.queue.scope, a.queue.name, a.revision]);
}
function maximum(a: QueueInflightAllocation, unit: string): bigint | QueueInflightTotal {
  if (a.prefetch.kind === 'unlimited') return { kind: 'unlimited' };
  if (
    a.prefetch.kind !== 'finite' ||
    a.prefetch.semantics !== 'per-consumer' ||
    a.prefetch.unit !== unit ||
    a.concurrency.kind !== 'finite' ||
    a.replicas.kind !== 'finite'
  )
    return { kind: 'unknown' };
  return BigInt(a.prefetch.value) * BigInt(a.concurrency.value) * BigInt(a.replicas.value);
}

/** Compare normalized consumer allocations with explicit queue-wide limits without broker access. */
export function reviewQueueInflightBudget(input: unknown): {
  readonly observations: readonly QueueInflightObservation[];
} {
  if (
    !record(input) ||
    !keys(input, ['headSha', 'allocations', 'limits']) ||
    typeof input.headSha !== 'string' ||
    !/^[a-f0-9]{40}$/.test(input.headSha)
  )
    fail('input must contain a lowercase 40-character headSha, allocations, and limits');
  if (
    !Array.isArray(input.allocations) ||
    input.allocations.length > MAX_ENTRIES ||
    !Array.isArray(input.limits) ||
    input.limits.length > MAX_ENTRIES
  )
    fail(`allocations and limits must contain at most ${MAX_ENTRIES} entries`);
  const allocations = input.allocations.map(parseAllocation);
  const limits = input.limits.map((raw): QueueInflightLimit => {
    if (
      !record(raw) ||
      !keys(raw, ['queue', 'revision', 'location', 'maximum']) ||
      !record(raw.queue) ||
      !keys(raw.queue, ['scope', 'name']) ||
      !record(raw.location) ||
      !keys(raw.location, ['file', 'line']) ||
      !record(raw.maximum) ||
      !keys(raw.maximum, ['value', 'unit'])
    )
      fail('limit is malformed');
    const line =
      raw.location.line === undefined ? undefined : count(raw.location.line, 'limit.location.line');
    if (line !== undefined && line < 1) fail('limit.location.line must be positive');
    return {
      queue: {
        scope: str(raw.queue.scope, 'queue.scope'),
        name: str(raw.queue.name, 'queue.name'),
      },
      revision: str(raw.revision, 'revision', 256),
      location: {
        file: str(raw.location.file, 'location.file', 1024),
        ...(line === undefined ? {} : { line }),
      },
      maximum: {
        value: count(raw.maximum.value, 'limit.maximum.value'),
        unit: str(raw.maximum.unit, 'limit.maximum.unit', 64),
      },
    };
  });
  const uniqueLimits = new Set<string>();
  for (const limit of limits) {
    const key = scopeKey(limit);
    if (uniqueLimits.has(key)) fail('duplicate queue-wide limit');
    uniqueLimits.add(key);
  }
  const unique = new Map<string, QueueInflightAllocation>();
  const conflicts = new Set<string>();
  for (const allocation of allocations) {
    const key = allocationKey(allocation);
    const previous = unique.get(key);
    if (previous && JSON.stringify(previous) !== JSON.stringify(allocation)) conflicts.add(key);
    else unique.set(key, allocation);
  }
  const deduped = [...unique.values()];
  const observations: QueueInflightObservation[] = [];
  for (const limit of limits) {
    const members = deduped.filter((a) => scopeKey(a) === scopeKey(limit));
    const grouped = members.map((a) => ({ allocation: a, raw: maximum(a, limit.maximum.unit) }));
    let uncertain = false;
    let exact = 0n;
    const connections = new Set<string>();
    const channels = new Set<string>();
    for (const { allocation, raw } of grouped) {
      if (conflicts.has(allocationKey(allocation))) uncertain = true;
      if (typeof raw === 'bigint') exact += raw;
      else if (raw.kind !== 'unlimited') uncertain = true;
      if (allocation.connectionId) {
        if (connections.has(allocation.connectionId)) uncertain = true;
        connections.add(allocation.connectionId);
      }
      if (allocation.channelId) {
        if (channels.has(allocation.channelId)) uncertain = true;
        channels.add(allocation.channelId);
      }
    }
    const total: QueueInflightTotal = grouped.some(
      ({ raw }) => typeof raw === 'object' && raw.kind === 'unlimited',
    )
      ? { kind: 'unlimited' }
      : uncertain
        ? { kind: 'unknown' }
        : exact > MAX_SAFE
          ? { kind: 'overflow', exact: exact.toString() }
          : { kind: 'finite', value: Number(exact) };
    const over =
      (typeof total === 'object' &&
        (total.kind === 'unlimited' ||
          (total.kind === 'overflow' && BigInt(total.exact) > BigInt(limit.maximum.value)))) ||
      (total.kind === 'finite' && total.value > limit.maximum.value);
    const code =
      members.length === 0
        ? 'observation-missing'
        : over
          ? uncertain
            ? 'capacity-exceeded-unverified'
            : 'capacity-exceeded'
          : total.kind === 'unknown'
            ? 'capacity-exceeded-unverified'
            : 'within-limit';
    observations.push({
      code,
      queue: limit.queue,
      revision: limit.revision,
      headSha: input.headSha,
      groups: grouped.map(({ allocation, raw }) => ({
        group: allocation.consumer.group,
        consumer: allocation.consumer.name,
        replica: allocation.replica,
        maximum:
          typeof raw === 'bigint'
            ? raw > MAX_SAFE
              ? { kind: 'overflow', exact: raw.toString() }
              : { kind: 'finite', value: Number(raw) }
            : raw,
      })),
      total,
      limit: {
        maximum: limit.maximum,
        file: limit.location.file,
        ...(limit.location.line === undefined ? {} : { line: limit.location.line }),
      },
      explanation: `Combined normalized consumer allocations are ${total.kind}; queue-wide limit comes from ${limit.location.file}${limit.location.line === undefined ? '' : `:${limit.location.line}`}.`,
    });
  }
  observations.sort(
    (a, b) =>
      a.queue.scope.localeCompare(b.queue.scope) ||
      a.queue.name.localeCompare(b.queue.name) ||
      a.revision.localeCompare(b.revision),
  );
  return { observations };
}
