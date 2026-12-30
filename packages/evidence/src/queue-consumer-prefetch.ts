export type PrefetchSemantics = 'per-consumer' | 'per-connection' | 'per-channel' | 'unknown';

export interface QueueIdentity {
  readonly scope: string;
  readonly name: string;
}

export interface ConsumerIdentity {
  readonly group: string;
  readonly name: string;
}

export interface SourceLocation {
  readonly file: string;
  readonly line?: number;
}

export type PrefetchSetting =
  | {
      readonly kind: 'finite';
      readonly value: number;
      readonly unit: string;
      readonly semantics: PrefetchSemantics;
    }
  | {
      readonly kind: 'unlimited';
      readonly semantics: PrefetchSemantics;
    }
  | { readonly kind: 'unknown' };

export type CountSetting =
  { readonly kind: 'finite'; readonly value: number } | { readonly kind: 'unknown' };

export interface QueueConsumerPrefetchEntry {
  readonly queue: QueueIdentity;
  readonly consumer: ConsumerIdentity;
  readonly replica: string;
  readonly revision: string;
  readonly location: SourceLocation;
  readonly prefetch: PrefetchSetting;
  readonly concurrency: CountSetting;
  readonly replicas: CountSetting;
}

export interface QueueConsumerPrefetchLimit {
  readonly queue: QueueIdentity;
  readonly consumer: ConsumerIdentity;
  readonly replica: string;
  readonly revision: string;
  readonly location: SourceLocation;
  readonly maximum: {
    readonly value: number;
    readonly unit: string;
  };
}

export type DerivedMaximum =
  | { readonly kind: 'finite'; readonly value: number }
  | { readonly kind: 'overflow'; readonly exact: string }
  | { readonly kind: 'unlimited' }
  | { readonly kind: 'unknown' };

export type QueueConsumerPrefetchCode =
  | 'capacity-newly-exceeded'
  | 'capacity-already-exceeded'
  | 'capacity-exceeded-unverified'
  | 'unlimited-prefetch'
  | 'non-comparable-semantics'
  | 'incomplete-topology'
  | 'observation-missing';

export interface QueueConsumerPrefetchObservation {
  readonly code: QueueConsumerPrefetchCode;
  readonly queue: QueueIdentity;
  readonly consumer: ConsumerIdentity;
  readonly replica: string;
  readonly revision: string;
  readonly file: string;
  readonly line?: number;
  readonly headSha: string;
  readonly evidenceLevel: 'model_inferred';
  readonly beforeDerivedMaximum?: DerivedMaximum;
  readonly derivedMaximum: DerivedMaximum;
  readonly inputs: {
    readonly before?: {
      readonly prefetch: PrefetchSetting;
      readonly concurrency: CountSetting;
      readonly replicas: CountSetting;
    };
    readonly after?: {
      readonly prefetch: PrefetchSetting;
      readonly concurrency: CountSetting;
      readonly replicas: CountSetting;
    };
    readonly limit?: {
      readonly maximum: { readonly value: number; readonly unit: string };
    };
  };
  readonly explanation: string;
  readonly recommendation: string;
}

const MAX_ENTRIES = 1000;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const SEMANTICS = new Set<PrefetchSemantics>([
  'per-consumer',
  'per-connection',
  'per-channel',
  'unknown',
]);

const advice: Record<
  QueueConsumerPrefetchCode,
  { readonly explanation: string; readonly recommendation: string }
