/** Offline comparison of two normalized queue snapshots against one explicit limit inventory. */
export const QUEUE_CAPACITY_REGRESSIONS_VERSION = '1.0.0';
const MAX_ITEMS = 1000;

type Queue = { readonly scope: string; readonly name: string };
type Location = { readonly file: string; readonly line?: number };
type Capacity =
  | { readonly kind: 'finite'; readonly value: number; readonly unit: string }
  | { readonly kind: 'unbounded' }
  | { readonly kind: 'unknown' };
type Setting = {
  readonly queue: Queue;
  readonly revision: string;
  readonly location: Location;
  readonly capacity: Capacity;
};
type Limit = {
  readonly queue: Queue;
  readonly location: Location;
  readonly maximum: { readonly value: number; readonly unit: string };
};
type Snapshot = { readonly revision: string; readonly settings: readonly Setting[] };
type Code =
  | 'newly-exceeded-limit'
  | 'newly-unbounded'
  | 'persistent-exceeded-limit'
  | 'persistent-unbounded'
  | 'prior-capacity-uncertain'
  | 'head-capacity-uncertain'
  | 'capacity-unavailable'
  | 'limit-missing';

export interface QueueCapacityRegression {
  readonly code: Code;
  readonly queue: Queue;
  readonly limit?: { readonly location: Location; readonly value: number; readonly unit: string };
  readonly base?: {
    readonly revision: string;
    readonly location: Location;
    readonly kind: Capacity['kind'];
    readonly value?: number;
    readonly unit?: string;
  };
  readonly head?: {
    readonly revision: string;
    readonly location: Location;
    readonly kind: Capacity['kind'];
    readonly value?: number;
    readonly unit?: string;
  };
  readonly evidenceLevel: 'model_inferred';
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function fail(message = 'invalid normalized queue capacity input'): never {
  throw new Error(message);
}
function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}
function boundedText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}
function parseQueue(value: unknown): Queue {
  if (!record(value) || !exactKeys(value, ['scope', 'name'])) fail();
  if (!boundedText(value.scope, 512) || !boundedText(value.name, 512)) fail();
  return { scope: value.scope, name: value.name };
}
function parseLocation(value: unknown): Location {
  if (!record(value) || !exactKeys(value, ['file', 'line'])) fail();
  if (!boundedText(value.file, 1024)) fail();
  if (value.line !== undefined && (!Number.isSafeInteger(value.line) || (value.line as number) < 1))
    fail();
  return { file: value.file, ...(value.line === undefined ? {} : { line: value.line as number }) };
}
function parseCapacity(value: unknown): Capacity {
  if (!record(value) || typeof value.kind !== 'string') fail();
  if (value.kind === 'unknown' && Object.keys(value).length === 1) return { kind: 'unknown' };
  if (value.kind === 'unbounded' && Object.keys(value).length === 1) return { kind: 'unbounded' };
  if (
    value.kind === 'finite' &&
    Object.keys(value).length === 3 &&
    typeof value.value === 'number' &&
    Number.isFinite(value.value) &&
    value.value >= 0 &&
    boundedText(value.unit, 64)
  )
    return { kind: 'finite', value: value.value, unit: value.unit };
  return fail();
}
function queueKey(queue: Queue): string {
  return JSON.stringify([queue.scope, queue.name]);
}
function parseSnapshot(value: unknown, label: string): Snapshot {
  if (!record(value) || !exactKeys(value, ['revision', 'settings'])) fail();
  if (
    !boundedText(value.revision, 256) ||
    !Array.isArray(value.settings) ||
    value.settings.length > MAX_ITEMS
  )
    fail();
  const revision = value.revision as string;
  const settings = value.settings.map((entry): Setting => {
    if (!record(entry) || !exactKeys(entry, ['queue', 'revision', 'location', 'capacity'])) fail();
    if (entry.revision !== revision) fail(`${label} snapshot contains mixed revisions`);
    return {
      queue: parseQueue(entry.queue),
      revision,
      location: parseLocation(entry.location),
      capacity: parseCapacity(entry.capacity),
    };
  });
  return { revision, settings };
}
function parseLimits(value: unknown): Limit[] {
  if (!Array.isArray(value) || value.length > MAX_ITEMS) fail();
  return value.map((entry): Limit => {
    if (!record(entry) || !exactKeys(entry, ['queue', 'location', 'maximum'])) fail();
    if (!record(entry.maximum) || !exactKeys(entry.maximum, ['value', 'unit'])) fail();
    if (
      typeof entry.maximum.value !== 'number' ||
      !Number.isFinite(entry.maximum.value) ||
      entry.maximum.value <= 0 ||
      !boundedText(entry.maximum.unit, 64)
    )
      fail();
    return {
      queue: parseQueue(entry.queue),
      location: parseLocation(entry.location),
      maximum: { value: entry.maximum.value, unit: entry.maximum.unit },
    };
  });
}
function unique<T extends { queue: Queue }>(items: readonly T[], label: string): Map<string, T> {
  const result = new Map<string, T>();
  for (const item of items) {
    const key = queueKey(item.queue);
    if (result.has(key)) fail(`duplicate ${label} queue identity`);
    result.set(key, item);
  }
  return result;
}
function side(
  setting: Setting | undefined,
  revision: string,
): NonNullable<QueueCapacityRegression['base']> | undefined {
  if (!setting) return undefined;
  return {
    revision,
    location: setting.location,
    kind: setting.capacity.kind,
    ...(setting.capacity.kind === 'finite'
      ? { value: setting.capacity.value, unit: setting.capacity.unit }
      : {}),
  };
}

