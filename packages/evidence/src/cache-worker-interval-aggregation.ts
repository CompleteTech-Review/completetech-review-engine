import type { ToolCacheIntervalMetrics } from './cache-interval-metrics.js';

const MAX_TOOL_IDS = 128;
const MAX_WORKERS = 128;
const TOOL_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const WORKER_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const WINDOW_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

export interface WorkerToolCacheIntervalSample {
  readonly workerId: string;
  readonly windowId: string;
  readonly metrics: ToolCacheIntervalMetrics;
}

export interface AggregateWorkerToolCacheIntervalsInput {
  readonly windowId: string;
  readonly expectedWorkerIds: readonly string[];
  readonly trustedToolIds: readonly string[];
  readonly samples: readonly WorkerToolCacheIntervalSample[];
}

export interface AggregatedToolCacheIntervalEntry {
  readonly toolId: string;
  readonly hits: number;
  readonly misses: number;
  readonly evictions: number;
  readonly hitRate: number | null;
}

export interface AggregatedToolCacheByteGauges {
  readonly totalRetainedOutputBytes: number;
  readonly totalByteBudget: number;
  readonly maxRetainedOutputBytes: number;
  readonly maxByteBudget: number;
  readonly budgetExceeded: boolean;
}

export type WorkerToolCacheIntervalRollup =
  | {
      readonly status: 'complete';
      readonly windowId: string;
      readonly expectedWorkerCount: number;
      readonly reportedWorkerCount: number;
      readonly missingWorkerCount: 0;
      readonly tools: readonly AggregatedToolCacheIntervalEntry[];
      readonly gauges: AggregatedToolCacheByteGauges;
    }
  | {
      readonly status: 'incomplete';
      readonly windowId: string;
      readonly expectedWorkerCount: number;
      readonly reportedWorkerCount: number;
      readonly missingWorkerCount: number;
      readonly tools: null;
      readonly gauges: null;
    };

function assertNonNegativeSafeInteger(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`Unsafe ${label}`);
  }
  return value;
}

function safeAdd(left: number, right: number, label: string): number {
  const sum = left + right;
  if (!Number.isSafeInteger(sum)) {
    throw new RangeError(`Unsafe ${label}`);
  }
  return sum;
}

function validateWindowId(windowId: unknown): string {
  if (typeof windowId !== 'string' || !WINDOW_ID.test(windowId)) {
    throw new TypeError('Invalid interval window ID');
  }
  return windowId;
}

function validateTrustedCatalog(trustedToolIds: unknown): readonly string[] {
  if (!Array.isArray(trustedToolIds)) {
    throw new RangeError(`Expected at most ${MAX_TOOL_IDS} trusted tool IDs`);
  }
  const length = trustedToolIds.length;
  if (!Number.isInteger(length) || length < 0 || length > MAX_TOOL_IDS) {
    throw new RangeError(`Expected at most ${MAX_TOOL_IDS} trusted tool IDs`);
  }
  const catalog: string[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < length; index += 1) {
    if (!Object.hasOwn(trustedToolIds, index)) {
      throw new TypeError('Invalid trusted tool ID');
    }
    const toolId: unknown = trustedToolIds[index];
    if (typeof toolId !== 'string' || toolId.length > 64 || !TOOL_ID.test(toolId)) {
      throw new TypeError('Invalid trusted tool ID');
    }
    if (seen.has(toolId)) {
      throw new TypeError('Duplicate trusted tool ID');
    }
    seen.add(toolId);
    catalog.push(toolId);
  }
  return Object.freeze(catalog);
}