> = {
  'capacity-newly-exceeded': {
    explanation:
      'The derived maximum in-flight count now exceeds the caller-supplied capacity limit where the comparable baseline was at or below that limit.',
    recommendation:
      'Reduce prefetch, concurrency, or replica count, or confirm an explicitly updated capacity limit.',
  },
  'capacity-already-exceeded': {
    explanation:
      'The derived maximum in-flight count exceeds the caller-supplied capacity limit in both the baseline and reviewed head.',
    recommendation:
      'Review whether the pre-existing excess is intentional against the declared capacity limit.',
  },
  'capacity-exceeded-unverified': {
    explanation:
      'The derived maximum in-flight count exceeds the caller-supplied capacity limit, but the baseline entry is missing or not comparable.',
    recommendation:
      'Supply a comparable baseline observation with explicit per-consumer semantics to verify whether the excess is new.',
  },
  'unlimited-prefetch': {
    explanation:
      'The consumer declares unlimited prefetch, which cannot be bounded against the caller-supplied finite capacity limit.',
    recommendation:
      'Set an explicit finite per-consumer prefetch value if a bounded in-flight limit is required.',
  },
  'non-comparable-semantics': {
    explanation:
      'The consumer declares prefetch semantics other than explicit per-consumer, so a total per-replica maximum is not inferred.',
    recommendation:
      'Supply explicit per-consumer semantics or normalize the prefetch count before comparing against this limit.',
  },
  'incomplete-topology': {
    explanation:
      'The consumer entry is missing a finite concurrency or replica count, so the derived maximum in-flight count cannot be computed.',
    recommendation:
      'Supply explicit finite concurrency and replica counts for this consumer identity.',
  },
  'observation-missing': {
    explanation:
      'A consumer entry, its prefetch value, or its declared capacity limit is missing, so it cannot be compared.',
    recommendation:
      'Supply normalized prefetch, topology, and declared capacity inputs for this identity and revision.',
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(message: string): never {
  throw new Error(`Invalid queue consumer prefetch input: ${message}`);
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: readonly string[]): boolean {
  const allowedSet = new Set(allowed);
  return Object.keys(record).every((key) => allowedSet.has(key));
}

function parseTrimmedString(value: unknown, maxLength: number, label: string): string {
  if (typeof value !== 'string') fail(`${label} must be a string`);
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) {
    fail(`${label} must be a non-empty string up to ${maxLength} characters`);
  }
  return trimmed;
}

function parseNonNegativeSafeInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    fail(`${label} must be a non-negative safe integer`);
  }
  return value;
}

function parseQueueIdentity(value: unknown): QueueIdentity {
  if (!isRecord(value) || !hasOnlyKeys(value, ['scope', 'name'])) {
    fail('queue identity must contain only scope and name');
  }
  return {
    scope: parseTrimmedString(value.scope, 512, 'queue.scope'),
    name: parseTrimmedString(value.name, 512, 'queue.name'),
  };
}

function parseConsumerIdentity(value: unknown): ConsumerIdentity {
  if (!isRecord(value) || !hasOnlyKeys(value, ['group', 'name'])) {
    fail('consumer identity must contain only group and name');
  }
  return {
    group: parseTrimmedString(value.group, 512, 'consumer.group'),
    name: parseTrimmedString(value.name, 512, 'consumer.name'),
  };
}

function parseLocation(value: unknown): SourceLocation {
  if (!isRecord(value) || !hasOnlyKeys(value, ['file', 'line'])) {
    fail('location must contain only file and optional line');
  }
  const file = parseTrimmedString(value.file, 1024, 'location.file');
  if (value.line === undefined) return { file };
  if (typeof value.line !== 'number' || !Number.isSafeInteger(value.line) || value.line < 1) {
    fail('location.line must be a positive safe integer');
  }
  return { file, line: value.line };
}

function parseSemantics(value: unknown): PrefetchSemantics {
  if (typeof value !== 'string' || !SEMANTICS.has(value as PrefetchSemantics)) {
    fail('prefetch.semantics must be an explicit supported value');
  }
  return value as PrefetchSemantics;
}

function parsePrefetch(value: unknown): PrefetchSetting {
  if (!isRecord(value)) fail('prefetch must be an object');
  if (value.kind === 'finite') {
    if (!hasOnlyKeys(value, ['kind', 'value', 'unit', 'semantics'])) {
      fail('finite prefetch contains unexpected fields');
    }
    return {
      kind: 'finite',
      value: parseNonNegativeSafeInt(value.value, 'prefetch.value'),
      unit: parseTrimmedString(value.unit, 64, 'prefetch.unit'),
      semantics: parseSemantics(value.semantics),
    };
  }
  if (value.kind === 'unlimited') {
    if (!hasOnlyKeys(value, ['kind', 'semantics'])) {
      fail('unlimited prefetch contains unexpected fields');
    }
    return {
      kind: 'unlimited',
      semantics: parseSemantics(value.semantics),
    };
  }
  if (value.kind === 'unknown') {
    if (!hasOnlyKeys(value, ['kind'])) {
      fail('unknown prefetch contains unexpected fields');
    }
    return { kind: 'unknown' };
  }
  return fail('prefetch.kind must be finite, unlimited, or unknown');
}

