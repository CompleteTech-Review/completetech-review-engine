/** Static replay comparing isolated and carried token-bucket balances across retry bursts. */
export const RETRY_QUOTA_CARRYOVER_VERSION = '1.0.0';
const LIMIT = 1000;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

export interface RetryQuotaCarryoverSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface RetryQuotaCarryoverBucket {
  readonly bucketId: string;
  readonly initialBalance?: number;
  readonly maximumBalance?: number;
  /** Timestamp anchoring initialBalance and discrete refill ticks. */
  readonly startAt?: number;
  /** Positive tick interval between discrete refills. */
  readonly refillInterval?: number;
  /** Tokens added on each discrete refill tick before capacity capping. */
  readonly refillAmount?: number;
  readonly source?: RetryQuotaCarryoverSource;
}

export interface RetryQuotaCarryoverDemand {
  readonly operationId: string;
  readonly bucketId: string;
  readonly burstId: string;
  readonly at?: number;
  readonly amount?: number;
  readonly source?: RetryQuotaCarryoverSource;
}

export interface RetryQuotaCarryoverInput {
  readonly buckets: readonly RetryQuotaCarryoverBucket[];
  readonly demands: readonly RetryQuotaCarryoverDemand[];
}

export interface RetryQuotaCarryoverOperationResult {
  readonly operationId: string;
  readonly burstId: string;
  readonly demand?: number;
  readonly source?: RetryQuotaCarryoverSource;
}

export interface RetryQuotaCarryoverBurstResult {
  readonly at: number;
  readonly burstIds: readonly string[];
  readonly status: 'fits' | 'exceeds-carryover' | 'exceeds-isolated';
  readonly demandTokens: number;
  readonly carriedAvailableTokens: number;
  readonly isolatedAvailableTokens: number;
  readonly carriedShortfall: number;
  readonly isolatedShortfall: number;
  readonly refillLostAtCapacity: boolean;
  readonly refillLostTokens?: number;
  readonly endingBalance: number;
  readonly operations: readonly RetryQuotaCarryoverOperationResult[];
}

export interface RetryQuotaCarryoverShortfall {
  readonly at: number;
  readonly burstIds: readonly string[];
  readonly demandTokens: number;
  readonly carriedAvailableTokens: number;
  readonly isolatedAvailableTokens: number;
  readonly shortfall: number;
  readonly operations: readonly RetryQuotaCarryoverOperationResult[];
}

