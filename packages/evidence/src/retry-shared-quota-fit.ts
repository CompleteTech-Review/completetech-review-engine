/** Static worst-case retry capacity check for caller-normalized quota records. */
export const RETRY_SHARED_QUOTA_FIT_VERSION = '1.0.0';
const LIMIT = 1000;

export interface RetrySharedQuotaSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface RetrySharedQuotaGroup {
  readonly id: string;
  readonly window: string;
  readonly retryAllowance: number;
  readonly memberOperationIds: readonly string[];
}

export interface RetrySharedQuotaOperation {
  readonly id: string;
  readonly source: RetrySharedQuotaSource;
  readonly quotaGroup: string;
  readonly window: string;
  /** Maximum number of original calls in the quota window. */
  readonly maxOriginalCalls?: number;
  /** Total attempts per original call, including the initial attempt. */
  readonly totalAttempts?: number;
}

export interface RetrySharedQuotaInput {
  readonly groups: readonly RetrySharedQuotaGroup[];
  readonly operations: readonly RetrySharedQuotaOperation[];
}

export interface RetrySharedQuotaOperationResult {
  readonly id: string;
  readonly source: RetrySharedQuotaSource;
  readonly maxOriginalCalls?: number;
  readonly totalAttempts?: number;
  readonly additionalAttempts?: number;
}

export interface RetrySharedQuotaCheck {
  readonly groupId: string;
  readonly window: string;
  readonly status: 'fits' | 'exceeds' | 'unknown';
  readonly retryAllowance: number;
  readonly additionalAttempts?: number;
  readonly excessAttempts?: number;
  readonly reason?:
    'missing-evidence' | 'membership-mismatch' | 'incompatible-window' | 'unsafe-arithmetic';
  readonly operations: readonly RetrySharedQuotaOperationResult[];
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_SHARED_QUOTA_FIT_VERSION;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function validSource(value: unknown): value is RetrySharedQuotaSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as RetrySharedQuotaSource;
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

function validateInput(input: unknown): asserts input is RetrySharedQuotaInput {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid normalized input');
  const { groups, operations } = input as RetrySharedQuotaInput;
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
      !nonnegativeSafeInteger(group.retryAllowance) ||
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
        (!Number.isSafeInteger(operation.totalAttempts) || operation.totalAttempts < 1))
    )
      throw new Error('invalid normalized input');
    operationIds.add(operation.id);
  }
}

/** The caller binds normalized group, window, call bounds and source identities to a reviewed snapshot. */
export function assessRetrySharedQuotaFit(input: RetrySharedQuotaInput): {
  readonly validatorVersion: typeof RETRY_SHARED_QUOTA_FIT_VERSION;
  readonly checks: readonly RetrySharedQuotaCheck[];
} {
  validateInput(input);
  const hasUnknownGroup = input.operations.some(
    (operation) => !input.groups.some((group) => group.id === operation.quotaGroup),
  );
  const checks = input.groups.map((group): RetrySharedQuotaCheck => {
    const members = input.operations.filter((operation) =>
      group.memberOperationIds.includes(operation.id),
    );
    const assigned = input.operations.filter((operation) => operation.quotaGroup === group.id);
    const base = {
      groupId: group.id,
      window: group.window,
      retryAllowance: group.retryAllowance,
      evidenceLevel: 'static_tool' as const,
      validatorVersion: RETRY_SHARED_QUOTA_FIT_VERSION as typeof RETRY_SHARED_QUOTA_FIT_VERSION,
    };
    const operationResults = members.map((operation): RetrySharedQuotaOperationResult => ({
      id: operation.id,
      source: { ...operation.source },
      ...(operation.maxOriginalCalls === undefined
        ? {}
        : { maxOriginalCalls: operation.maxOriginalCalls }),
      ...(operation.totalAttempts === undefined ? {} : { totalAttempts: operation.totalAttempts }),
      ...(operation.maxOriginalCalls !== undefined &&
      operation.totalAttempts !== undefined &&
      Number.isSafeInteger(operation.maxOriginalCalls * (operation.totalAttempts - 1))
        ? { additionalAttempts: operation.maxOriginalCalls * (operation.totalAttempts - 1) }
        : {}),
    }));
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
          operation.maxOriginalCalls === undefined || operation.totalAttempts === undefined,
      )
    )
      return {
        ...base,
        status: 'unknown',
        reason: 'missing-evidence',
        operations: operationResults,
      };
    let additionalAttempts = 0;
    for (const operation of members) {
      const product = operation.maxOriginalCalls! * (operation.totalAttempts! - 1);
      const sum = additionalAttempts + product;
      if (!Number.isSafeInteger(product) || !Number.isSafeInteger(sum))
        return {
          ...base,
          status: 'unknown',
          reason: 'unsafe-arithmetic',
          operations: operationResults,
        };
      additionalAttempts = sum;
    }
    const exceeds = additionalAttempts > group.retryAllowance;
    return {
      ...base,
      status: exceeds ? 'exceeds' : 'fits',
      additionalAttempts,
      excessAttempts: exceeds ? additionalAttempts - group.retryAllowance : 0,
      operations: operationResults,
    };
  });
  return { validatorVersion: RETRY_SHARED_QUOTA_FIT_VERSION, checks };
}
