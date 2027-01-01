/** Offline comparison of caller-normalized retry jitter settings across revisions. */
export const RETRY_JITTER_REGRESSIONS_VERSION = '1.0.0';
const INVENTORY_LIMIT = 1000;
const IDENTIFIER = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const REPOSITORY = /^[A-Za-z0-9_.-]{1,128}(?:\/[A-Za-z0-9_.-]{1,128})?$/;
const SAFE_PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/;
const STRATEGIES = new Set(['full', 'equal', 'decorrelated', 'custom']);

export type RetryJitterStrategy = 'full' | 'equal' | 'decorrelated' | 'custom';

export type RetryJitterSetting =
  { readonly enabled: false } | { readonly enabled: true; readonly strategy: RetryJitterStrategy };

export interface RetryJitterSource {
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface RetryJitterPolicy {
  readonly policyId: string;
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
  /** Total executions, including the initial execution; null means unbounded. */
  readonly maxAttempts?: number | null;
  /** Explicitly normalized jitter setting; omitted means unavailable configuration. */
  readonly jitter?: RetryJitterSetting;
}

export interface RetryJitterInventory {
  readonly complete: boolean;
  readonly policies: readonly RetryJitterPolicy[];
}

export type RetryJitterRegressionStatus =
  'jitter-disabled' | 'strategy-changed' | 'jitter-enabled' | 'inconclusive';

export type RetryJitterInconclusiveReason =
  'incomplete-inventory' | 'missing-setting' | 'missing-attempt-count' | 'conflicting-records';

export interface RetryJitterRegression {
  readonly status: RetryJitterRegressionStatus;
  readonly policyId: string;
  readonly repository: string;
  readonly baseSource: RetryJitterSource;
  readonly headSource: RetryJitterSource;
  readonly baseJitter?: RetryJitterSetting;
  readonly headJitter?: RetryJitterSetting;
  readonly reason?: RetryJitterInconclusiveReason;
}

export interface RetryJitterComparisonResult {
  readonly validatorVersion: typeof RETRY_JITTER_REGRESSIONS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly RetryJitterRegression[];
}

interface NormalizedEntry {
  readonly policy: RetryJitterPolicy;
  readonly conflict: boolean;
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}

function validRepository(value: unknown): value is string {
  return typeof value === 'string' && REPOSITORY.test(value);
}

function validJitter(value: unknown): value is RetryJitterSetting | undefined {
  if (value === undefined) return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as { readonly enabled?: unknown; readonly strategy?: unknown };
  if (candidate.enabled === false) {
    return candidate.strategy === undefined;
  }
  if (candidate.enabled === true) {
    return typeof candidate.strategy === 'string' && STRATEGIES.has(candidate.strategy);
  }
  return false;
}

function validPolicy(value: unknown): value is RetryJitterPolicy {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const policy = value as RetryJitterPolicy;
  return (
    validId(policy.policyId) &&
    validRepository(policy.repository) &&
    validId(policy.revision) &&
    typeof policy.path === 'string' &&
    policy.path.length > 0 &&
    policy.path.length <= 512 &&
    SAFE_PATH.test(policy.path) &&
    Number.isSafeInteger(policy.line) &&
    policy.line > 0 &&
    (policy.maxAttempts === undefined ||
      policy.maxAttempts === null ||
      (Number.isSafeInteger(policy.maxAttempts) && policy.maxAttempts >= 1)) &&
    validJitter(policy.jitter)
  );
}

function sameJitter(a: RetryJitterSetting | undefined, b: RetryJitterSetting | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (!a.enabled && !b.enabled) return true;
  if (a.enabled && b.enabled) return a.strategy === b.strategy;
  return false;
}

function cloneJitter(setting: RetryJitterSetting): RetryJitterSetting {
  return setting.enabled ? { enabled: true, strategy: setting.strategy } : { enabled: false };
}

function toSource(policy: RetryJitterPolicy): RetryJitterSource {
  return { revision: policy.revision, path: policy.path, line: policy.line };
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareSourceOrder(a: RetryJitterPolicy, b: RetryJitterPolicy): number {
  return compareText(a.revision, b.revision) || compareText(a.path, b.path) || a.line - b.line;
}

function indexInventory(value: unknown): Map<string, NormalizedEntry> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof (value as RetryJitterInventory).complete !== 'boolean' ||
    !Array.isArray((value as RetryJitterInventory).policies) ||
    (value as RetryJitterInventory).policies.length > INVENTORY_LIMIT
  )
    throw new Error('invalid normalized input');