/** Compare base and head queue declarations against an explicit, shared limit inventory. */
export function compareQueueCapacityRegressions(input: unknown): {
  readonly validatorVersion: typeof QUEUE_CAPACITY_REGRESSIONS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly QueueCapacityRegression[];
} {
  if (!record(input) || !exactKeys(input, ['base', 'head', 'limits'])) fail();
  const base = parseSnapshot(input.base, 'base');
  const head = parseSnapshot(input.head, 'head');
  const limits = parseLimits(input.limits);
  const baseByQueue = unique(base.settings, 'base setting');
  const headByQueue = unique(head.settings, 'head setting');
  const limitsByQueue = unique(limits, 'limit');
  const keys = [
    ...new Set([...baseByQueue.keys(), ...headByQueue.keys(), ...limitsByQueue.keys()]),
  ].sort();
  const diagnostics: QueueCapacityRegression[] = [];
  const add = (code: Code, key: string, limit?: Limit) => {
    const setting = headByQueue.get(key) ?? baseByQueue.get(key) ?? limitsByQueue.get(key)!;
    const before = baseByQueue.get(key);
    const after = headByQueue.get(key);
    const baseSide = side(before, base.revision);
    const headSide = side(after, head.revision);
    diagnostics.push({
      code,
      queue: setting.queue,
      ...(limit
        ? {
            limit: {
              location: limit.location,
              value: limit.maximum.value,
              unit: limit.maximum.unit,
            },
          }
        : {}),
      ...(baseSide ? { base: baseSide } : {}),
      ...(headSide ? { head: headSide } : {}),
      evidenceLevel: 'model_inferred',
    });
  };

  for (const key of keys) {
    const limit = limitsByQueue.get(key);
    const before = baseByQueue.get(key);
    const after = headByQueue.get(key);
    if (!limit) {
      add('limit-missing', key);
      continue;
    }
    for (const setting of [before, after]) {
      if (setting?.capacity.kind === 'finite' && setting.capacity.unit !== limit.maximum.unit)
        fail('queue capacity setting and limit use inconsistent units');
    }
    if (!after) {
      add(before ? 'head-capacity-uncertain' : 'capacity-unavailable', key, limit);
      continue;
    }
    if (after.capacity.kind === 'unknown') {
      add('head-capacity-uncertain', key, limit);
      continue;
    }
    if (after.capacity.kind === 'unbounded') {
      if (!before || before.capacity.kind === 'unknown')
        add('prior-capacity-uncertain', key, limit);
      else
        add(
          before.capacity.kind === 'unbounded' ? 'persistent-unbounded' : 'newly-unbounded',
          key,
          limit,
        );
      continue;
    }
    const headExceeded = after.capacity.value > limit.maximum.value;
    if (!headExceeded) continue;
    if (!before || before.capacity.kind === 'unknown') {
      add('prior-capacity-uncertain', key, limit);
      continue;
    }
    const baseExceeded =
      before.capacity.kind === 'unbounded' || before.capacity.value > limit.maximum.value;
    add(baseExceeded ? 'persistent-exceeded-limit' : 'newly-exceeded-limit', key, limit);
  }
  diagnostics.sort((a, b) =>
    a.queue.scope < b.queue.scope
      ? -1
      : a.queue.scope > b.queue.scope
        ? 1
        : a.queue.name < b.queue.name
          ? -1
          : a.queue.name > b.queue.name
            ? 1
            : a.code < b.code
              ? -1
              : a.code > b.code
                ? 1
                : 0,
  );
  return {
    validatorVersion: QUEUE_CAPACITY_REGRESSIONS_VERSION,
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
