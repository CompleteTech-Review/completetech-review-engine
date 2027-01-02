const MAX_ENTRIES = 1000;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

interface Counts {
  readonly tagMatches: number;
  readonly distinctEvictions: number;
  readonly unknownTagCount: number;
}

interface OperationCounts {
  readonly namespace: string;
  readonly operationId: string;
  readonly counts: Counts;
}

export interface CacheInvalidationComparison {
  readonly namespace: string;
  readonly operationId: string;
  readonly maxEvictions: number;
  readonly base: Counts;
  readonly head: Counts;
  /** Null when either side contains unresolved tags. */
  readonly newlyExceeded: boolean | null;
}

function invalid(): never {
  throw new Error('invalid normalized cache key invalidation fanout input');
}

function field(value: object, key: string | number): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) invalid();
  return descriptor.value;
}

function record(value: unknown, fields: readonly string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Reflect.ownKeys(value).length !== fields.length
  )
    invalid();
  return Object.fromEntries(fields.map((name) => [name, field(value, name)]));
}

function entries(value: unknown): readonly unknown[] {
  if (
    !Array.isArray(value) ||
    value.length > MAX_ENTRIES ||
    Reflect.ownKeys(value).length !== value.length + 1
  )
    invalid();
  return Array.from({ length: value.length }, (_, index) => field(value, index));
}

function identifier(value: unknown): string {
  if (typeof value !== 'string' || !IDENTIFIER.test(value)) invalid();
  return value;
}

function scopedId(namespace: string, id: string): string {
  return JSON.stringify([namespace, id]);
}

function indexLimits(value: unknown): Map<string, number> {
  const limits = new Map<string, number>();
  for (const item of entries(value)) {
    const row = record(item, ['namespace', 'operationId', 'maxEvictions']);
    const id = scopedId(identifier(row.namespace), identifier(row.operationId));
    const max = row.maxEvictions;
    if (limits.has(id) || typeof max !== 'number' || !Number.isSafeInteger(max) || max < 0)
      invalid();
    limits.set(id, max);
  }
  return limits;
}

function indexMemberships(value: unknown): Map<string, Set<string>> {
  const memberships = new Map<string, Set<string>>();
  let keyCount = 0;
  for (const item of entries(value)) {
    const row = record(item, ['namespace', 'tag', 'logicalKeys']);
    const id = scopedId(identifier(row.namespace), identifier(row.tag));
    const keys = entries(row.logicalKeys);
    keyCount += keys.length;
    if (keyCount > MAX_ENTRIES) invalid();

    // An explicitly empty tag must remain distinguishable from a missing declaration.
    const members = memberships.get(id) ?? new Set<string>();
    for (const key of keys) members.add(identifier(key));
    memberships.set(id, members);
  }
  return memberships;
}

function evaluate(value: unknown): Map<string, OperationCounts> {
  const snapshot = record(value, ['complete', 'memberships', 'operations']);
  if (snapshot.complete !== true) invalid();
  const memberships = indexMemberships(snapshot.memberships);
  const operations = new Map<string, OperationCounts>();
  let tagCount = 0;
  for (const item of entries(snapshot.operations)) {
    const row = record(item, ['namespace', 'operationId', 'tags']);
    const namespace = identifier(row.namespace);
    const operationId = identifier(row.operationId);
    const id = scopedId(namespace, operationId);
    const tags = entries(row.tags);
    tagCount += tags.length;
    if (operations.has(id) || tagCount > MAX_ENTRIES) invalid();

    const affected = new Set<string>();
    let tagMatches = 0;
    let unknownTagCount = 0;
    for (const tag of new Set(tags.map(identifier))) {
      const members = memberships.get(scopedId(namespace, tag));
      if (!members) {
        unknownTagCount++;
        continue;
      }
      tagMatches += members.size;
      for (const key of members) affected.add(key);
    }
    operations.set(id, {
      namespace,
      operationId,
      counts: { tagMatches, distinctEvictions: affected.size, unknownTagCount },
    });
  }
  return operations;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Compare one modeled invalidation per retained operation, without reading the cache. */
export function compareCacheKeyInvalidationFanout(input: unknown): {
  readonly evidenceLevel: 'model_inferred';
  readonly operations: readonly CacheInvalidationComparison[];
} {
  const root = record(input, ['base', 'head', 'limits']);
  const limits = indexLimits(root.limits);
  const base = evaluate(root.base);
  const head = evaluate(root.head);
  const operations: CacheInvalidationComparison[] = [];
  for (const [id, { namespace, operationId, counts: after }] of head) {
    const before = base.get(id)?.counts;
    if (!before) continue;
    const maxEvictions = limits.get(id);
    if (maxEvictions === undefined) invalid();
    operations.push({
      namespace,
      operationId,
      maxEvictions,
      base: before,
      head: after,
      newlyExceeded:
        before.unknownTagCount || after.unknownTagCount
          ? null
          : before.distinctEvictions <= maxEvictions && after.distinctEvictions > maxEvictions,
    });
  }
  operations.sort(
    (a, b) => compare(a.namespace, b.namespace) || compare(a.operationId, b.operationId),
  );
  return { evidenceLevel: 'model_inferred', operations };
}