function validateWorkerRoster(expectedWorkerIds: unknown): ReadonlySet<string> {
  if (!Array.isArray(expectedWorkerIds)) {
    throw new RangeError(`Expected between 1 and ${MAX_WORKERS} worker IDs`);
  }
  const length = expectedWorkerIds.length;
  if (!Number.isInteger(length) || length < 1 || length > MAX_WORKERS) {
    throw new RangeError(`Expected between 1 and ${MAX_WORKERS} worker IDs`);
  }
  const roster = new Set<string>();
  for (let index = 0; index < length; index += 1) {
    if (!Object.hasOwn(expectedWorkerIds, index)) {
      throw new TypeError('Invalid expected worker ID');
    }
    const workerId: unknown = expectedWorkerIds[index];
    if (typeof workerId !== 'string' || !WORKER_ID.test(workerId)) {
      throw new TypeError('Invalid expected worker ID');
    }
    if (roster.has(workerId)) {
      throw new TypeError('Duplicate expected worker ID');
    }
    roster.add(workerId);
  }
  return roster;
}

/**
 * Aggregates existing `ToolCacheIntervalMetrics` samples from independent worker
 * stores over one caller-designated interval.
 *
 * - Validates the expected worker roster, designated window ID, and trusted tool
 *   catalog before summing counters.
 * - Derives per-tool `hitRate` solely from summed interval counts rather than
 *   averaging worker hit rates or trusting input `hitRate` fields.
 * - Keeps point-in-time byte gauges separate from interval counters and returns
 *   `status: 'incomplete'` with `null` tools/gauges when any expected worker did
 *   not report, distinguishing missing participation from a genuine zero-lookup
 *   interval.
 * - Never includes worker identities in the returned rollup object.
 */
