/** Static worst-case retry token quota check for caller-normalized quota records. */
export const RETRY_WEIGHTED_QUOTA_FIT_VERSION = '1.0.0';
const LIMIT = 1000;

export interface RetryWeightedQuotaSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface RetryWeightedQuotaGroup {
  readonly id: string;
  readonly window: string;
  /** Fixed token capacity available for additional attempts in this window. */
  readonly tokenAllowance: number;
  readonly memberOperationIds: readonly string[];
}

export interface RetryWeightedQuotaOperation {
  readonly id: string;
  readonly source: RetryWeightedQuotaSource;
  readonly quotaGroup: string;
  readonly window: string;
  /** Maximum number of original calls in the quota window. */
  readonly maxOriginalCalls?: number;
  /** Total attempts per original call, including the initial attempt. */
  readonly totalAttempts?: number;
  /** Token cost for each additional attempt, in attempt order. */
  readonly additionalAttemptTokenCosts?: readonly number[];
}

export interface RetryWeightedQuotaInput {
  readonly groups: readonly RetryWeightedQuotaGroup[];
  readonly operations: readonly RetryWeightedQuotaOperation[];
}

export interface RetryWeightedQuotaOperationResult {
  readonly id: string;
  readonly source: RetryWeightedQuotaSource;
  readonly maxOriginalCalls?: number;
  readonly totalAttempts?: number;
  readonly additionalAttempts?: number;
  readonly additionalAttemptTokenCosts?: readonly number[];
  readonly additionalTokens?: number;
}

