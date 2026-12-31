/** Bounded offline comparison of declared queue backlog occupancy against byte capacity. */
export type ByteUnit = 'bytes' | 'KiB' | 'MiB' | 'GiB';

export interface ByteAmount {
  readonly value: number;
  readonly unit: ByteUnit;
}

export interface UnknownValue {
  readonly kind: 'unknown';
}

export interface BacklogLocation {
  readonly file: string;
  readonly line?: number;
}

export interface QueueIdentity {
  readonly scope: string;
  readonly name: string;
}

export interface QueueBacklogCohort {
  readonly id: string;
  readonly location: BacklogLocation;
  readonly messageCount: number;
  readonly bytesPerMessage: ByteAmount | UnknownValue;
  readonly representation: string | UnknownValue;
  readonly overhead: ({ readonly kind: 'known' } & ByteAmount) | UnknownValue;
}

export interface QueueBacklogSnapshot {
  readonly queue: QueueIdentity;
  readonly revision: string;
  readonly location: BacklogLocation;
  readonly capacity: ByteAmount | UnknownValue;
  readonly representation: string | UnknownValue;
  readonly cohortCoverage: 'complete' | 'partial' | 'unknown';
  readonly cohorts: readonly QueueBacklogCohort[];
}

export interface QueueBacklogByteFitInput {
  readonly headSha: string;
  readonly before: QueueBacklogSnapshot;
  readonly after: QueueBacklogSnapshot;
}

export type QueueBacklogInconclusiveReason =
  | 'missing-cohort-coverage'
  | 'mixed-representation'
  | 'unknown-capacity'
  | 'unknown-overhead'
  | 'unknown-setting';

interface SnapshotSummaryBase {
  readonly revision: string;
  readonly file: string;
  readonly line?: number;
  readonly cohortCount: number;
}

export type QueueBacklogSnapshotSummary =
  | (SnapshotSummaryBase & {
      readonly status: 'resolved';
      readonly totalBytes: string;
      readonly capacityBytes: string;
      readonly excessBytes: string;
      readonly exceeds: boolean;
    })
  | (SnapshotSummaryBase & {
      readonly status: 'inconclusive';
      readonly reasons: readonly QueueBacklogInconclusiveReason[];
    });

export type QueueBacklogByteFitStatus =
  'within-capacity' | 'new-excess' | 'pre-existing-excess' | 'inconclusive';

export interface QueueBacklogByteFitResult {
  readonly status: QueueBacklogByteFitStatus;
  readonly headSha: string;
  readonly queue: QueueIdentity;
  readonly representation?: string;
  readonly evidenceLevel: 'model_inferred';
  readonly before: QueueBacklogSnapshotSummary;
  readonly after: QueueBacklogSnapshotSummary;
  readonly newExcessBytes?: string;
  readonly excessDeltaBytes?: string;
  readonly reasons?: readonly QueueBacklogInconclusiveReason[];
  readonly explanation: string;
}

const MAX_COHORTS = 1000;
const factors: Record<ByteUnit, bigint> = {
  bytes: 1n,
  KiB: 1024n,
  MiB: 1024n ** 2n,
  GiB: 1024n ** 3n,
};

function fail(message: string): never {
  throw new Error(`Invalid queue backlog byte fit input: ${message}`);
}

function record(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function exactKeys(v: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(v).every((key) => keys.includes(key));
}

function str(v: unknown, label: string, max = 512): string {
  if (typeof v !== 'string' || !v.trim() || v.trim().length > max)
    fail(`${label} must be a non-empty string up to ${max} characters`);
  return v.trim();
}

function nonNegativeSafeInt(v: unknown, label: string): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0)
    fail(`${label} must be a non-negative safe integer`);
  return v;
}

function loc(v: unknown): BacklogLocation {
  if (!record(v) || !exactKeys(v, ['file', 'line'])) fail('invalid source location');
  const file = str(v.file, 'location.file', 1024);
  if (v.line === undefined) return { file };
  if (typeof v.line !== 'number' || !Number.isSafeInteger(v.line) || v.line < 1)
    fail('location.line must be a positive safe integer');
  return { file, line: v.line };
}

function amount(v: unknown, label: string): ByteAmount | UnknownValue {
  if (record(v) && v.kind === 'unknown' && exactKeys(v, ['kind'])) return { kind: 'unknown' };
  if (
    !record(v) ||
    !exactKeys(v, ['value', 'unit']) ||
    typeof v.value !== 'number' ||
    !Number.isSafeInteger(v.value) ||
    v.value < 0 ||
    typeof v.unit !== 'string' ||
    !Object.hasOwn(factors, v.unit)
  )
    fail(`${label} must be unknown or a non-negative integer with an explicit byte unit`);
  return { value: v.value as number, unit: v.unit as ByteUnit };
}

