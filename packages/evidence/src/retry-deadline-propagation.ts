/** Offline evidence check for nested retry deadlines along an explicitly identified call path. */
export const RETRY_DEADLINE_PROPAGATION_VERSION = '1.0.0';
const LIMIT = 1_000;
const ID = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;

export interface RetryDeadlinePropagationAttempt {
  readonly callPathId: string;
  readonly parentScopeId: string;
  readonly attempt: number;
  readonly parentDeadlineOrigin?: string;
  readonly parentDeadlineMs?: number;
  readonly elapsedFromParentMs?: number;
  readonly childDeadlineOrigin?: string;
  readonly childLimitMs?: number;
  /** Enforced nested cap, when present. The smaller child limit wins. */
  readonly enforcedChildCapMs?: number;
}

export interface RetryDeadlinePropagationInput {
  readonly attempts: readonly RetryDeadlinePropagationAttempt[];
}

export interface RetryDeadlinePropagationFinding {
  readonly status: 'configuration-risk' | 'unknown';
  readonly callPathId: string;
  readonly parentScopeId: string;
  readonly attempt?: number;
  readonly parentDeadlineOrigin?: string;
  readonly childDeadlineOrigin?: string;
  readonly parentDeadlineMs?: number;
  readonly elapsedFromParentMs?: number;
  readonly effectiveChildLimitMs?: number;
  readonly effectiveDeadlineMs?: number;
  readonly overrunMs?: number;
  readonly observedTimeout: false;
  readonly reason?: 'missing-evidence' | 'unsafe-arithmetic';
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function duration(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && ID.test(value);
}

/** Static configuration evidence only; this function does not execute retries or observe timeouts. */
export function analyzeRetryDeadlinePropagation(input: RetryDeadlinePropagationInput): {
  readonly version: typeof RETRY_DEADLINE_PROPAGATION_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly findings: readonly RetryDeadlinePropagationFinding[];
} {
  if (!object(input) || !Array.isArray(input.attempts) || input.attempts.length > LIMIT)
    return invalid();
  const attempts: RetryDeadlinePropagationAttempt[] = [];
  const seen = new Set<string>();
  for (const raw of input.attempts) {
    if (!object(raw) || !validId(raw.callPathId) || !validId(raw.parentScopeId)) return invalid();
    if (
      raw.attempt !== undefined &&
      (!Number.isSafeInteger(raw.attempt) || (raw.attempt as number) < 1)
    )
      return invalid();
    for (const key of ['parentDeadlineOrigin', 'childDeadlineOrigin'] as const)
      if (raw[key] !== undefined && !validId(raw[key])) return invalid();
    for (const key of [
      'parentDeadlineMs',
      'elapsedFromParentMs',
      'childLimitMs',
      'enforcedChildCapMs',
    ] as const)
      if (raw[key] !== undefined && !duration(raw[key])) return invalid();
    const identity = JSON.stringify([raw.callPathId, raw.parentScopeId, raw.attempt]);
    if (seen.has(identity)) return invalid();
    seen.add(identity);
    attempts.push(raw as unknown as RetryDeadlinePropagationAttempt);
  }

  const groups = new Map<string, RetryDeadlinePropagationAttempt[]>();
  for (const item of attempts) {
    const key = JSON.stringify([item.callPathId, item.parentScopeId]);
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  const findings: RetryDeadlinePropagationFinding[] = [];
  for (const group of groups.values()) {
    group.sort((a, b) => (a.attempt ?? 0) - (b.attempt ?? 0));
    for (const item of group) {
      const base = {
        callPathId: item.callPathId,
        parentScopeId: item.parentScopeId,
        ...(item.attempt !== undefined ? { attempt: item.attempt } : {}),
        ...(item.parentDeadlineOrigin !== undefined
          ? { parentDeadlineOrigin: item.parentDeadlineOrigin }
          : {}),
        ...(item.childDeadlineOrigin !== undefined
          ? { childDeadlineOrigin: item.childDeadlineOrigin }
          : {}),
        observedTimeout: false as const,
      };
      if (
        item.parentDeadlineOrigin === undefined ||
        item.childDeadlineOrigin === undefined ||
        item.parentDeadlineMs === undefined ||
        item.elapsedFromParentMs === undefined ||
        item.childLimitMs === undefined
      ) {
        findings.push({ ...base, status: 'unknown', reason: 'missing-evidence' });
        break;
      }
      if (item.parentDeadlineOrigin === item.childDeadlineOrigin) continue;
      const effectiveChildLimitMs = Math.min(
        item.childLimitMs,
        item.enforcedChildCapMs ?? item.childLimitMs,
      );
      const effectiveDeadlineMs = item.elapsedFromParentMs + effectiveChildLimitMs;
      if (!Number.isSafeInteger(effectiveDeadlineMs)) {
        findings.push({ ...base, status: 'unknown', reason: 'unsafe-arithmetic' });
        break;
      }
      if (effectiveDeadlineMs > item.parentDeadlineMs) {
        findings.push({
          ...base,
          status: 'configuration-risk',
          parentDeadlineMs: item.parentDeadlineMs,
          elapsedFromParentMs: item.elapsedFromParentMs,
          effectiveChildLimitMs,
          effectiveDeadlineMs,
          overrunMs: effectiveDeadlineMs - item.parentDeadlineMs,
        });
        break;
      }
    }
  }
  findings.sort(
    (a, b) =>
      a.callPathId.localeCompare(b.callPathId) || a.parentScopeId.localeCompare(b.parentScopeId),
  );
  return { version: RETRY_DEADLINE_PROPAGATION_VERSION, evidenceLevel: 'static_tool', findings };
}
