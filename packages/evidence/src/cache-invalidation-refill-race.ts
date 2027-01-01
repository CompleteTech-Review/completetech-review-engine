export const CACHE_INVALIDATION_REFILL_RACE_VERSION = '1.0.0';

export type CacheFillPolicyMode = 'allow-stale' | 'version-guarded' | 'unknown';

export type CacheTimelineEventKind =
  'read-miss' | 'origin-read' | 'write-commit' | 'invalidation' | 'fill';

export type CacheInvalidationRefillRaceCode =
  | 'potential-stale-refill'
  | 'guarded-rejection'
  | 'different-partitions'
  | 'missing-policy'
  | 'policy-unknown'
  | 'tied-events'
  | 'version-equal'
  | 'no-newer-write'
  | 'ordered-safe'
  | 'incomplete-trace';

interface Source {
  readonly file: string;
  readonly line?: number;
}

interface PolicyEntry {
  readonly cache: string;
  readonly partition: string;
  readonly mode: CacheFillPolicyMode;
  readonly source: Source;
}

interface TimelineEvent {
  readonly kind: CacheTimelineEventKind;
  readonly cache: string;
  readonly partition: string;
  readonly key: string;
  readonly fillId?: string;
  readonly version?: number;
  readonly sequence?: number;
  readonly timestampMs?: number;
  readonly source: Source;
}

interface FillLifecycle {
  readonly cache: string;
  readonly partition: string;
  readonly key: string;
  readonly fillId: string;
  readMiss?: TimelineEvent;
  originRead?: TimelineEvent;
  fill?: TimelineEvent;
}

export interface CacheInvalidationRefillSource extends Source {
  readonly role: CacheTimelineEventKind | 'policy';
}

export interface CacheInvalidationRefillObservation {
  readonly code: CacheInvalidationRefillRaceCode;
  readonly cache: string;
  readonly partition: string;
  readonly key: string;
  readonly fillId: string;
  readonly fillVersion?: number;
  readonly newerWriteVersion?: number;
  readonly policyMode?: CacheFillPolicyMode;
  readonly evidenceGaps: readonly string[];
  readonly sources: readonly CacheInvalidationRefillSource[];
  readonly evidenceLevel: 'model_inferred';
}

export interface CacheInvalidationRefillRaceResult {
  readonly version: typeof CACHE_INVALIDATION_REFILL_RACE_VERSION;
  readonly observations: readonly CacheInvalidationRefillObservation[];
}

type OrderResult = 'before' | 'after' | 'tied';

const MAX_ENTRIES = 1000;
const MAX_IDENTITY_LENGTH = 128;
const MAX_FILE_LENGTH = 1024;
const IDENTITY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;
const POLICY_MODES = new Set<CacheFillPolicyMode>(['allow-stale', 'version-guarded', 'unknown']);
const EVENT_KINDS = new Set<CacheTimelineEventKind>([
  'read-miss',
  'origin-read',
  'write-commit',
  'invalidation',
  'fill',
]);
const FILL_KINDS = new Set<CacheTimelineEventKind>(['read-miss', 'origin-read', 'fill']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(): never {
  throw new Error('invalid normalized cache invalidation refill race input');
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validIdentity(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= MAX_IDENTITY_LENGTH && IDENTITY_PATTERN.test(value)
  );
}

function validNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function parseSource(value: unknown): Source {
  if (!isRecord(value) || Object.keys(value).some((key) => key !== 'file' && key !== 'line')) {
    fail();
  }
  if (typeof value.file !== 'string' || !value.file.trim() || value.file.length > MAX_FILE_LENGTH) {
    fail();
  }
  if (
    value.line !== undefined &&
    (!Number.isSafeInteger(value.line) || (value.line as number) < 1)
  ) {
    fail();
  }
  return {
    file: value.file,
    ...(value.line === undefined ? {} : { line: value.line as number }),
  };
}

function parsePolicies(value: unknown): PolicyEntry[] {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) fail();
  return value.map((item) => {
    if (
      !isRecord(item) ||
      Object.keys(item).some(
        (key) => key !== 'cache' && key !== 'partition' && key !== 'mode' && key !== 'source',
      )
    ) {
      fail();
    }
    if (!validIdentity(item.cache) || !validIdentity(item.partition)) fail();
    if (!POLICY_MODES.has(item.mode as CacheFillPolicyMode)) fail();
    return {
      cache: item.cache,
      partition: item.partition,
      mode: item.mode as CacheFillPolicyMode,
      source: parseSource(item.source),
    };
  });
}

