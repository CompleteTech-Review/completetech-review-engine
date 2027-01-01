/** Offline comparison of caller-normalized, independently assigned partition rates. */
export const QUEUE_CONSUMER_RATE_IMBALANCE_VERSION = '1.0.0';

const MAX_QUEUES = 100;
const MAX_PARTITIONS = 128;
const evidenceLevel = 'model_inferred' as const;

interface SourceLocation {
  readonly file: string;
  readonly line?: number;
}

interface PartitionRates {
  readonly arrivalRate: number;
  readonly processingRate: number;
  readonly location: SourceLocation;
}

interface QueueTotals {
  readonly unit: string;
  readonly totalArrivalRate: number;
  readonly totalProcessingRate: number;
}

interface QueueEvidence {
  readonly queueId: string;
  readonly evidenceLevel: typeof evidenceLevel;
}

export interface QueueConsumerRateImbalanceFinding extends QueueEvidence, QueueTotals {
  readonly partitionId: string;
  readonly base: PartitionRates;
  readonly head: PartitionRates;
  readonly localDeficit: number;
  readonly aggregateSpareCapacity: number;
}

interface AggregateOverload extends QueueEvidence, QueueTotals {
  readonly aggregateDeficit: number;
  readonly sourceLocations: readonly SourceLocation[];
}

interface InconclusiveQueue extends QueueEvidence {
  readonly reason:
    | 'partial-inventory'
    | 'empty-inventory'
    | 'unknown-assignment'
    | 'unit-mismatch'
    | 'unsafe-arithmetic';
  readonly baseLocations: readonly SourceLocation[];
  readonly headLocations: readonly SourceLocation[];
}

type Snapshot = {
  readonly locations: SourceLocation[];
} & (
  | { reason: InconclusiveQueue['reason'] }
  | { reason?: never; totals: QueueTotals; partitions: Map<string, PartitionRates> }
);

function invalid(message: string): never {
  throw new Error(`Invalid queue consumer rate imbalance input: ${message}`);
}

function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !keys.includes(key))
  ) {
    invalid(`expected object with fields ${keys.join(', ')}`);
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string, max = 256): string {
  if (typeof value !== 'string' || value.length > max || !value.trim()) {
    invalid(`${label} must be nonblank and at most ${max} characters`);
  }
  return value.trim();
}

function location(value: unknown): SourceLocation {
  const source = record(value, ['file', 'line']);
  const file = text(source.file, 'file', 1024);
  const line = source.line;
  if (line === undefined) return { file };
  if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1) {
    invalid('line must be a positive safe integer');
  }
  return { file, line };
}