  const grouped = new Map<string, RetryJitterPolicy[]>();
  for (const policy of (value as RetryJitterInventory).policies) {
    if (!validPolicy(policy)) throw new Error('invalid normalized input');
    const key = JSON.stringify([policy.repository, policy.policyId]);
    const list = grouped.get(key);
    if (list) list.push(policy);
    else grouped.set(key, [policy]);
  }

  const indexed = new Map<string, NormalizedEntry>();
  for (const [key, records] of grouped) {
    records.sort(compareSourceOrder);
    const first = records[0]!;
    const conflict = records.some(
      (record) =>
        record.maxAttempts !== first.maxAttempts || !sameJitter(record.jitter, first.jitter),
    );
    indexed.set(key, { policy: first, conflict });
  }
  return indexed;
}

/**
 * Compare explicitly normalized jitter settings on retained multi-attempt policies.
 * Does not prescribe defaults, estimate incident probability, or execute random delays.
 */
export function compareRetryJitterRegressions(input: {
  readonly base: RetryJitterInventory;
  readonly head: RetryJitterInventory;
}): RetryJitterComparisonResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid normalized input');
  }
  const base = indexInventory(input.base);
  const head = indexInventory(input.head);
  const diagnostics: RetryJitterRegression[] = [];

  for (const [key, current] of head) {
    const previous = base.get(key);
    if (!previous) continue;

    const baseSource = toSource(previous.policy);
    const headSource = toSource(current.policy);
    const emitInconclusive = (reason: RetryJitterInconclusiveReason) => {
      diagnostics.push({
        status: 'inconclusive',
        policyId: current.policy.policyId,
        repository: current.policy.repository,
        baseSource,
        headSource,
        ...(!previous.conflict && previous.policy.jitter !== undefined
          ? { baseJitter: cloneJitter(previous.policy.jitter) }
          : {}),
        ...(!current.conflict && current.policy.jitter !== undefined
          ? { headJitter: cloneJitter(current.policy.jitter) }
          : {}),
        reason,
      });
    };

    if (previous.conflict || current.conflict) {
      emitInconclusive('conflicting-records');
      continue;
    }

    if (!input.base.complete || !input.head.complete) {
      emitInconclusive('incomplete-inventory');
      continue;
    }

    const baseAttempts = previous.policy.maxAttempts;
    const headAttempts = current.policy.maxAttempts;
    if (baseAttempts === undefined || headAttempts === undefined) {
      emitInconclusive('missing-attempt-count');
      continue;
    }

    const baseMulti = baseAttempts === null || baseAttempts > 1;
    const headMulti = headAttempts === null || headAttempts > 1;
    if (!baseMulti || !headMulti) continue;

    const baseJitter = previous.policy.jitter;
    const headJitter = current.policy.jitter;
    if (baseJitter === undefined || headJitter === undefined) {
      emitInconclusive('missing-setting');
      continue;
    }

    if (sameJitter(baseJitter, headJitter)) continue;

    const status: RetryJitterRegressionStatus =
      baseJitter.enabled && !headJitter.enabled
        ? 'jitter-disabled'
        : !baseJitter.enabled && headJitter.enabled
          ? 'jitter-enabled'
          : 'strategy-changed';

    diagnostics.push({
      status,
      policyId: current.policy.policyId,
      repository: current.policy.repository,
      baseSource,
      headSource,
      baseJitter: cloneJitter(baseJitter),
      headJitter: cloneJitter(headJitter),
    });
  }

  diagnostics.sort(
    (a, b) => compareText(a.repository, b.repository) || compareText(a.policyId, b.policyId),
  );

  return {
    validatorVersion: RETRY_JITTER_REGRESSIONS_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