function representation(v: unknown): string | UnknownValue {
  if (record(v) && v.kind === 'unknown' && exactKeys(v, ['kind'])) return { kind: 'unknown' };
  return str(v, 'representation', 128);
}

function queueId(v: unknown): QueueIdentity {
  if (!record(v) || !exactKeys(v, ['scope', 'name']))
    fail('queue identity must contain only scope and name');
  return { scope: str(v.scope, 'queue.scope'), name: str(v.name, 'queue.name') };
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function parseCohort(v: unknown): QueueBacklogCohort {
  const allowed = [
    'id',
    'location',
    'messageCount',
    'bytesPerMessage',
    'representation',
    'overhead',
  ];
  if (!record(v) || !exactKeys(v, allowed)) fail('cohort contains unexpected fields');
  let overhead: QueueBacklogCohort['overhead'];
  if (record(v.overhead) && v.overhead.kind === 'unknown' && exactKeys(v.overhead, ['kind']))
    overhead = { kind: 'unknown' };
  else if (
    record(v.overhead) &&
    exactKeys(v.overhead, ['kind', 'value', 'unit']) &&
    v.overhead.kind === 'known'
  ) {
    const parsed = amount({ value: v.overhead.value, unit: v.overhead.unit }, 'overhead');
    if ('kind' in parsed) fail('overhead must be known or unknown');
    overhead = { kind: 'known', ...parsed };
  } else fail('overhead must be known or unknown');
  return {
    id: str(v.id, 'cohort.id', 128),
    location: loc(v.location),
    messageCount: nonNegativeSafeInt(v.messageCount, 'cohort.messageCount'),
    bytesPerMessage: amount(v.bytesPerMessage, 'cohort.bytesPerMessage'),
    representation: representation(v.representation),
    overhead,
  };
}

function parseSnapshot(v: unknown, label: string): QueueBacklogSnapshot {
  const allowed = [
    'queue',
    'revision',
    'location',
    'capacity',
    'representation',
    'cohortCoverage',
    'cohorts',
  ];
  if (!record(v) || !exactKeys(v, allowed)) fail(`${label} snapshot contains unexpected fields`);
  if (
    v.cohortCoverage !== 'complete' &&
    v.cohortCoverage !== 'partial' &&
    v.cohortCoverage !== 'unknown'
  )
    fail(`${label}.cohortCoverage must be complete, partial, or unknown`);
  if (!Array.isArray(v.cohorts) || v.cohorts.length > MAX_COHORTS)
    fail(`${label}.cohorts must contain at most ${MAX_COHORTS} entries`);
  const cohorts = v.cohorts.map(parseCohort);
  const seen = new Set<string>();
  for (const cohort of cohorts) {
    if (seen.has(cohort.id)) fail(`duplicate cohort id in ${label}: ${cohort.id}`);
    seen.add(cohort.id);
  }
  cohorts.sort((a, b) => cmp(a.id, b.id));
  return {
    queue: queueId(v.queue),
    revision: str(v.revision, `${label}.revision`, 256),
    location: loc(v.location),
    capacity: amount(v.capacity, `${label}.capacity`),
    representation: representation(v.representation),
    cohortCoverage: v.cohortCoverage,
    cohorts,
  };
}

interface EvaluatedSnapshot {
  readonly summary: QueueBacklogSnapshotSummary;
  readonly totalBytes?: bigint;
  readonly capacityBytes?: bigint;
  readonly excessBytes?: bigint;
  readonly exceeds?: boolean;
  readonly reasons: readonly QueueBacklogInconclusiveReason[];
}

function evaluateSnapshot(snapshot: QueueBacklogSnapshot): EvaluatedSnapshot {
  const base: SnapshotSummaryBase = {
    revision: snapshot.revision,
    file: snapshot.location.file,
    ...(snapshot.location.line === undefined ? {} : { line: snapshot.location.line }),
    cohortCount: snapshot.cohorts.length,
  };
  const reasons = new Set<QueueBacklogInconclusiveReason>();
  if (snapshot.cohortCoverage !== 'complete') reasons.add('missing-cohort-coverage');
  if ('kind' in snapshot.capacity) reasons.add('unknown-capacity');
  if (typeof snapshot.representation !== 'string') reasons.add('unknown-setting');

  let totalBytes = 0n;
  for (const cohort of snapshot.cohorts) {
    if (typeof cohort.representation !== 'string') reasons.add('unknown-setting');
    else if (
      typeof snapshot.representation === 'string' &&
      cohort.representation !== snapshot.representation
    )
      reasons.add('mixed-representation');

    if ('kind' in cohort.bytesPerMessage) reasons.add('unknown-setting');
    if (cohort.overhead.kind === 'unknown') reasons.add('unknown-overhead');

    if (
      !('kind' in cohort.bytesPerMessage) &&
      cohort.overhead.kind === 'known' &&
      reasons.size === 0
    ) {
      const perMessage =
        BigInt(cohort.bytesPerMessage.value) * factors[cohort.bytesPerMessage.unit];
      const perMessageOverhead = BigInt(cohort.overhead.value) * factors[cohort.overhead.unit];
      totalBytes += BigInt(cohort.messageCount) * (perMessage + perMessageOverhead);
    }
  }

  if (reasons.size > 0 || 'kind' in snapshot.capacity) {
    const sorted = [...reasons].sort(cmp);
    return {
      summary: {
        ...base,
        status: 'inconclusive',
        reasons: sorted,
      },
      reasons: sorted,
    };
  }

  const capacityBytes = BigInt(snapshot.capacity.value) * factors[snapshot.capacity.unit];
  const exceeds = totalBytes > capacityBytes;
  const excessBytes = exceeds ? totalBytes - capacityBytes : 0n;

  return {
    summary: {
      ...base,
      status: 'resolved',
      totalBytes: totalBytes.toString(),
      capacityBytes: capacityBytes.toString(),
      excessBytes: excessBytes.toString(),
      exceeds,
    },
    totalBytes,
    capacityBytes,
    excessBytes,
    exceeds,
    reasons: [],
  };
}

/**
 * Compare caller-normalized queue backlog cohorts against declared byte capacity before and after a change.
 * Uses exact BigInt arithmetic and never treats maximum payload size as actual occupancy.
 */
export function reviewQueueBacklogByteFit(input: unknown): QueueBacklogByteFitResult {
  if (!record(input) || !exactKeys(input, ['headSha', 'before', 'after']))
    fail('input must contain headSha, before, and after');
  if (typeof input.headSha !== 'string' || !/^[a-f0-9]{40}$/.test(input.headSha))
    fail('headSha must be a 40-character lowercase hexadecimal SHA');

  const before = parseSnapshot(input.before, 'before');
  const after = parseSnapshot(input.after, 'after');

  if (before.queue.scope !== after.queue.scope || before.queue.name !== after.queue.name)
    fail('before and after must reference the same queue scope and name');

  const beforeEval = evaluateSnapshot(before);
  const afterEval = evaluateSnapshot(after);
  const combinedReasons = new Set<QueueBacklogInconclusiveReason>([
    ...beforeEval.reasons,
    ...afterEval.reasons,
  ]);
  if (
    typeof before.representation === 'string' &&
    typeof after.representation === 'string' &&
    before.representation !== after.representation
  ) {
    combinedReasons.add('mixed-representation');
  }

  const common = {
    headSha: input.headSha,
    queue: before.queue,
    evidenceLevel: 'model_inferred' as const,
    before: beforeEval.summary,
    after: afterEval.summary,
  };

  if (
    combinedReasons.size > 0 ||
    beforeEval.excessBytes === undefined ||
    afterEval.excessBytes === undefined
  ) {
    const reasons = [...combinedReasons].sort(cmp);
    return {
      ...common,
      status: 'inconclusive',
      reasons,
      explanation:
        'Declared backlog byte capacity fit is inconclusive because cohort coverage, capacity, representation, per-message size, or storage overhead is missing, unknown, or mixed.',
    };
  }

  const representationValue = before.representation as string;
  if (!beforeEval.exceeds && afterEval.exceeds) {
    return {
      ...common,
      representation: representationValue,
      status: 'new-excess',
      newExcessBytes: afterEval.excessBytes.toString(),
      explanation:
        'The caller-supplied after backlog total exceeds its declared byte capacity where the before backlog fit within its declared limit.',
    };
  }

  if (beforeEval.exceeds && afterEval.exceeds) {
    return {
      ...common,
      representation: representationValue,
      status: 'pre-existing-excess',
      newExcessBytes: '0',
      excessDeltaBytes: (afterEval.excessBytes - beforeEval.excessBytes).toString(),
      explanation:
        'Both the before and after caller-supplied backlog totals exceed their respective declared byte capacities.',
    };
  }

  return {
    ...common,
    representation: representationValue,
    status: 'within-capacity',
    newExcessBytes: '0',
    explanation:
      'The caller-supplied after backlog total fits within its declared byte capacity (exact equality is accepted).',
  };
}
