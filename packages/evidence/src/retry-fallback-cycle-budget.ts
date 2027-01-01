/** Static attempt ceiling for one error in a caller-normalized fallback policy. */
export const RETRY_FALLBACK_CYCLE_BUDGET_VERSION = '1.0.0';
const MAX_ROUTES = 1000;

export interface RetryFallbackRoute {
  readonly handlerId: string;
  readonly errorClass: string;
  /** Includes the initial attempt on each visit, including revisits. */
  readonly attemptsPerVisit: number;
  /** Only null establishes an explicit exit. */
  readonly nextHandlerId: string | null;
}

export interface RetryFallbackCycleBudgetInput {
  readonly startHandlerId: string;
  readonly errorClass: string;
  readonly maxTransitions: number;
  readonly attemptBudget: number;
  readonly routes: readonly RetryFallbackRoute[];
}

export type RetryFallbackCycleBudgetResult = {
  readonly validatorVersion: typeof RETRY_FALLBACK_CYCLE_BUDGET_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly startHandlerId: string;
  readonly errorClass: string;
  readonly attemptBudget: number;
  readonly transitionsUsed: number;
  readonly witness: {
    readonly path: readonly string[];
    /** Zero-based start of the suffix repeated after the first pass. */
    readonly repeatFrom: number | null;
  };
} & (
  | {
      readonly status: 'fits' | 'exceeds';
      readonly reason: 'terminal' | 'transition-limit';
      readonly maxTotalAttempts: number;
    }
  | {
      readonly status: 'unknown';
      readonly reason: 'missing-route';
      readonly missingHandlerId: string;
      readonly maxTotalAttempts: null;
    }
  | {
      readonly status: 'unknown';
      readonly reason: 'unsafe-arithmetic';
      readonly maxTotalAttempts: null;
    }
);

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function indexRoutes(input: RetryFallbackCycleBudgetInput): Map<string, RetryFallbackRoute> {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !identifier(input.startHandlerId) ||
    !identifier(input.errorClass) ||
    !Number.isSafeInteger(input.maxTransitions) ||
    input.maxTransitions < 0 ||
    !Number.isSafeInteger(input.attemptBudget) ||
    input.attemptBudget < 0 ||
    !Array.isArray(input.routes) ||
    input.routes.length > MAX_ROUTES
  )
    throw new Error('invalid normalized input');

  const selected = new Map<string, RetryFallbackRoute>();
  const seen = new Set<string>();
  for (const route of input.routes) {
    if (
      !route ||
      typeof route !== 'object' ||
      Array.isArray(route) ||
      !identifier(route.handlerId) ||
      !identifier(route.errorClass) ||
      !Number.isSafeInteger(route.attemptsPerVisit) ||
      route.attemptsPerVisit < 1 ||
      (route.nextHandlerId !== null && !identifier(route.nextHandlerId))
    )
      throw new Error('invalid normalized input');

    const key = JSON.stringify([route.handlerId, route.errorClass]);
    if (seen.has(key)) throw new Error('invalid normalized input');
    seen.add(key);
    if (route.errorClass === input.errorClass) selected.set(route.handlerId, route);
  }
  return selected;
}

/** Evaluate declarations only. The comparison budget never truncates the route. */
export function assessRetryFallbackCycleBudget(
  input: RetryFallbackCycleBudgetInput,
): RetryFallbackCycleBudgetResult {
  const routes = indexRoutes(input);
  const { startHandlerId, errorClass, attemptBudget, maxTransitions } = input;
  const evidence = {
    validatorVersion: RETRY_FALLBACK_CYCLE_BUDGET_VERSION,
    evidenceLevel: 'static_tool',
    startHandlerId,
    errorClass,
    attemptBudget,
  } as const;
  const path: string[] = [];
  const positions = new Map<string, number>();
  // sums[i] covers the first i visits, so differences price any part of the cycle.
  const sums = [0n];
  let current = startHandlerId;
  let transitionsUsed = 0;
  let repeatFrom: number | null = null;
  let reason: 'terminal' | 'transition-limit' = 'transition-limit';
  let total = 0n;
  while (true) {
    const start = positions.get(current);
    if (start !== undefined) {
      repeatFrom = start;
      const length = BigInt(path.length - start);
      const remainingVisits = BigInt(maxTransitions - transitionsUsed) + 1n;
      const laps = remainingVisits / length;
      const tail = Number(remainingVisits % length);
      const beforeCycle = sums[start]!;
      total += laps * (total - beforeCycle) + (sums[start + tail]! - beforeCycle);
      transitionsUsed = maxTransitions;
      break;
    }

    const route = routes.get(current);
    if (!route) {
      return {
        ...evidence,
        status: 'unknown',
        reason: 'missing-route',
        missingHandlerId: current,
        maxTotalAttempts: null,
        transitionsUsed,
        witness: { path, repeatFrom },
      };
    }
    positions.set(current, path.length);
    path.push(current);
    total += BigInt(route.attemptsPerVisit);
    sums.push(total);
    if (route.nextHandlerId === null) {
      reason = 'terminal';
      break;
    }
    if (transitionsUsed === maxTransitions) break;
    transitionsUsed++;
    current = route.nextHandlerId;
  }

  const result = { ...evidence, transitionsUsed, witness: { path, repeatFrom } };
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) {
    return { ...result, status: 'unknown', reason: 'unsafe-arithmetic', maxTotalAttempts: null };
  }
  const maxTotalAttempts = Number(total);
  return {
    ...result,
    status: maxTotalAttempts <= attemptBudget ? 'fits' : 'exceeds',
    reason,
    maxTotalAttempts,
  };
}
