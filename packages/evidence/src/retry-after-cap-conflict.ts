import {
  assessRetryAfterBudgets,
  type RetryAfterBudgetInput,
  type RetryAfterSource,
} from './retry-after-budget.js';

export const RETRY_AFTER_CAP_CONFLICT_VERSION = '1.0.0';
const LIMIT = 1000;

export type RetryAfterCapOperation = 'backoff' | 'minimum' | 'maximum' | 'cap';

export interface RetryAfterCapConflictInput extends RetryAfterBudgetInput {
  readonly minimumSource?: RetryAfterSource;
  readonly capSource?: RetryAfterSource;
  readonly delayUnit?: string;
  readonly maxDelayMs?: number;
  readonly operationOrder?: readonly RetryAfterCapOperation[];
  /** A policy may stop when the cap would shorten the caller's required wait. */
  readonly onExcessiveWait?: 'shorten' | 'stop';
}

export type RetryAfterCapConflictStatus = 'safe' | 'conflict' | 'stopped' | 'exhausted' | 'unknown';
export type RetryAfterCapConflictReason =
  | 'attempts-exhausted'
  | 'missing-evidence'
  | 'ambiguous-order'
  | 'unsupported-unit'
  | 'unsafe-arithmetic';

export interface RetryAfterCapConflictCheck {
  readonly status: RetryAfterCapConflictStatus;
  readonly source?: RetryAfterSource;
  readonly minimumSource?: RetryAfterSource;
  readonly capSource?: RetryAfterSource;
  readonly requiredDelayMs?: number;
  readonly capDelayMs?: number;
  readonly effectiveDelayMs?: number;
  readonly shortfallMs?: number;
  readonly capAppliedAfterMaximum?: boolean;
  readonly reason?: RetryAfterCapConflictReason;
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_AFTER_CAP_CONFLICT_VERSION;
}

function validSource(value: unknown): value is RetryAfterSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as RetryAfterSource;
  return (
    typeof source.repository === 'string' &&
    /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(source.repository) &&
    typeof source.revision === 'string' &&
    /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(source.revision) &&
    typeof source.path === 'string' &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0
  );
}

function validOrder(value: unknown): value is readonly RetryAfterCapOperation[] {
  return (
    Array.isArray(value) &&
    value.length === 4 &&
    new Set(value).size === 4 &&
    value.every((item) => ['backoff', 'minimum', 'maximum', 'cap'].includes(item))
  );
}

/** Checks whether explicit operation ordering lets a configured cap violate a caller minimum. */
export function assessRetryAfterCapConflicts(inputs: readonly RetryAfterCapConflictInput[]): {
  readonly validatorVersion: typeof RETRY_AFTER_CAP_CONFLICT_VERSION;
  readonly checks: readonly RetryAfterCapConflictCheck[];
} {
  if (!Array.isArray(inputs) || inputs.length > LIMIT) throw new Error('invalid normalized input');
  const checks: RetryAfterCapConflictCheck[] = [];
  for (const input of inputs) {
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw new Error('invalid normalized input');
    for (const source of [input.source, input.minimumSource, input.capSource]) {
      if (source !== undefined && !validSource(source)) throw new Error('invalid normalized input');
    }
    const base = {
      ...(input.source ? { source: { ...input.source } } : {}),
      ...(input.minimumSource ? { minimumSource: { ...input.minimumSource } } : {}),
      ...(input.capSource ? { capSource: { ...input.capSource } } : {}),
      evidenceLevel: 'static_tool' as const,
      validatorVersion: RETRY_AFTER_CAP_CONFLICT_VERSION as typeof RETRY_AFTER_CAP_CONFLICT_VERSION,
    };
    const unknown = (reason: RetryAfterCapConflictReason = 'missing-evidence') =>
      checks.push({ ...base, status: 'unknown', reason });

    // Reuse the existing attempt-limit projection; exhausted retries have no next wait to cap.
    if (
      input.source &&
      Number.isSafeInteger(input.attemptsUsed) &&
      Number.isSafeInteger(input.totalAttempts) &&
      (input.attemptsUsed as number) >= (input.totalAttempts as number) &&
      (input.totalAttempts as number) > 0
    ) {
      checks.push({ ...base, status: 'exhausted', reason: 'attempts-exhausted' });
      continue;
    }
    if (
      !input.source ||
      !input.minimumSource ||
      !input.capSource ||
      input.delayUnit === undefined ||
      !input.operationOrder ||
      !['shorten', 'stop'].includes(input.onExcessiveWait ?? '')
    ) {
      unknown();
      continue;
    }
    if (input.delayUnit !== 'ms') {
      unknown('unsupported-unit');
      continue;
    }
    if (!validOrder(input.operationOrder)) {
      unknown('ambiguous-order');
      continue;
    }
    const budgetInput: RetryAfterBudgetInput = input;
    const budget = assessRetryAfterBudgets([budgetInput]).checks[0];
    if (!budget || budget.status === 'unknown') {
      unknown(budget?.reason === 'unsafe-arithmetic' ? 'unsafe-arithmetic' : 'missing-evidence');
      continue;
    }
    if (budget.status === 'exhausted') {
      checks.push({ ...base, status: 'exhausted', reason: 'attempts-exhausted' });
      continue;
    }
    const requiredDelayMs = budget.requiredDelayMs!;
    const capDelayMs = input.maxDelayMs;
    if (!Number.isSafeInteger(capDelayMs) || (capDelayMs as number) < 0) {
      unknown();
      continue;
    }
    const capAppliedAfterMaximum =
      input.operationOrder.indexOf('cap') > input.operationOrder.indexOf('maximum');
    const effectiveDelayMs = capAppliedAfterMaximum
      ? Math.min(requiredDelayMs, capDelayMs as number)
      : Math.max(input.minRetryDelayMs!, Math.min(input.backoffDelayMs!, capDelayMs as number));
    // The conflict is specifically a breach of the caller minimum; a capped local
    // backoff may be shorter than the uncapped backoff without violating that minimum.
    const shortfallMs = Math.max(0, input.minRetryDelayMs! - effectiveDelayMs);
    const status: RetryAfterCapConflictStatus =
      shortfallMs === 0 ? 'safe' : input.onExcessiveWait === 'stop' ? 'stopped' : 'conflict';
    checks.push({
      ...base,
      status,
      requiredDelayMs,
      capDelayMs: capDelayMs as number,
      ...(status === 'stopped' ? {} : { effectiveDelayMs }),
      shortfallMs,
      capAppliedAfterMaximum,
    });
  }
  return { validatorVersion: RETRY_AFTER_CAP_CONFLICT_VERSION, checks };
}
