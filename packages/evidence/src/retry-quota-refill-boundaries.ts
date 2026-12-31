/** Static replay of one caller-normalized retry quota bucket. */
export const RETRY_QUOTA_REFILL_BOUNDARIES_VERSION = '1.0.0';
const LIMIT = 1000;

export interface RetryQuotaRefillSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface RetryQuotaRefillObservation {
  readonly at: number;
  readonly amount?: number;
  readonly source?: RetryQuotaRefillSource;
  /** Required when a demand occurs at the same timestamp. */
  readonly demandOrder?: 'before' | 'after';
}

export interface RetryQuotaDemand {
  readonly operationId: string;
  readonly at: number;
  readonly amount?: number;
  readonly source?: RetryQuotaRefillSource;
}

export interface RetryQuotaRefillBoundaryInput {
  readonly initialBalance?: number;
  readonly maximumBalance?: number;
  /** Refill observations must be supplied in chronological order. */
  readonly refills: readonly RetryQuotaRefillObservation[];
  readonly demands: readonly RetryQuotaDemand[];
}

export interface RetryQuotaRefillBoundaryCheck {
  readonly status: 'fits' | 'exceeds' | 'unknown';
  readonly firstDeficitAt?: number;
  readonly deficit?: number;
  readonly endingBalance?: number;
  readonly reason?: 'missing-evidence' | 'ambiguous-timestamp' | 'unsafe-arithmetic';
  readonly operations: readonly {
    readonly operationId: string;
    readonly demand?: number;
    readonly source?: RetryQuotaRefillSource;
  }[];
  readonly refills: readonly {
    readonly at: number;
    readonly amount?: number;
    readonly source?: RetryQuotaRefillSource;
  }[];
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_QUOTA_REFILL_BOUNDARIES_VERSION;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function sourceIsValid(value: unknown): value is RetryQuotaRefillSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as RetryQuotaRefillSource;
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

function validateInput(input: unknown): asserts input is RetryQuotaRefillBoundaryInput {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid normalized input');
  const candidate = input as RetryQuotaRefillBoundaryInput;
  if (
    !Array.isArray(candidate.refills) ||
    !Array.isArray(candidate.demands) ||
    candidate.refills.length > LIMIT ||
    candidate.demands.length > LIMIT ||
    (candidate.initialBalance !== undefined && !count(candidate.initialBalance)) ||
    (candidate.maximumBalance !== undefined && !count(candidate.maximumBalance))
  )
    throw new Error('invalid normalized input');
  for (const refill of candidate.refills) {
    if (
      !refill ||
      typeof refill !== 'object' ||
      Array.isArray(refill) ||
      !count(refill.at) ||
      (refill.amount !== undefined && !count(refill.amount)) ||
      (refill.source !== undefined && !sourceIsValid(refill.source)) ||
      (refill.demandOrder !== undefined &&
        refill.demandOrder !== 'before' &&
        refill.demandOrder !== 'after')
    )
      throw new Error('invalid normalized input');
  }
  for (const demand of candidate.demands) {
    if (
      !demand ||
      typeof demand !== 'object' ||
      Array.isArray(demand) ||
      !identifier(demand.operationId) ||
      !count(demand.at) ||
      (demand.amount !== undefined && !count(demand.amount)) ||
      (demand.source !== undefined && !sourceIsValid(demand.source))
    )
      throw new Error('invalid normalized input');
  }
  if (
    candidate.refills.some(
      (refill, index) => index > 0 && refill.at < candidate.refills[index - 1]!.at,
    )
  )
    throw new Error('invalid normalized input');
  if (
    new Set(candidate.demands.map((demand) => demand.operationId)).size !== candidate.demands.length
  )
    throw new Error('invalid normalized input');
}

/** The caller binds balances, ordered observations, demands and sources to one reviewed revision. */
export function assessRetryQuotaRefillBoundaries(input: RetryQuotaRefillBoundaryInput): {
  readonly validatorVersion: typeof RETRY_QUOTA_REFILL_BOUNDARIES_VERSION;
  readonly check: RetryQuotaRefillBoundaryCheck;
} {
  validateInput(input);
  const sortedDemands = [...input.demands].sort(
    (a, b) => a.at - b.at || a.operationId.localeCompare(b.operationId),
  );
  const operations = sortedDemands.map((demand) => ({
    operationId: demand.operationId,
    ...(demand.amount === undefined ? {} : { demand: demand.amount }),
    ...(demand.source === undefined ? {} : { source: { ...demand.source } }),
  }));
  const refills = input.refills.map((refill) => ({
    at: refill.at,
    ...(refill.amount === undefined ? {} : { amount: refill.amount }),
    ...(refill.source === undefined ? {} : { source: { ...refill.source } }),
  }));
  const base = {
    operations,
    refills,
    evidenceLevel: 'static_tool' as const,
    validatorVersion:
      RETRY_QUOTA_REFILL_BOUNDARIES_VERSION as typeof RETRY_QUOTA_REFILL_BOUNDARIES_VERSION,
  };
  const unknown = (reason: NonNullable<RetryQuotaRefillBoundaryCheck['reason']>) => ({
    validatorVersion:
      RETRY_QUOTA_REFILL_BOUNDARIES_VERSION as typeof RETRY_QUOTA_REFILL_BOUNDARIES_VERSION,
    check: { ...base, status: 'unknown' as const, reason },
  });
  if (
    input.initialBalance === undefined ||
    input.maximumBalance === undefined ||
    input.demands.some((demand) => demand.amount === undefined || demand.source === undefined) ||
    input.refills.some((refill) => refill.amount === undefined || refill.source === undefined)
  )
    return unknown('missing-evidence');
  if (input.initialBalance > input.maximumBalance) return unknown('missing-evidence');

  let balance = input.initialBalance;
  let demandIndex = 0;
  let refillIndex = 0;
  while (demandIndex < operations.length || refillIndex < input.refills.length) {
    const demandAt = sortedDemands[demandIndex]?.at;
    const refillAt = input.refills[refillIndex]?.at;
    const at =
      demandAt === undefined
        ? refillAt!
        : refillAt === undefined
          ? demandAt
          : Math.min(demandAt, refillAt);
    const sameTimeDemands = sortedDemands.filter((demand) => demand.at === at);
    const sameTimeRefills: RetryQuotaRefillObservation[] = [];
    while (input.refills[refillIndex]?.at === at)
      sameTimeRefills.push(input.refills[refillIndex++]!);
    if (sameTimeDemands.length && sameTimeRefills.length) {
      const orders = new Set(sameTimeRefills.map((refill) => refill.demandOrder));
      if (orders.has(undefined) || orders.size !== 1) return unknown('ambiguous-timestamp');
    }
    const applyRefills = () => {
      for (const refill of sameTimeRefills) {
        const sum = balance + refill.amount!;
        if (!Number.isSafeInteger(sum)) return false;
        balance = Math.min(input.maximumBalance!, sum);
      }
      return true;
    };
    if (
      sameTimeRefills.length &&
      (!sameTimeDemands.length || sameTimeRefills[0]!.demandOrder === 'before')
    ) {
      if (!applyRefills()) return unknown('unsafe-arithmetic');
    }
    let totalDemand = 0;
    for (const demand of sameTimeDemands) {
      totalDemand += demand.amount!;
      if (!Number.isSafeInteger(totalDemand)) return unknown('unsafe-arithmetic');
    }
    if (totalDemand > balance) {
      return {
        validatorVersion:
          RETRY_QUOTA_REFILL_BOUNDARIES_VERSION as typeof RETRY_QUOTA_REFILL_BOUNDARIES_VERSION,
        check: { ...base, status: 'exceeds', firstDeficitAt: at, deficit: totalDemand - balance },
      };
    }
    balance -= totalDemand;
    demandIndex += sameTimeDemands.length;
    if (
      sameTimeRefills.length &&
      sameTimeDemands.length &&
      sameTimeRefills[0]!.demandOrder === 'after'
    ) {
      if (!applyRefills()) return unknown('unsafe-arithmetic');
    }
  }
  return {
    validatorVersion:
      RETRY_QUOTA_REFILL_BOUNDARIES_VERSION as typeof RETRY_QUOTA_REFILL_BOUNDARIES_VERSION,
    check: { ...base, status: 'fits', endingBalance: balance },
  };
}