function parseEvents(value: unknown): TimelineEvent[] {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) fail();
  const allowed = new Set([
    'kind',
    'cache',
    'partition',
    'key',
    'fillId',
    'version',
    'sequence',
    'timestampMs',
    'source',
  ]);
  return value.map((item) => {
    if (!isRecord(item) || Object.keys(item).some((key) => !allowed.has(key))) fail();
    if (!EVENT_KINDS.has(item.kind as CacheTimelineEventKind)) fail();
    if (!validIdentity(item.cache) || !validIdentity(item.partition) || !validIdentity(item.key)) {
      fail();
    }

    const kind = item.kind as CacheTimelineEventKind;
    if (FILL_KINDS.has(kind)) {
      if (!validIdentity(item.fillId)) fail();
    } else if (item.fillId !== undefined) {
      fail();
    }

    if (kind === 'origin-read' || kind === 'write-commit' || kind === 'fill') {
      if (!validNonNegativeInt(item.version)) fail();
    } else if (kind === 'invalidation') {
      if (item.version !== undefined && !validNonNegativeInt(item.version)) fail();
    } else if (item.version !== undefined) {
      fail();
    }

    if (item.sequence !== undefined && !validNonNegativeInt(item.sequence)) fail();
    if (item.timestampMs !== undefined && !validNonNegativeInt(item.timestampMs)) fail();

    return {
      kind,
      cache: item.cache,
      partition: item.partition,
      key: item.key,
      ...(item.fillId === undefined ? {} : { fillId: item.fillId as string }),
      ...(item.version === undefined ? {} : { version: item.version as number }),
      ...(item.sequence === undefined ? {} : { sequence: item.sequence as number }),
      ...(item.timestampMs === undefined ? {} : { timestampMs: item.timestampMs as number }),
      source: parseSource(item.source),
    };
  });
}

function partitionKey(cache: string, partition: string): string {
  return JSON.stringify([cache, partition]);
}

function scopedKey(cache: string, partition: string, key: string): string {
  return JSON.stringify([cache, partition, key]);
}

function cacheKeyPair(cache: string, key: string): string {
  return JSON.stringify([cache, key]);
}

function fillGroupKey(cache: string, partition: string, key: string, fillId: string): string {
  return JSON.stringify([cache, partition, key, fillId]);
}

function compareEvents(a: TimelineEvent, b: TimelineEvent): OrderResult {
  if (a.sequence !== undefined && b.sequence !== undefined) {
    if (a.sequence < b.sequence) return 'before';
    if (a.sequence > b.sequence) return 'after';
    return 'tied';
  }
  if (a.timestampMs !== undefined && b.timestampMs !== undefined) {
    if (a.timestampMs < b.timestampMs) return 'before';
    if (a.timestampMs > b.timestampMs) return 'after';
    return 'tied';
  }
  return 'tied';
}

function collectSources(
  events: readonly TimelineEvent[],
  policy?: PolicyEntry,
): CacheInvalidationRefillSource[] {
  const seen = new Set<string>();
  const out: CacheInvalidationRefillSource[] = [];
  const push = (entry: CacheInvalidationRefillSource) => {
    const id = JSON.stringify([entry.role, entry.file, entry.line ?? null]);
    if (seen.has(id)) return;
    seen.add(id);
    out.push(entry);
  };
  for (const event of events) {
    push({ role: event.kind, ...event.source });
  }
  if (policy) {
    push({ role: 'policy', ...policy.source });
  }
  return out.sort(
    (a, b) => compare(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0) || compare(a.role, b.role),
  );
}

function appendToMap<T>(map: Map<string, T[]>, id: string, item: T): void {
  const existing = map.get(id);
  if (existing) {
    existing.push(item);
  } else {
    map.set(id, [item]);
  }
}

/**
 * Reviews normalized cache event timelines for potential stale refills that complete after an
 * invalidation of a newer committed write on the same cache, partition, and key.
 *
 * Ordering is established solely from explicit `sequence` numbers (or `timestampMs` when both
 * events omit `sequence` and timestamps differ). Array order is ignored.
 */