export interface RetryQuotaCarryoverBucketCheck {
  readonly bucketId: string;
  readonly status: 'fits' | 'exceeds-carryover' | 'exceeds-isolated' | 'unknown';
  readonly reason?: 'incomplete-timing' | 'missing-evidence' | 'unsafe-arithmetic';
  readonly endingBalance?: number;
  readonly firstCarryoverShortfall?: RetryQuotaCarryoverShortfall;
  readonly bursts: readonly RetryQuotaCarryoverBurstResult[];
  readonly source?: RetryQuotaCarryoverSource;
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_QUOTA_CARRYOVER_VERSION;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function sourceIsValid(value: unknown): value is RetryQuotaCarryoverSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as RetryQuotaCarryoverSource;
  return (
    identifier(source.repository) &&
    identifier(source.revision) &&
    typeof source.path === 'string' &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0
  );
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function positiveCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function validateInput(input: unknown): asserts input is RetryQuotaCarryoverInput {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid normalized input');
  const candidate = input as RetryQuotaCarryoverInput;
  if (
    !Array.isArray(candidate.buckets) ||
    !Array.isArray(candidate.demands) ||
    candidate.buckets.length > LIMIT ||
    candidate.demands.length > LIMIT
  )
    throw new Error('invalid normalized input');

  const bucketIds = new Set<string>();
  for (const bucket of candidate.buckets) {
    if (
      !bucket ||
      typeof bucket !== 'object' ||
      Array.isArray(bucket) ||
      !identifier(bucket.bucketId) ||
      bucketIds.has(bucket.bucketId) ||
      (bucket.initialBalance !== undefined && !count(bucket.initialBalance)) ||
      (bucket.maximumBalance !== undefined && !count(bucket.maximumBalance)) ||
      (bucket.startAt !== undefined && !count(bucket.startAt)) ||
      (bucket.refillInterval !== undefined && !positiveCount(bucket.refillInterval)) ||
      (bucket.refillAmount !== undefined && !count(bucket.refillAmount)) ||
      (bucket.source !== undefined && !sourceIsValid(bucket.source))
    )
      throw new Error('invalid normalized input');
    bucketIds.add(bucket.bucketId);
  }

  const operationIds = new Set<string>();
  for (const demand of candidate.demands) {
    if (
      !demand ||
      typeof demand !== 'object' ||
      Array.isArray(demand) ||
      !identifier(demand.operationId) ||
      operationIds.has(demand.operationId) ||
      !identifier(demand.bucketId) ||
      !bucketIds.has(demand.bucketId) ||
      !identifier(demand.burstId) ||
      (demand.at !== undefined && !count(demand.at)) ||
      (demand.amount !== undefined && !count(demand.amount)) ||
      (demand.source !== undefined && !sourceIsValid(demand.source))
    )
      throw new Error('invalid normalized input');
    operationIds.add(demand.operationId);
  }
}

function applyDiscreteRefill(
  balance: number,
  maximumBalance: number,
  ticks: bigint,
  refillAmount: number,
): { readonly balance: number; readonly lostAtCapacity: boolean; readonly lostTokens?: number } {
  if (ticks <= 0n || refillAmount === 0) {
    return { balance, lostAtCapacity: false, lostTokens: 0 };
  }
  const added = ticks * BigInt(refillAmount);
  const headroom = BigInt(maximumBalance - balance);
  if (added <= headroom) {
    return {
      balance: balance + Number(added),
      lostAtCapacity: false,
      lostTokens: 0,
    };
  }
  const lost = added - headroom;
  return {
    balance: maximumBalance,
    lostAtCapacity: true,
    ...(lost <= MAX_SAFE_BIGINT ? { lostTokens: Number(lost) } : {}),
  };
}

/**
 * The caller binds bucket limits, refill ticks, burst demands and sources to one reviewed revision.
 * This static analysis compares each timed burst in isolation with the carried token-bucket balance
 * and does not assign winners among simultaneous callers or extrapolate to production failures.
 */
export function assessRetryQuotaCarryover(input: RetryQuotaCarryoverInput): {
  readonly validatorVersion: typeof RETRY_QUOTA_CARRYOVER_VERSION;
  readonly checks: readonly RetryQuotaCarryoverBucketCheck[];
} {
  validateInput(input);

  const checks = input.buckets.map((bucket): RetryQuotaCarryoverBucketCheck => {
    const bucketDemands = input.demands.filter((demand) => demand.bucketId === bucket.bucketId);
    const base = {
      bucketId: bucket.bucketId,
      ...(bucket.source === undefined ? {} : { source: { ...bucket.source } }),
      evidenceLevel: 'static_tool' as const,
      validatorVersion: RETRY_QUOTA_CARRYOVER_VERSION as typeof RETRY_QUOTA_CARRYOVER_VERSION,
    };
    const unknown = (reason: NonNullable<RetryQuotaCarryoverBucketCheck['reason']>) => ({
      ...base,
      status: 'unknown' as const,
      reason,
      bursts: [] as const,
    });

    if (bucket.startAt === undefined || bucket.refillInterval === undefined) {
      return unknown('incomplete-timing');
    }
    if (
      bucket.initialBalance === undefined ||
      bucket.maximumBalance === undefined ||
      bucket.refillAmount === undefined ||
      bucket.source === undefined ||
      bucket.initialBalance > bucket.maximumBalance
    ) {
      return unknown('missing-evidence');
    }
    if (bucketDemands.some((demand) => demand.at === undefined || demand.at < bucket.startAt!)) {
      return unknown('incomplete-timing');
    }
    if (
      bucketDemands.some((demand) => demand.amount === undefined || demand.source === undefined)
    ) {
      return unknown('missing-evidence');
    }

    const burstTimestampById = new Map<string, number>();
    for (const demand of bucketDemands) {
      const existing = burstTimestampById.get(demand.burstId);
      if (existing !== undefined && existing !== demand.at) {
        return unknown('incomplete-timing');
      }
      burstTimestampById.set(demand.burstId, demand.at!);
    }

    const groupedByTime = new Map<number, RetryQuotaCarryoverDemand[]>();
    for (const demand of bucketDemands) {
      const existing = groupedByTime.get(demand.at!) ?? [];
      existing.push(demand);
      groupedByTime.set(demand.at!, existing);
    }

    const timestamps = [...groupedByTime.keys()].sort((a, b) => a - b);
    const bursts: RetryQuotaCarryoverBurstResult[] = [];
    let carriedBalance = bucket.initialBalance;
    let prevTick = 0n;
    let firstCarryoverShortfall: RetryQuotaCarryoverShortfall | undefined;
    let sawIsolatedShortfall = false;

    for (const at of timestamps) {
      const batch = [...groupedByTime.get(at)!].sort((a, b) =>
        a.operationId.localeCompare(b.operationId),
      );
      let demandTokens = 0;
      for (const demand of batch) {
        demandTokens += demand.amount!;
        if (!Number.isSafeInteger(demandTokens)) {
          return unknown('unsafe-arithmetic');
        }
      }

      const currTick = BigInt(Math.floor((at - bucket.startAt) / bucket.refillInterval));
      const elapsedTicks = currTick - prevTick;
      const carriedRefill = applyDiscreteRefill(
        carriedBalance,
        bucket.maximumBalance,
        elapsedTicks,
        bucket.refillAmount,
      );
      const isolatedRefill = applyDiscreteRefill(
        bucket.initialBalance,
        bucket.maximumBalance,
        currTick,
        bucket.refillAmount,
      );

      const carriedAvailableTokens = carriedRefill.balance;
      const isolatedAvailableTokens = isolatedRefill.balance;
      const carriedShortfall = Math.max(0, demandTokens - carriedAvailableTokens);
      const isolatedShortfall = Math.max(0, demandTokens - isolatedAvailableTokens);
      const endingBalance = Math.max(0, carriedAvailableTokens - demandTokens);
      const burstIds = [...new Set(batch.map((demand) => demand.burstId))].sort((a, b) =>
        a.localeCompare(b),
      );
      const operations: RetryQuotaCarryoverOperationResult[] = batch.map((demand) => ({
        operationId: demand.operationId,
        burstId: demand.burstId,
        ...(demand.amount === undefined ? {} : { demand: demand.amount }),
        ...(demand.source === undefined ? {} : { source: { ...demand.source } }),
      }));

      let status: RetryQuotaCarryoverBurstResult['status'] = 'fits';
      if (isolatedShortfall > 0) {
        status = 'exceeds-isolated';
        sawIsolatedShortfall = true;
      } else if (carriedShortfall > 0) {
        status = 'exceeds-carryover';
        if (firstCarryoverShortfall === undefined) {
          firstCarryoverShortfall = {
            at,
            burstIds,
            demandTokens,
            carriedAvailableTokens,
            isolatedAvailableTokens,
            shortfall: carriedShortfall,
            operations,
          };
        }
      }

      bursts.push({
        at,
        burstIds,
        status,
        demandTokens,
        carriedAvailableTokens,
        isolatedAvailableTokens,
        carriedShortfall,
        isolatedShortfall,
        refillLostAtCapacity: carriedRefill.lostAtCapacity,
        ...(carriedRefill.lostTokens === undefined
          ? {}
          : { refillLostTokens: carriedRefill.lostTokens }),
        endingBalance,
        operations,
      });

      carriedBalance = endingBalance;
      prevTick = currTick;
    }

    const bucketStatus: RetryQuotaCarryoverBucketCheck['status'] =
      firstCarryoverShortfall !== undefined
        ? 'exceeds-carryover'
        : sawIsolatedShortfall
          ? 'exceeds-isolated'
          : 'fits';

    return {
      ...base,
      status: bucketStatus,
      endingBalance: carriedBalance,
      ...(firstCarryoverShortfall === undefined ? {} : { firstCarryoverShortfall }),
      bursts,
    };
  });

  return {
    validatorVersion: RETRY_QUOTA_CARRYOVER_VERSION,
    checks,
  };
}
