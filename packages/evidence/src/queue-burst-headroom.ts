export interface QueueBurstIdentity {
  readonly scope: string;
  readonly name: string;
}

export interface QueueBurstCrossing {
  readonly interval: number;
  readonly phase: 'initial' | 'arrivals';
  readonly demand: number;
  readonly capacity: number;
}

export interface QueueBurstObservation {
  readonly code: 'capacity-safe' | 'capacity-exceeded' | 'limit-unknown';
  readonly queue: QueueBurstIdentity;
  readonly peakDemand: number;
  readonly finalBacklog: number;
  readonly firstCrossing?: QueueBurstCrossing;
  readonly evidenceLevel: 'model_inferred';
}

interface Interval {
  readonly start: number;
  readonly end: number;
  readonly arrivals: number;
  readonly completedRemovals: number;
}
interface QueueInput {
  readonly identity: QueueBurstIdentity;
  readonly capacity:
    | { readonly state: 'finite'; readonly value: number; readonly unit: string }
    | { readonly state: 'unknown' };
  readonly initialBacklog: { readonly value: number; readonly unit: string };
  readonly timeUnit: string;
  readonly intervals: readonly Interval[];
}

const MAX_QUEUES = 1000;
const MAX_INTERVALS = 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function fail(message: string): never {
  throw new Error(`Invalid queue burst headroom input: ${message}`);
}
function onlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}
function label(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 128) {
    fail(`${name} must be a non-empty string up to 128 characters`);
  }
  return value.trim();
}
function count(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    fail(`${name} must be a non-negative safe integer`);
  }
  return value;
}
function checkedAdd(left: number, right: number): number {
  const result = left + right;
  if (!Number.isSafeInteger(result)) fail('safe arithmetic overflow');
  return result;
}
function parseQueue(value: unknown): QueueInput {
  if (
    !isRecord(value) ||
    !onlyKeys(value, ['identity', 'capacity', 'initialBacklog', 'timeUnit', 'intervals'])
  )
    fail('queue must contain only supported fields');
  if (!isRecord(value.identity) || !onlyKeys(value.identity, ['scope', 'name'])) {
    fail('queue identity must contain only scope and name');
  }
  const identity = {
    scope: label(value.identity.scope, 'queue scope'),
    name: label(value.identity.name, 'queue name'),
  };
  if (!isRecord(value.capacity)) fail('capacity must be an object');
  let capacity: QueueInput['capacity'];
  if (value.capacity.state === 'unknown' && onlyKeys(value.capacity, ['state'])) {
    capacity = { state: 'unknown' };
  } else if (
    value.capacity.state === 'finite' &&
    onlyKeys(value.capacity, ['state', 'value', 'unit'])
  ) {
    capacity = {
      state: 'finite',
      value: count(value.capacity.value, 'capacity value'),
      unit: label(value.capacity.unit, 'capacity unit'),
    };
  } else {
    fail('capacity must be finite or explicitly unknown');
  }
  if (!isRecord(value.initialBacklog) || !onlyKeys(value.initialBacklog, ['value', 'unit'])) {
    fail('initial backlog must contain only value and unit');
  }
  const initialBacklog = {
    value: count(value.initialBacklog.value, 'initial backlog'),
    unit: label(value.initialBacklog.unit, 'initial backlog unit'),
  };
  const timeUnit = label(value.timeUnit, 'time unit');
  if (!Array.isArray(value.intervals) || value.intervals.length > MAX_INTERVALS) {
    fail(`intervals must be an array with at most ${MAX_INTERVALS} entries`);
  }
  let previousEnd = -1;
  const intervals = value.intervals.map((interval, index): Interval => {
    if (
      !isRecord(interval) ||
      !onlyKeys(interval, ['start', 'end', 'arrivals', 'completedRemovals'])
    )
      fail(`interval ${index} must contain only supported fields`);
    const start = count(interval.start, `interval ${index} start`);
    const end = count(interval.end, `interval ${index} end`);
    if (end <= start) fail(`interval ${index} must have positive duration`);
    if (index > 0 && start <= previousEnd) {
      fail('intervals must have unambiguous gaps');
    }
    previousEnd = end;
    return {
      start,
      end,
      arrivals: count(interval.arrivals, `interval ${index} arrivals`),
      completedRemovals: count(interval.completedRemovals, `interval ${index} completed removals`),
    };
  });
  const units = [initialBacklog.unit, ...(capacity.state === 'finite' ? [capacity.unit] : [])];
  if (new Set(units).size !== 1) fail('backlog and capacity units must match');
  return { identity, capacity, initialBacklog, timeUnit, intervals };
}
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Projects caller-normalized queue bursts as an offline model, without broker assumptions. */
export function projectQueueBurstHeadroom(input: unknown): {
  observations: QueueBurstObservation[];
} {
  if (!isRecord(input) || !onlyKeys(input, ['queues'])) fail('input must contain only queues');
  if (!Array.isArray(input.queues) || input.queues.length > MAX_QUEUES) {
    fail(`queues must be an array with at most ${MAX_QUEUES} entries`);
  }
  const queues = input.queues.map(parseQueue);
  const identities = new Set<string>();
  for (const queue of queues) {
    const identity = JSON.stringify([queue.identity.scope, queue.identity.name]);
    if (identities.has(identity)) fail('duplicate queue identity');
    identities.add(identity);
  }
  return {
    observations: queues
      .sort(
        (a, b) =>
          compare(a.identity.scope, b.identity.scope) || compare(a.identity.name, b.identity.name),
      )
      .map((queue): QueueBurstObservation => {
        let backlog = queue.initialBacklog.value;
        let peakDemand = backlog;
        let firstCrossing: QueueBurstCrossing | undefined;
        if (queue.capacity.state === 'finite' && backlog > queue.capacity.value) {
          firstCrossing = {
            interval: -1,
            phase: 'initial',
            demand: backlog,
            capacity: queue.capacity.value,
          };
        }
        queue.intervals.forEach((interval, index) => {
          backlog = checkedAdd(backlog, interval.arrivals);
          peakDemand = Math.max(peakDemand, backlog);
          if (
            firstCrossing === undefined &&
            queue.capacity.state === 'finite' &&
            backlog > queue.capacity.value
          ) {
            firstCrossing = {
              interval: index,
              phase: 'arrivals',
              demand: backlog,
              capacity: queue.capacity.value,
            };
          }
          backlog -= Math.min(backlog, interval.completedRemovals);
        });
        return {
          code:
            queue.capacity.state === 'unknown'
              ? 'limit-unknown'
              : firstCrossing === undefined
                ? 'capacity-safe'
                : 'capacity-exceeded',
          queue: queue.identity,
          peakDemand,
          finalBacklog: backlog,
          ...(firstCrossing === undefined ? {} : { firstCrossing }),
          evidenceLevel: 'model_inferred',
        };
      }),
  };
}