export function aggregateWorkerToolCacheIntervals(
  input: AggregateWorkerToolCacheIntervalsInput,
): WorkerToolCacheIntervalRollup {
  const windowId = validateWindowId(input.windowId);
  const expectedWorkers = validateWorkerRoster(input.expectedWorkerIds);
  const catalog = validateTrustedCatalog(input.trustedToolIds);
  const expectedToolSet = new Set(catalog);

  const rawSamples: unknown = input.samples;
  if (!Array.isArray(rawSamples)) {
    throw new TypeError('Invalid worker cache samples');
  }
  const sampleCount = rawSamples.length;
  if (!Number.isInteger(sampleCount) || sampleCount < 0 || sampleCount > MAX_WORKERS) {
    throw new RangeError(`Expected at most ${MAX_WORKERS} worker cache samples`);
  }

  const totals = new Map<string, { hits: number; misses: number; evictions: number }>();
  for (const toolId of catalog) {
    totals.set(toolId, { hits: 0, misses: 0, evictions: 0 });
  }

  const seenWorkers = new Set<string>();
  let totalRetainedOutputBytes = 0;
  let totalByteBudget = 0;
  let maxRetainedOutputBytes = 0;
  let maxByteBudget = 0;
  let budgetExceeded = false;

  for (let index = 0; index < sampleCount; index += 1) {
    if (!Object.hasOwn(rawSamples, index)) {
      throw new TypeError('Invalid worker cache sample');
    }
    const sample = rawSamples[index] as Partial<WorkerToolCacheIntervalSample> | null;
    if (sample === null || typeof sample !== 'object') {
      throw new TypeError('Invalid worker cache sample');
    }

    const workerId: unknown = sample.workerId;
    if (typeof workerId !== 'string' || !WORKER_ID.test(workerId)) {
      throw new TypeError('Invalid sample worker ID');
    }
    if (!expectedWorkers.has(workerId)) {
      throw new TypeError('Unexpected worker ID in cache interval samples');
    }
    if (seenWorkers.has(workerId)) {
      throw new TypeError('Duplicate worker ID in cache interval samples');
    }
    seenWorkers.add(workerId);

    const sampleWindowId: unknown = sample.windowId;
    if (typeof sampleWindowId !== 'string' || !WINDOW_ID.test(sampleWindowId)) {
      throw new TypeError('Invalid sample window ID');
    }
    if (sampleWindowId !== windowId) {
      throw new RangeError('Inconsistent interval window ID across worker samples');
    }

    const metrics = sample.metrics as Partial<ToolCacheIntervalMetrics> | null | undefined;
    if (metrics === null || typeof metrics !== 'object') {
      throw new TypeError('Invalid worker cache interval metrics');
    }

    const retainedOutputBytes = assertNonNegativeSafeInteger(
      metrics.retainedOutputBytes,
      'retained output byte count',
    );
    const byteBudget = assertNonNegativeSafeInteger(metrics.byteBudget, 'byte budget');
    totalRetainedOutputBytes = safeAdd(
      totalRetainedOutputBytes,
      retainedOutputBytes,
      'total retained output byte count',
    );
    totalByteBudget = safeAdd(totalByteBudget, byteBudget, 'total byte budget');
    if (retainedOutputBytes > maxRetainedOutputBytes) {
      maxRetainedOutputBytes = retainedOutputBytes;
    }
    if (byteBudget > maxByteBudget) {
      maxByteBudget = byteBudget;
    }
    if (retainedOutputBytes > byteBudget) {
      budgetExceeded = true;
    }

    const toolEntries: unknown = metrics.tools;
    if (!Array.isArray(toolEntries) || toolEntries.length !== catalog.length) {
      throw new RangeError('Worker sample tool catalog mismatch');
    }

    const seenTools = new Set<string>();
    for (let toolIndex = 0; toolIndex < toolEntries.length; toolIndex += 1) {
      if (!Object.hasOwn(toolEntries, toolIndex)) {
        throw new TypeError('Invalid worker cache tool entry');
      }
      const entry = toolEntries[toolIndex] as Record<string, unknown> | null;
      if (entry === null || typeof entry !== 'object') {
        throw new TypeError('Invalid worker cache tool entry');
      }

      const toolId: unknown = entry.toolId;
      if (typeof toolId !== 'string' || !expectedToolSet.has(toolId)) {
        throw new RangeError('Worker sample tool catalog mismatch');
      }
      if (seenTools.has(toolId)) {
        throw new RangeError('Duplicate tool ID in worker cache sample');
      }
      seenTools.add(toolId);

      const hits = assertNonNegativeSafeInteger(entry.hits, 'cache hit counter');
      const misses = assertNonNegativeSafeInteger(entry.misses, 'cache miss counter');
      const evictions = assertNonNegativeSafeInteger(entry.evictions, 'cache eviction counter');
      safeAdd(hits, misses, 'worker cache lookup count');

      const aggregate = totals.get(toolId);
      if (!aggregate) {
        throw new RangeError('Worker sample tool catalog mismatch');
      }
      aggregate.hits = safeAdd(aggregate.hits, hits, 'aggregated cache hit counter');
      aggregate.misses = safeAdd(aggregate.misses, misses, 'aggregated cache miss counter');
      aggregate.evictions = safeAdd(
        aggregate.evictions,
        evictions,
        'aggregated cache eviction counter',
      );
      safeAdd(aggregate.hits, aggregate.misses, 'aggregated cache lookup count');
    }
  }

  const expectedWorkerCount = expectedWorkers.size;
  const reportedWorkerCount = seenWorkers.size;
  const missingWorkerCount = expectedWorkerCount - reportedWorkerCount;

  if (missingWorkerCount > 0) {
    return Object.freeze({
      status: 'incomplete',
      windowId,
      expectedWorkerCount,
      reportedWorkerCount,
      missingWorkerCount,
      tools: null,
      gauges: null,
    });
  }

  const tools: AggregatedToolCacheIntervalEntry[] = catalog.map((toolId) => {
    const aggregate = totals.get(toolId)!;
    const lookups = safeAdd(aggregate.hits, aggregate.misses, 'aggregated cache lookup count');
    return Object.freeze({
      toolId,
      hits: aggregate.hits,
      misses: aggregate.misses,
      evictions: aggregate.evictions,
      hitRate: lookups === 0 ? null : aggregate.hits / lookups,
    });
  });

  const gauges: AggregatedToolCacheByteGauges = Object.freeze({
    totalRetainedOutputBytes,
    totalByteBudget,
    maxRetainedOutputBytes,
    maxByteBudget,
    budgetExceeded,
  });

  return Object.freeze({
    status: 'complete',
    windowId,
    expectedWorkerCount,
    reportedWorkerCount,
    missingWorkerCount: 0,
    tools: Object.freeze(tools),
    gauges,
  });
}