function parseCount(value: unknown, label: string): CountSetting {
  if (!isRecord(value)) fail(`${label} must be an object`);
  if (value.kind === 'finite') {
    if (!hasOnlyKeys(value, ['kind', 'value'])) {
      fail(`finite ${label} contains unexpected fields`);
    }
    return {
      kind: 'finite',
      value: parseNonNegativeSafeInt(value.value, `${label}.value`),
    };
  }
  if (value.kind === 'unknown') {
    if (!hasOnlyKeys(value, ['kind'])) {
      fail(`unknown ${label} contains unexpected fields`);
    }
    return { kind: 'unknown' };
  }
  return fail(`${label}.kind must be finite or unknown`);
}

function parseEntries(value: unknown, label: string): QueueConsumerPrefetchEntry[] {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) {
    fail(`${label} must be an array with at most ${MAX_ENTRIES} entries`);
  }
  return value.map((item) => {
    if (
      !isRecord(item) ||
      !hasOnlyKeys(item, [
        'queue',
        'consumer',
        'replica',
        'revision',
        'location',
        'prefetch',
        'concurrency',
        'replicas',
      ])
    ) {
      fail(`${label} entry contains unexpected fields`);
    }
    return {
      queue: parseQueueIdentity(item.queue),
      consumer: parseConsumerIdentity(item.consumer),
      replica: parseTrimmedString(item.replica, 512, 'replica'),
      revision: parseTrimmedString(item.revision, 256, 'revision'),
      location: parseLocation(item.location),
      prefetch: parsePrefetch(item.prefetch),
      concurrency: parseCount(item.concurrency, 'concurrency'),
      replicas: parseCount(item.replicas, 'replicas'),
    };
  });
}

function parseLimits(value: unknown): QueueConsumerPrefetchLimit[] {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) {
    fail(`limits must be an array with at most ${MAX_ENTRIES} entries`);
  }
  return value.map((item) => {
    if (
      !isRecord(item) ||
      !hasOnlyKeys(item, ['queue', 'consumer', 'replica', 'revision', 'location', 'maximum'])
    ) {
      fail('limits entry contains unexpected fields');
    }
    if (!isRecord(item.maximum) || !hasOnlyKeys(item.maximum, ['value', 'unit'])) {
      fail('limit.maximum must contain only value and unit');
    }
    return {
      queue: parseQueueIdentity(item.queue),
      consumer: parseConsumerIdentity(item.consumer),
      replica: parseTrimmedString(item.replica, 512, 'replica'),
      revision: parseTrimmedString(item.revision, 256, 'revision'),
      location: parseLocation(item.location),
      maximum: {
        value: parseNonNegativeSafeInt(item.maximum.value, 'limit.maximum.value'),
        unit: parseTrimmedString(item.maximum.unit, 64, 'limit.maximum.unit'),
      },
    };
  });
}

