/** Compares caller-normalized independent query partitions; it does not inspect or execute code. */
export const LOOP_QUERY_PARTITION_BATCHES_VERSION = '1.0.0';

export interface LoopQueryPartitionBatchSite {
  readonly functionIdentity: string;
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  /** Explicit maximum items per request, or null when unresolved. */
  readonly batchSize: number | null;
  /** Caller supplied independent item counts. Null marks an unresolved group. */
  readonly partitions: readonly (number | null)[];
}

export interface LoopQueryPartitionBatchSnapshot {
  readonly complete: boolean;
  readonly sites: readonly LoopQueryPartitionBatchSite[];
}

export interface LoopQueryPartitionBatchesInput {
  readonly before: LoopQueryPartitionBatchSnapshot;
  readonly after: LoopQueryPartitionBatchSnapshot;
}

interface PartitionBatchLocation {
  readonly file: string;
  readonly line: number;
  readonly totalItems: number;
  readonly calls: number;
}

export type LoopQueryPartitionBatchesDiagnostic =
  | {
      readonly code: 'partition-batch-calls-increased';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly before: PartitionBatchLocation;
      readonly after: PartitionBatchLocation;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive' };

const SITE_LIMIT = 10_000;
const PARTITION_LIMIT = 10_000;

function validText(value: unknown, limit: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= limit &&
    value.trim() === value &&
    ![...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  );
}

function validFile(value: unknown): value is string {
  return (
    validText(value, 1024) &&
    /^[A-Za-z0-9_@./-]+$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function siteKey(functionIdentity: string, siteIdentity: string): string {
  return `${functionIdentity.length}:${functionIdentity}${siteIdentity}`;
}

function normalizeSnapshot(
  value: LoopQueryPartitionBatchSnapshot,
): Map<string, LoopQueryPartitionBatchSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid loop query partition batching inventory');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized loop query partition batching inventory');
  const sites = new Map<string, LoopQueryPartitionBatchSite>();
  const functionNames = new Map<string, string>();
  let partitionCount = 0;
  for (const site of value.sites) {
    if (
      !site ||
      typeof site !== 'object' ||
      Array.isArray(site) ||
      !validText(site.functionIdentity, 512) ||
      !validText(site.siteIdentity, 512) ||
      !validText(site.functionName, 512) ||
      !validFile(site.file) ||
      !Number.isSafeInteger(site.line) ||
      site.line < 1 ||
      (site.batchSize !== null && (!Number.isSafeInteger(site.batchSize) || site.batchSize < 1)) ||
      !Array.isArray(site.partitions)
    )
      throw new Error('invalid loop query partition batching site');
    partitionCount += site.partitions.length;
    if (partitionCount > PARTITION_LIMIT)
      throw new Error('invalid or oversized loop query partition list');
    for (const count of site.partitions) {
      if (count !== null && (!Number.isSafeInteger(count) || count < 0))
        throw new Error('invalid loop query partition item count');
    }
    const key = siteKey(site.functionIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop query partition batching site');
    const priorName = functionNames.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop query partition batching function identity');
    functionNames.set(site.functionIdentity, site.functionName);
    sites.set(key, { ...site, partitions: [...site.partitions] });
  }
  return sites;
}

function totalItems(partitions: readonly number[]): number {
  let total = 0;
  for (const count of partitions) {
    total += count;
    if (!Number.isSafeInteger(total)) throw new Error('unsafe loop query partition item total');
  }
  return total;
}

function callsFor(partitions: readonly number[], batchSize: number): number {
  let calls = 0;
  for (const count of partitions) {
    calls += Math.floor(count / batchSize) + (count % batchSize === 0 ? 0 : 1);
    if (!Number.isSafeInteger(calls)) throw new Error('unsafe loop query partition call total');
  }
  return calls;
}

/** Caller establishes identity stability, inventory completeness and partition relevance. */
export function compareLoopQueryPartitionBatches(input: LoopQueryPartitionBatchesInput): {
  readonly validatorVersion: typeof LOOP_QUERY_PARTITION_BATCHES_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopQueryPartitionBatchesDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query partition batching input');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const inconclusive = () => ({
    validatorVersion:
      LOOP_QUERY_PARTITION_BATCHES_VERSION as typeof LOOP_QUERY_PARTITION_BATCHES_VERSION,
    status: 'inconclusive' as const,
    evidenceLevel: 'model_inferred' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  });
  if (!input.before.complete || !input.after.complete) return inconclusive();
  const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
  const matched: Array<{
    previous: LoopQueryPartitionBatchSite;
    current: LoopQueryPartitionBatchSite;
  }> = [];
  for (const key of keys) {
    const previous = before.get(key);
    const current = after.get(key);
    if (!previous || !current) continue;
    if (
      previous.batchSize === null ||
      current.batchSize === null ||
      previous.partitions.some((n) => n === null) ||
      current.partitions.some((n) => n === null)
    )
      return inconclusive();
    const beforeItems = totalItems(previous.partitions as number[]);
    const afterItems = totalItems(current.partitions as number[]);
    if (beforeItems !== afterItems) return inconclusive();
    matched.push({ previous, current });
  }
  const diagnostics: LoopQueryPartitionBatchesDiagnostic[] = [];
  for (const { previous, current } of matched) {
    const beforePartitions = previous.partitions as number[];
    const afterPartitions = current.partitions as number[];
    const beforeCalls = callsFor(beforePartitions, previous.batchSize as number);
    const afterCalls = callsFor(afterPartitions, current.batchSize as number);
    if (afterCalls <= beforeCalls) continue;
    diagnostics.push({
      code: 'partition-batch-calls-increased',
      functionIdentity: current.functionIdentity,
      siteIdentity: current.siteIdentity,
      functionName: current.functionName,
      before: {
        file: previous.file,
        line: previous.line,
        totalItems: totalItems(beforePartitions),
        calls: beforeCalls,
      },
      after: {
        file: current.file,
        line: current.line,
        totalItems: totalItems(afterPartitions),
        calls: afterCalls,
      },
      evidenceLevel: 'model_inferred',
    });
  }
  return {
    validatorVersion: LOOP_QUERY_PARTITION_BATCHES_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
