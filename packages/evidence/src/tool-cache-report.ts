import type { MemoryToolResultStore } from './tool-result-cache.js';

const MAX_TOOL_IDS = 128;
const TOOL_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

export interface ToolCacheReportEntry {
  readonly toolId: string;
  readonly hits: number;
  readonly misses: number;
  readonly evictions: number;
  readonly hitRate: number | null;
}

export interface ToolCacheReport {
  readonly tools: readonly ToolCacheReportEntry[];
  readonly retainedOutputBytes: number;
  readonly byteBudget: number;
}

/** Projects a bounded list of trusted IDs into an offline, point-in-time report. */
export function createToolCacheReport(
  store: MemoryToolResultStore,
  trustedToolIds: readonly string[],
): ToolCacheReport {
  if (!Array.isArray(trustedToolIds))
    throw new RangeError(`Expected at most ${MAX_TOOL_IDS} trusted tool IDs`);

  const length = trustedToolIds.length;
  if (!Number.isInteger(length) || length < 0 || length > MAX_TOOL_IDS)
    throw new RangeError(`Expected at most ${MAX_TOOL_IDS} trusted tool IDs`);

  const catalog: string[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < length; index += 1) {
    if (!Object.hasOwn(trustedToolIds, index)) throw new TypeError('Invalid trusted tool ID');
    const toolId: unknown = trustedToolIds[index];
    if (typeof toolId !== 'string' || toolId.length > 64 || !TOOL_ID.test(toolId))
      throw new TypeError('Invalid trusted tool ID');
    if (seen.has(toolId)) throw new TypeError('Duplicate trusted tool ID');
    seen.add(toolId);
    catalog.push(toolId);
  }

  const tools = catalog.map((toolId) => {
    const { hits, misses, evictions } = store.metrics(toolId);
    const lookups = hits + misses;
    return Object.freeze({
      toolId,
      hits,
      misses,
      evictions,
      hitRate: lookups === 0 ? null : hits / lookups,
    });
  });
  return Object.freeze({
    tools: Object.freeze(tools),
    retainedOutputBytes: store.bytesUsed,
    byteBudget: store.byteBudget,
  });
}
