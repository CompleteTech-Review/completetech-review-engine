import { createToolCacheReport, type ToolCacheReport } from './tool-cache-report.js';
import type { MemoryToolResultStore } from './tool-result-cache.js';

export interface ToolCacheIntervalMetricsEntry {
  readonly toolId: string;
  readonly hits: number;
  readonly misses: number;
  readonly evictions: number;
  readonly hitRate: number | null;
}

export interface ToolCacheIntervalMetrics {
  readonly tools: readonly ToolCacheIntervalMetricsEntry[];
  readonly retainedOutputBytes: number;
  readonly byteBudget: number;
}

export interface ToolCacheIntervalSampler {
  sample(): ToolCacheIntervalMetrics;
}

function assertNonNegativeSafeInteger(value: number, label: string): void {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`Unsafe ${label}`);
  }
}

function assertSnapshotSafe(report: ToolCacheReport): void {
  assertNonNegativeSafeInteger(report.retainedOutputBytes, 'retained output byte count');
  assertNonNegativeSafeInteger(report.byteBudget, 'byte budget');
  for (const entry of report.tools) {
    assertNonNegativeSafeInteger(entry.hits, 'cache hit counter');
    assertNonNegativeSafeInteger(entry.misses, 'cache miss counter');
    assertNonNegativeSafeInteger(entry.evictions, 'cache eviction counter');
  }
}

/**
 * Creates an owned sampler that computes per-tool interval cache metrics from
 * consecutive `createToolCacheReport` snapshots of the same
 * `MemoryToolResultStore` and fixed trusted tool catalog.
 */
export function createToolCacheIntervalSampler(
  store: MemoryToolResultStore,
  trustedToolIds: readonly string[],
): ToolCacheIntervalSampler {
  const baseline = createToolCacheReport(store, trustedToolIds);
  assertSnapshotSafe(baseline);
  const catalog = Object.freeze(baseline.tools.map((entry) => entry.toolId));
  let previous: ToolCacheReport = baseline;

  return Object.freeze({
    sample(): ToolCacheIntervalMetrics {
      const current = createToolCacheReport(store, catalog);
      assertSnapshotSafe(current);
      if (current.tools.length !== previous.tools.length) {
        throw new RangeError('Cache report catalog mismatch');
      }

      const tools: ToolCacheIntervalMetricsEntry[] = [];
      for (let index = 0; index < current.tools.length; index += 1) {
        const prevEntry = previous.tools[index];
        const currEntry = current.tools[index];
        if (!prevEntry || !currEntry || prevEntry.toolId !== currEntry.toolId) {
          throw new RangeError('Cache report catalog mismatch');
        }

        const hits = currEntry.hits - prevEntry.hits;
        const misses = currEntry.misses - prevEntry.misses;
        const evictions = currEntry.evictions - prevEntry.evictions;
        if (hits < 0 || misses < 0 || evictions < 0) {
          throw new RangeError('Cache counter regression detected');
        }
        if (
          !Number.isSafeInteger(hits) ||
          !Number.isSafeInteger(misses) ||
          !Number.isSafeInteger(evictions)
        ) {
          throw new RangeError('Unsafe cache interval counter arithmetic');
        }

        const lookups = hits + misses;
        if (!Number.isSafeInteger(lookups)) {
          throw new RangeError('Unsafe cache interval counter arithmetic');
        }

        tools.push(
          Object.freeze({
            toolId: currEntry.toolId,
            hits,
            misses,
            evictions,
            hitRate: lookups === 0 ? null : hits / lookups,
          }),
        );
      }

      const result: ToolCacheIntervalMetrics = Object.freeze({
        tools: Object.freeze(tools),
        retainedOutputBytes: current.retainedOutputBytes,
        byteBudget: current.byteBudget,
      });
      previous = current;
      return result;
    },
  });
}