function rate(value: unknown, units: Set<string>): number | undefined {
  if (value === undefined || value === 'unknown') return undefined;
  const rate = record(value, ['value', 'unit']);
  if (typeof rate.value !== 'number' || !Number.isSafeInteger(rate.value) || rate.value < 0) {
    invalid('rate must be a nonnegative safe integer');
  }
  units.add(text(rate.unit, 'rate unit', 64));
  return rate.value;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function snapshot(inventory: unknown, entries: unknown): Snapshot {
  if (inventory !== 'complete' && inventory !== 'partial') {
    invalid('expected complete or partial inventory');
  }
  if (!Array.isArray(entries) || entries.length > MAX_PARTITIONS) {
    invalid(`expected at most ${MAX_PARTITIONS} partitions`);
  }
  const locations: SourceLocation[] = [];
  const partitions = new Map<string, PartitionRates>();
  const seen = new Set<string>();
  const units = new Set<string>();
  let arrivals = 0n;
  let processing = 0n;

  // Validate every record, including those in partial or unmatched queues.
  for (const entry of entries) {
    const part = record(entry, ['id', 'arrivalRate', 'processingRate', 'location']);
    const id = text(part.id, 'partition id');
    if (seen.has(id)) invalid('duplicate partition id');
    seen.add(id);
    const source = location(part.location);
    locations.push(source);
    const arrivalRate = rate(part.arrivalRate, units);
    const processingRate = rate(part.processingRate, units);
    if (arrivalRate === undefined || processingRate === undefined) continue;

    partitions.set(id, { arrivalRate, processingRate, location: source });
    arrivals += BigInt(arrivalRate);
    processing += BigInt(processingRate);
  }

  locations.sort((a, b) => cmp(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0));
  if (inventory === 'partial') return { locations, reason: 'partial-inventory' };
  if (!entries.length) return { locations, reason: 'empty-inventory' };
  if (partitions.size !== entries.length) return { locations, reason: 'unknown-assignment' };
  const [unit] = units;
  if (!unit || units.size !== 1) return { locations, reason: 'unit-mismatch' };
  if (arrivals > Number.MAX_SAFE_INTEGER || processing > Number.MAX_SAFE_INTEGER) {
    return { locations, reason: 'unsafe-arithmetic' };
  }
  return {
    locations,
    partitions,
    totals: { unit, totalArrivalRate: Number(arrivals), totalProcessingRate: Number(processing) },
  };
}

function queues(value: unknown): Map<string, Snapshot> {
  if (!Array.isArray(value) || value.length > MAX_QUEUES) {
    invalid(`expected at most ${MAX_QUEUES} queues`);
  }
  const result = new Map<string, Snapshot>();
  for (const entry of value) {
    const queue = record(entry, ['id', 'inventory', 'partitions']);
    const id = text(queue.id, 'queue id');
    if (result.has(id)) invalid('duplicate queue id');
    result.set(id, snapshot(queue.inventory, queue.partitions));
  }
  return result;
}

/** Only a retained partition can cross from covered to overloaded. Capacity stays assigned. */
export function compareQueueConsumerRateImbalance(input: unknown): {
  readonly validatorVersion: typeof QUEUE_CONSUMER_RATE_IMBALANCE_VERSION;
  readonly evidenceLevel: typeof evidenceLevel;
  readonly findings: readonly QueueConsumerRateImbalanceFinding[];
  readonly aggregateOverloads: readonly AggregateOverload[];
  readonly inconclusiveQueues: readonly InconclusiveQueue[];
} {
  const root = record(input, ['base', 'head']);
  const base = queues(root.base);
  const head = queues(root.head);
  const findings: QueueConsumerRateImbalanceFinding[] = [];
  const aggregateOverloads: AggregateOverload[] = [];
  const inconclusiveQueues: InconclusiveQueue[] = [];

  for (const [queueId, current] of [...head].sort(([a], [b]) => cmp(a, b))) {
    const previous = base.get(queueId);
    if (!previous) continue;
    const evidence = { queueId, evidenceLevel };
    if (previous.reason || current.reason || previous.totals.unit !== current.totals.unit) {
      inconclusiveQueues.push({
        ...evidence,
        reason: previous.reason ?? current.reason ?? 'unit-mismatch',
        baseLocations: previous.locations,
        headLocations: current.locations,
      });
      continue;
    }

    const { totalArrivalRate, totalProcessingRate } = current.totals;
    // Both totals and every local rate are nonnegative safe integers, so differences are exact.
    const aggregateSpareCapacity = totalProcessingRate - totalArrivalRate;
    if (aggregateSpareCapacity < 0) {
      aggregateOverloads.push({
        ...evidence,
        ...current.totals,
        aggregateDeficit: -aggregateSpareCapacity,
        sourceLocations: current.locations,
      });
      continue;
    }
    for (const [partitionId, after] of [...current.partitions].sort(([a], [b]) => cmp(a, b))) {
      const before = previous.partitions.get(partitionId);
      if (
        !before ||
        before.arrivalRate > before.processingRate ||
        after.arrivalRate <= after.processingRate
      ) {
        continue;
      }
      findings.push({
        ...evidence,
        ...current.totals,
        partitionId,
        base: before,
        head: after,
        localDeficit: after.arrivalRate - after.processingRate,
        aggregateSpareCapacity,
      });
    }
  }
  return {
    validatorVersion: QUEUE_CONSUMER_RATE_IMBALANCE_VERSION,
    evidenceLevel,
    findings,
    aggregateOverloads,
    inconclusiveQueues,
  };
}