export function reviewCacheInvalidationRefillRace(
  input: unknown,
): CacheInvalidationRefillRaceResult {
  if (
    !isRecord(input) ||
    Object.keys(input).some((key) => key !== 'policies' && key !== 'events')
  ) {
    fail();
  }

  const policiesByPartition = new Map<string, PolicyEntry>();
  for (const policy of parsePolicies(input.policies)) {
    const id = partitionKey(policy.cache, policy.partition);
    if (policiesByPartition.has(id)) fail();
    policiesByPartition.set(id, policy);
  }

  const fills = new Map<string, FillLifecycle>();
  const writesByScope = new Map<string, TimelineEvent[]>();
  const invalidationsByScope = new Map<string, TimelineEvent[]>();
  const writesByCacheKey = new Map<string, TimelineEvent[]>();
  const invalidationsByCacheKey = new Map<string, TimelineEvent[]>();

  for (const event of parseEvents(input.events)) {
    if (FILL_KINDS.has(event.kind)) {
      const id = fillGroupKey(event.cache, event.partition, event.key, event.fillId!);
      let lifecycle = fills.get(id);
      if (!lifecycle) {
        lifecycle = {
          cache: event.cache,
          partition: event.partition,
          key: event.key,
          fillId: event.fillId!,
        };
        fills.set(id, lifecycle);
      }
      if (event.kind === 'read-miss') {
        if (lifecycle.readMiss) fail();
        lifecycle.readMiss = event;
      } else if (event.kind === 'origin-read') {
        if (lifecycle.originRead) fail();
        lifecycle.originRead = event;
      } else {
        if (lifecycle.fill) fail();
        lifecycle.fill = event;
      }
      if (
        lifecycle.originRead &&
        lifecycle.fill &&
        lifecycle.originRead.version !== lifecycle.fill.version
      ) {
        fail();
      }
    } else if (event.kind === 'write-commit') {
      appendToMap(writesByScope, scopedKey(event.cache, event.partition, event.key), event);
      appendToMap(writesByCacheKey, cacheKeyPair(event.cache, event.key), event);
    } else {
      appendToMap(invalidationsByScope, scopedKey(event.cache, event.partition, event.key), event);
      appendToMap(invalidationsByCacheKey, cacheKeyPair(event.cache, event.key), event);
    }
  }

  const orderedFills = [...fills.values()].sort(
    (a, b) =>
      compare(a.cache, b.cache) ||
      compare(a.partition, b.partition) ||
      compare(a.key, b.key) ||
      compare(a.fillId, b.fillId),
  );

  const observations: CacheInvalidationRefillObservation[] = [];

  for (const lifecycle of orderedFills) {
    const { cache, partition, key, fillId, readMiss, originRead, fill } = lifecycle;
    const policy = policiesByPartition.get(partitionKey(cache, partition));
    const fillEvents = [readMiss, originRead, fill].filter((e): e is TimelineEvent => !!e);
    const fillVersion = originRead?.version ?? fill?.version;

    const add = (
      code: CacheInvalidationRefillRaceCode,
      extraEvents: readonly TimelineEvent[],
      options: {
        newerWriteVersion?: number;
        evidenceGaps?: readonly string[];
      } = {},
    ) => {
      const gaps = [...new Set(options.evidenceGaps ?? [])].sort(compare);
      observations.push({
        code,
        cache,
        partition,
        key,
        fillId,
        ...(fillVersion === undefined ? {} : { fillVersion }),
        ...(options.newerWriteVersion === undefined
          ? {}
          : { newerWriteVersion: options.newerWriteVersion }),
        ...(policy === undefined ? {} : { policyMode: policy.mode }),
        evidenceGaps: gaps,
        sources: collectSources([...fillEvents, ...extraEvents], policy),
        evidenceLevel: 'model_inferred',
      });
    };

    const missingLifecycle: string[] = [];
    if (!readMiss) missingLifecycle.push('missing-read-miss');
    if (!originRead) missingLifecycle.push('missing-origin-read');
    if (!fill) missingLifecycle.push('missing-fill');
    if (missingLifecycle.length > 0) {
      add('incomplete-trace', [], { evidenceGaps: missingLifecycle });
      continue;
    }

    const missToRead = compareEvents(readMiss!, originRead!);
    const readToFill = compareEvents(originRead!, fill!);
    if (missToRead === 'tied' || readToFill === 'tied') {
      add('tied-events', [], { evidenceGaps: ['fill-lifecycle-order-indeterminate'] });
      continue;
    }
    if (missToRead !== 'before' || readToFill !== 'before') {
      add('incomplete-trace', [], { evidenceGaps: ['fill-lifecycle-out-of-order'] });
      continue;
    }

    const scopeId = scopedKey(cache, partition, key);
    const pairId = cacheKeyPair(cache, key);
    const sameWrites = writesByScope.get(scopeId) ?? [];
    const sameInvalidations = invalidationsByScope.get(scopeId) ?? [];
    const otherWrites = (writesByCacheKey.get(pairId) ?? []).filter(
      (event) => event.partition !== partition,
    );
    const otherInvalidations = (invalidationsByCacheKey.get(pairId) ?? []).filter(
      (event) => event.partition !== partition,
    );

    if (
      (sameWrites.length === 0 && sameInvalidations.length === 0) ||
      (sameWrites.length > 0 && sameInvalidations.length === 0) ||
      (sameWrites.length === 0 && sameInvalidations.length > 0)
    ) {
      const relevantOther: TimelineEvent[] = [];
      if (sameWrites.length === 0) relevantOther.push(...otherWrites);
      if (sameInvalidations.length === 0) relevantOther.push(...otherInvalidations);

      if (relevantOther.length > 0) {
        add('different-partitions', [...sameWrites, ...sameInvalidations, ...relevantOther], {
          evidenceGaps: ['cross-partition-write-or-invalidation'],
        });
        continue;
      }

      const gaps: string[] = [];
      if (sameWrites.length === 0) gaps.push('missing-write-commit');
      if (sameInvalidations.length === 0) gaps.push('missing-invalidation');
      add('incomplete-trace', [...sameWrites, ...sameInvalidations], { evidenceGaps: gaps });
      continue;
    }

    const newerWrites = sameWrites.filter((write) => write.version! > fillVersion!);
    if (newerWrites.length === 0) {
      const hasEqual = sameWrites.some((write) => write.version! === fillVersion!);
      add(hasEqual ? 'version-equal' : 'no-newer-write', [...sameWrites, ...sameInvalidations]);
      continue;
    }

    let highestRaceWrite: TimelineEvent | undefined;
    let sawTied = false;
    const matchedEvents: TimelineEvent[] = [];

    for (const write of newerWrites) {
      const matchingInvalidations = sameInvalidations.filter(
        (inv) => inv.version === undefined || inv.version === write.version,
      );
      if (matchingInvalidations.length === 0) continue;

      for (const inv of matchingInvalidations) {
        const readToInv = compareEvents(originRead!, inv);
        const writeToInv = compareEvents(write, inv);
        const invToFill = compareEvents(inv, fill!);

        if (readToInv === 'before' && writeToInv === 'before' && invToFill === 'before') {
          matchedEvents.push(write, inv);
          if (
            !highestRaceWrite ||
            write.version! > highestRaceWrite.version! ||
            (write.version! === highestRaceWrite.version! &&
              compareEvents(highestRaceWrite, write) === 'before')
          ) {
            highestRaceWrite = write;
          }
        } else if (readToInv === 'tied' || writeToInv === 'tied' || invToFill === 'tied') {
          sawTied = true;
          matchedEvents.push(write, inv);
        }
      }
    }

    if (highestRaceWrite) {
      if (!policy) {
        add('missing-policy', matchedEvents, {
          newerWriteVersion: highestRaceWrite.version!,
          evidenceGaps: ['fill-policy-missing'],
        });
      } else if (policy.mode === 'unknown') {
        add('policy-unknown', matchedEvents, {
          newerWriteVersion: highestRaceWrite.version!,
          evidenceGaps: ['fill-policy-unknown'],
        });
      } else if (policy.mode === 'version-guarded') {
        add('guarded-rejection', matchedEvents, {
          newerWriteVersion: highestRaceWrite.version!,
        });
      } else {
        add('potential-stale-refill', matchedEvents, {
          newerWriteVersion: highestRaceWrite.version!,
        });
      }
      continue;
    }

    if (sawTied) {
      add('tied-events', matchedEvents, {
        evidenceGaps: ['event-order-indeterminate'],
      });
      continue;
    }

    add('ordered-safe', [...newerWrites, ...sameInvalidations]);
  }

  return {
    version: CACHE_INVALIDATION_REFILL_RACE_VERSION,
    observations,
  };
}