export interface RetryWeightedQuotaCheck {
  readonly groupId: string;
  readonly window: string;
  readonly status: 'fits' | 'exceeds' | 'unknown';
  readonly tokenAllowance: number;
  readonly additionalAttempts?: number;
  readonly additionalTokens?: number;
  readonly excessTokens?: number;
  readonly reason?:
    'missing-evidence' | 'membership-mismatch' | 'incompatible-window' | 'unsafe-arithmetic';
  readonly operations: readonly RetryWeightedQuotaOperationResult[];
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_WEIGHTED_QUOTA_FIT_VERSION;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function validSource(value: unknown): value is RetryWeightedQuotaSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as RetryWeightedQuotaSource;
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

function nonnegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function validateInput(input: unknown): asserts input is RetryWeightedQuotaInput {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid normalized input');
  const { groups, operations } = input as RetryWeightedQuotaInput;
  if (
    !Array.isArray(groups) ||
    !Array.isArray(operations) ||
    groups.length > LIMIT ||
    operations.length > LIMIT
  )
    throw new Error('invalid normalized input');
  const groupIds = new Set<string>();
  for (const group of groups) {
    if (
      !group ||
      typeof group !== 'object' ||
      Array.isArray(group) ||
      !identifier(group.id) ||
      !identifier(group.window) ||
      !nonnegativeSafeInteger(group.tokenAllowance) ||
      !Array.isArray(group.memberOperationIds) ||
      group.memberOperationIds.length > LIMIT ||
      (group.memberOperationIds as unknown[]).some((id: unknown) => !identifier(id)) ||
      groupIds.has(group.id)
    )
      throw new Error('invalid normalized input');
    if (new Set(group.memberOperationIds).size !== group.memberOperationIds.length)
      throw new Error('invalid normalized input');
    groupIds.add(group.id);
  }
  const operationIds = new Set<string>();
  for (const operation of operations) {
    if (
      !operation ||
      typeof operation !== 'object' ||
      Array.isArray(operation) ||
      !identifier(operation.id) ||
      !identifier(operation.quotaGroup) ||
      !identifier(operation.window) ||
      !validSource(operation.source) ||
      operationIds.has(operation.id) ||
      (operation.maxOriginalCalls !== undefined &&
        !nonnegativeSafeInteger(operation.maxOriginalCalls)) ||
      (operation.totalAttempts !== undefined &&
        (!Number.isSafeInteger(operation.totalAttempts) || operation.totalAttempts < 1)) ||
      (operation.additionalAttemptTokenCosts !== undefined &&
        (!Array.isArray(operation.additionalAttemptTokenCosts) ||
          operation.additionalAttemptTokenCosts.length > LIMIT ||
          operation.additionalAttemptTokenCosts.some(
            (cost: unknown) => !nonnegativeSafeInteger(cost),
          )))
    )
      throw new Error('invalid normalized input');
    operationIds.add(operation.id);
  }
}

/** The caller binds normalized group, window, call bounds, costs and source identities to a reviewed snapshot. */
export function assessRetryWeightedQuotaFit(input: RetryWeightedQuotaInput): {
  readonly validatorVersion: typeof RETRY_WEIGHTED_QUOTA_FIT_VERSION;
  readonly checks: readonly RetryWeightedQuotaCheck[];
} {
  validateInput(input);
  const hasUnknownGroup = input.operations.some(
    (operation) => !input.groups.some((group) => group.id === operation.quotaGroup),
  );
  const checks = input.groups.map((group): RetryWeightedQuotaCheck => {
    const members = input.operations
      .filter((operation) => group.memberOperationIds.includes(operation.id))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const assigned = input.operations.filter((operation) => operation.quotaGroup === group.id);
    const base = {
      groupId: group.id,
      window: group.window,
      tokenAllowance: group.tokenAllowance,
      evidenceLevel: 'static_tool' as const,
      validatorVersion: RETRY_WEIGHTED_QUOTA_FIT_VERSION as typeof RETRY_WEIGHTED_QUOTA_FIT_VERSION,
    };
    const operationResults = members.map((operation): RetryWeightedQuotaOperationResult => {
      const additionalAttempts =
        operation.maxOriginalCalls !== undefined && operation.totalAttempts !== undefined
          ? operation.maxOriginalCalls * (operation.totalAttempts - 1)
          : undefined;
      const costs = operation.additionalAttemptTokenCosts;
      const additionalTokens =
        additionalAttempts !== undefined &&
        costs !== undefined &&
        costs.length === operation.totalAttempts! - 1 &&
        Number.isSafeInteger(additionalAttempts)
          ? costs.reduce((sum, cost) => sum + operation.maxOriginalCalls! * cost, 0)
          : undefined;
      return {
        id: operation.id,
        source: { ...operation.source },
        ...(operation.maxOriginalCalls === undefined
          ? {}
          : { maxOriginalCalls: operation.maxOriginalCalls }),
        ...(operation.totalAttempts === undefined
          ? {}
          : { totalAttempts: operation.totalAttempts }),
        ...(additionalAttempts === undefined || !Number.isSafeInteger(additionalAttempts)
          ? {}
          : { additionalAttempts }),
        ...(costs === undefined ? {} : { additionalAttemptTokenCosts: [...costs] }),
        ...(additionalTokens === undefined || !Number.isSafeInteger(additionalTokens)
          ? {}
          : { additionalTokens }),
      };
    });
    const mismatch =
      hasUnknownGroup ||
      members.length !== group.memberOperationIds.length ||
      assigned.length !== group.memberOperationIds.length ||
      members.some((operation) => operation.quotaGroup !== group.id);
    if (mismatch)
      return {
        ...base,
        status: 'unknown',
        reason: 'membership-mismatch',
        operations: operationResults,
      };
    if (members.some((operation) => operation.window !== group.window))
      return {
        ...base,
        status: 'unknown',
        reason: 'incompatible-window',
        operations: operationResults,
      };
    if (
      members.some(
        (operation) =>
          operation.maxOriginalCalls === undefined ||
          operation.totalAttempts === undefined ||
          operation.additionalAttemptTokenCosts === undefined ||
          operation.additionalAttemptTokenCosts.length !== operation.totalAttempts - 1,
      )
    )
      return {
        ...base,
        status: 'unknown',
        reason: 'missing-evidence',
        operations: operationResults,
      };

    let additionalAttempts = 0;
    let additionalTokens = 0;
    for (const operation of members) {
      const retries = operation.totalAttempts! - 1;
      const attemptProduct = operation.maxOriginalCalls! * retries;
      const attemptSum = additionalAttempts + attemptProduct;
      if (!Number.isSafeInteger(attemptProduct) || !Number.isSafeInteger(attemptSum))
        return {
          ...base,
          status: 'unknown',
          reason: 'unsafe-arithmetic',
          operations: operationResults,
        };
      additionalAttempts = attemptSum;
      for (const cost of operation.additionalAttemptTokenCosts!) {
        const product = operation.maxOriginalCalls! * cost;
        const sum = additionalTokens + product;
        if (!Number.isSafeInteger(product) || !Number.isSafeInteger(sum))
          return {
            ...base,
            status: 'unknown',
            reason: 'unsafe-arithmetic',
            operations: operationResults,
          };
        additionalTokens = sum;
      }
    }
    const exceeds = additionalTokens > group.tokenAllowance;
    return {
      ...base,
      status: exceeds ? 'exceeds' : 'fits',
      additionalAttempts,
      additionalTokens,
      excessTokens: exceeds ? additionalTokens - group.tokenAllowance : 0,
      operations: operationResults,
    };
  });
  return { validatorVersion: RETRY_WEIGHTED_QUOTA_FIT_VERSION, checks };
}