function identityKey(item: {
  readonly queue: QueueIdentity;
  readonly consumer: ConsumerIdentity;
  readonly replica: string;
}): string {
  return JSON.stringify([
    item.queue.scope,
    item.queue.name,
    item.consumer.group,
    item.consumer.name,
    item.replica,
  ]);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function assertUnique(
  items: ReadonlyArray<{
    readonly queue: QueueIdentity;
    readonly consumer: ConsumerIdentity;
    readonly replica: string;
  }>,
  label: string,
): void {
  const seen = new Set<string>();
  for (const item of items) {
    const key = identityKey(item);
    if (seen.has(key)) throw new Error(`Duplicate ${label} queue consumer identity`);
    seen.add(key);
  }
}

function deriveMaximum(entry: QueueConsumerPrefetchEntry): {
  readonly derived: DerivedMaximum;
  readonly exact?: bigint;
} {
  if (entry.prefetch.kind === 'unlimited') {
    return { derived: { kind: 'unlimited' } };
  }
  if (entry.prefetch.kind === 'unknown') {
    return { derived: { kind: 'unknown' } };
  }
  if (entry.prefetch.semantics !== 'per-consumer') {
    return { derived: { kind: 'unknown' } };
  }
  if (entry.concurrency.kind !== 'finite' || entry.replicas.kind !== 'finite') {
    return { derived: { kind: 'unknown' } };
  }
  const exact =
    BigInt(entry.prefetch.value) * BigInt(entry.concurrency.value) * BigInt(entry.replicas.value);
  if (exact > MAX_SAFE) {
    return { derived: { kind: 'overflow', exact: exact.toString() }, exact };
  }
  return { derived: { kind: 'finite', value: Number(exact) }, exact };
}

function pickInputs(
  beforeEntry: QueueConsumerPrefetchEntry | undefined,
  afterEntry: QueueConsumerPrefetchEntry | undefined,
  limitEntry: QueueConsumerPrefetchLimit | undefined,
): QueueConsumerPrefetchObservation['inputs'] {
  return {
    ...(beforeEntry === undefined
      ? {}
      : {
          before: {
            prefetch: beforeEntry.prefetch,
            concurrency: beforeEntry.concurrency,
            replicas: beforeEntry.replicas,
          },
        }),
    ...(afterEntry === undefined
      ? {}
      : {
          after: {
            prefetch: afterEntry.prefetch,
            concurrency: afterEntry.concurrency,
            replicas: afterEntry.replicas,
          },
        }),
    ...(limitEntry === undefined ? {} : { limit: { maximum: limitEntry.maximum } }),
  };
}

/**
 * Compare normalized queue consumer prefetch changes against explicitly supplied
 * in-flight capacity limits offline for one reviewed head.
 */
export function reviewQueueConsumerPrefetch(input: unknown): {
  readonly observations: readonly QueueConsumerPrefetchObservation[];
} {
  if (!isRecord(input) || !hasOnlyKeys(input, ['headSha', 'before', 'after', 'limits'])) {
    fail('input must contain only headSha, before, after, and limits');
  }
  if (typeof input.headSha !== 'string' || !/^[a-f0-9]{40}$/.test(input.headSha)) {
    fail('headSha must be a 40-character lowercase hexadecimal SHA');
  }
  const headSha = input.headSha;
  const before = parseEntries(input.before, 'before');
  const after = parseEntries(input.after, 'after');
  const limits = parseLimits(input.limits);

  const beforeRevisions = new Set(before.map((item) => item.revision));
  if (beforeRevisions.size > 1) {
    throw new Error('Queue consumer prefetch review contains mixed revisions in before');
  }
  const headRevisions = new Set([...after, ...limits].map((item) => item.revision));
  if (headRevisions.size > 1) {
    throw new Error('Queue consumer prefetch review contains mixed revisions in after and limits');
  }

  assertUnique(before, 'before');
  assertUnique(after, 'after');
  assertUnique(limits, 'limit');

  const beforeByKey = new Map(before.map((item) => [identityKey(item), item]));
  const afterByKey = new Map(after.map((item) => [identityKey(item), item]));
  const limitsByKey = new Map(limits.map((item) => [identityKey(item), item]));

  const observations: QueueConsumerPrefetchObservation[] = [];

  const push = (
    code: QueueConsumerPrefetchCode,
    target: QueueConsumerPrefetchEntry | QueueConsumerPrefetchLimit,
    derivedMaximum: DerivedMaximum,
    beforeEntry: QueueConsumerPrefetchEntry | undefined,
    afterEntry: QueueConsumerPrefetchEntry | undefined,
    limitEntry: QueueConsumerPrefetchLimit | undefined,
    beforeDerivedMaximum: DerivedMaximum | undefined,
  ) => {
    observations.push({
      code,
      queue: target.queue,
      consumer: target.consumer,
      replica: target.replica,
      revision: target.revision,
      file: target.location.file,
      ...(target.location.line === undefined ? {} : { line: target.location.line }),
      headSha,
      evidenceLevel: 'model_inferred',
      ...(beforeDerivedMaximum === undefined ? {} : { beforeDerivedMaximum }),
      derivedMaximum,
      inputs: pickInputs(beforeEntry, afterEntry, limitEntry),
      ...advice[code],
    });
  };

  for (const limit of limits) {
    const key = identityKey(limit);
    const afterEntry = afterByKey.get(key);
    const beforeEntry = beforeByKey.get(key);
    const beforeCalc = beforeEntry ? deriveMaximum(beforeEntry) : undefined;

    if (!afterEntry) {
      push(
        'observation-missing',
        limit,
        { kind: 'unknown' },
        beforeEntry,
        undefined,
        limit,
        beforeCalc?.derived,
      );
      continue;
    }

    if (afterEntry.prefetch.kind === 'finite' && afterEntry.prefetch.unit !== limit.maximum.unit) {
      throw new Error('Queue consumer prefetch and limit use inconsistent units');
    }
    if (
      beforeEntry?.prefetch.kind === 'finite' &&
      beforeEntry.prefetch.unit !== limit.maximum.unit
    ) {
      throw new Error('Queue consumer prefetch baseline and limit use inconsistent units');
    }

    const afterCalc = deriveMaximum(afterEntry);

    if (afterEntry.prefetch.kind === 'unlimited') {
      push(
        'unlimited-prefetch',
        afterEntry,
        afterCalc.derived,
        beforeEntry,
        afterEntry,
        limit,
        beforeCalc?.derived,
      );
      continue;
    }
    if (afterEntry.prefetch.kind === 'unknown') {
      push(
        'observation-missing',
        afterEntry,
        afterCalc.derived,
        beforeEntry,
        afterEntry,
        limit,
        beforeCalc?.derived,
      );
      continue;
    }
    if (afterEntry.prefetch.semantics !== 'per-consumer') {
      push(
        'non-comparable-semantics',
        afterEntry,
        afterCalc.derived,
        beforeEntry,
        afterEntry,
        limit,
        beforeCalc?.derived,
      );
      continue;
    }
    if (afterEntry.concurrency.kind !== 'finite' || afterEntry.replicas.kind !== 'finite') {
      push(
        'incomplete-topology',
        afterEntry,
        afterCalc.derived,
        beforeEntry,
        afterEntry,
        limit,
        beforeCalc?.derived,
      );
      continue;
    }

    const limitMax = BigInt(limit.maximum.value);
    if (afterCalc.exact! <= limitMax) {
      continue;
    }

    if (beforeCalc?.exact !== undefined) {
      const code =
        beforeCalc.exact <= limitMax ? 'capacity-newly-exceeded' : 'capacity-already-exceeded';
      push(code, afterEntry, afterCalc.derived, beforeEntry, afterEntry, limit, beforeCalc.derived);
    } else {
      push(
        'capacity-exceeded-unverified',
        afterEntry,
        afterCalc.derived,
        beforeEntry,
        afterEntry,
        limit,
        beforeCalc?.derived,
      );
    }
  }

  for (const afterEntry of after) {
    const key = identityKey(afterEntry);
    if (!limitsByKey.has(key)) {
      const beforeEntry = beforeByKey.get(key);
      const beforeCalc = beforeEntry ? deriveMaximum(beforeEntry) : undefined;
      const afterCalc = deriveMaximum(afterEntry);
      push(
        'observation-missing',
        afterEntry,
        afterCalc.derived,
        beforeEntry,
        afterEntry,
        undefined,
        beforeCalc?.derived,
      );
    }
  }

  observations.sort(
    (a, b) =>
      compareStrings(a.queue.scope, b.queue.scope) ||
      compareStrings(a.queue.name, b.queue.name) ||
      compareStrings(a.consumer.group, b.consumer.group) ||
      compareStrings(a.consumer.name, b.consumer.name) ||
      compareStrings(a.replica, b.replica) ||
      compareStrings(a.code, b.code),
  );

  return { observations };
}
