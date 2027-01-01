/** Offline worst-case budget check for a finite queue redrive chain against a deadline. */
export const QUEUE_REDRIVE_HOP_BUDGET_VERSION = '1.0.0';

const MAX_CHAINS = 1000;
const MAX_QUEUES = 1000;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

export interface QueueRedriveHopSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface QueueRedriveTargetLink {
  readonly targetQueueId: string;
  /** Explicit transfer delay before entering the target queue, in milliseconds. */
  readonly transferDelayMs?: number;
}

export interface QueueRedriveHopNode {
  readonly queueId: string;
  readonly source: QueueRedriveHopSource;
  /** Maximum delivery count on this queue, including the initial delivery. */
  readonly maxDeliveries?: number;
  /** Worst-case processing allowance per delivery, in milliseconds. */
  readonly processingAllowanceMs?: number;
  /** Explicit delay between consecutive deliveries on this queue, in milliseconds. */
  readonly retryDelayMs?: number;
  /** Outgoing redrive links to downstream queues. */
  readonly redriveTargets?: readonly QueueRedriveTargetLink[];
}

export interface QueueRedriveChain {
  readonly chainId: string;
  readonly source: QueueRedriveHopSource;
  /** Queue where the message initially enters the chain. */
  readonly entryQueueId: string;
  /** Explicitly supplied end-to-end processing deadline, in milliseconds. */
  readonly deadlineMs?: number;
}

export interface QueueRedriveHopBudgetInput {
  readonly queues: readonly QueueRedriveHopNode[];
  readonly chains: readonly QueueRedriveChain[];
}

export type QueueRedriveHopInconclusiveReason =
  | 'missing-timing-evidence'
  | 'unresolved-queue'
  | 'branching-route'
  | 'cycle-detected'
  | 'unsafe-arithmetic';

export interface QueueRedriveHopSummary {
  readonly hopIndex: number;
  readonly queueId: string;
  readonly source: QueueRedriveHopSource;
  readonly maxDeliveries: number;
  readonly processingAllowanceMs: number;
  readonly retryDelayMs: number;
  readonly transferDelayInMs: number;
  readonly hopDurationMs: number;
  readonly cumulativeMs: number;
  readonly exceedsDeadline: boolean;
}

export interface QueueRedriveFirstExceedingHop {
  readonly hopIndex: number;
  readonly queueId: string;
  readonly cumulativeMs: number;
  readonly excessMs: number;
}

interface CheckBase {
  readonly chainId: string;
  readonly entryQueueId: string;
  readonly source: QueueRedriveHopSource;
  readonly evidenceLevel: 'model_inferred';
  readonly validatorVersion: typeof QUEUE_REDRIVE_HOP_BUDGET_VERSION;
}

export type QueueRedriveHopBudgetCheck =
  | (CheckBase & {
      readonly status: 'within-deadline' | 'exceeds-deadline';
      readonly deadlineMs: number;
      readonly totalWorstCaseMs: number;
      readonly headroomMs: number;
      readonly excessMs: number;
      readonly exactMatch: boolean;
      readonly hopCount: number;
      readonly hops: readonly QueueRedriveHopSummary[];
      readonly firstExceedingHop: QueueRedriveFirstExceedingHop | null;
    })
  | (CheckBase & {
      readonly status: 'inconclusive';
      readonly reason: QueueRedriveHopInconclusiveReason;
      readonly atQueueId?: string;
    });

export interface QueueRedriveHopBudgetResult {
  readonly validatorVersion: typeof QUEUE_REDRIVE_HOP_BUDGET_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly checks: readonly QueueRedriveHopBudgetCheck[];
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function isSafePath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(value)
  );
}

function isValidSource(value: unknown): value is QueueRedriveHopSource {
  if (!isRecord(value)) return false;
  return (
    isIdentifier(value.repository) &&
    isIdentifier(value.revision) &&
    isSafePath(value.path) &&
    typeof value.line === 'number' &&
    Number.isSafeInteger(value.line) &&
    value.line > 0
  );
}

function copySource(source: QueueRedriveHopSource): QueueRedriveHopSource {
  return {
    repository: source.repository,
    revision: source.revision,
    path: source.path,
    line: source.line,
  };
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareChecks(a: QueueRedriveHopBudgetCheck, b: QueueRedriveHopBudgetCheck): number {
  return (
    compareText(a.chainId, b.chainId) ||
    compareText(a.entryQueueId, b.entryQueueId) ||
    compareText(a.source.repository, b.source.repository) ||
    compareText(a.source.revision, b.source.revision) ||
    compareText(a.source.path, b.source.path) ||
    a.source.line - b.source.line
  );
}

function normalizeQueues(queues: readonly QueueRedriveHopNode[]): Map<string, QueueRedriveHopNode> {
  if (!Array.isArray(queues) || queues.length > MAX_QUEUES) invalid();

  const byId = new Map<string, QueueRedriveHopNode>();
  for (const queue of queues) {
    if (!isRecord(queue)) invalid();
    if (!isIdentifier(queue.queueId)) invalid();
    if (!isValidSource(queue.source)) invalid();
    if (byId.has(queue.queueId)) invalid();

    if (queue.redriveTargets !== undefined) {
      if (!Array.isArray(queue.redriveTargets) || queue.redriveTargets.length > MAX_QUEUES) {
        invalid();
      }
      for (const link of queue.redriveTargets) {
        if (!isRecord(link) || !isIdentifier(link.targetQueueId)) invalid();
      }
    }

    const normalized: QueueRedriveHopNode = {
      queueId: queue.queueId,
      source: copySource(queue.source),
      ...(queue.maxDeliveries !== undefined ? { maxDeliveries: queue.maxDeliveries } : {}),
      ...(queue.processingAllowanceMs !== undefined
        ? { processingAllowanceMs: queue.processingAllowanceMs }
        : {}),
      ...(queue.retryDelayMs !== undefined ? { retryDelayMs: queue.retryDelayMs } : {}),
      ...(queue.redriveTargets !== undefined
        ? {
            redriveTargets: queue.redriveTargets.map((link) => ({
              targetQueueId: link.targetQueueId,
              ...(link.transferDelayMs !== undefined
                ? { transferDelayMs: link.transferDelayMs }
                : {}),
            })),
          }
        : {}),
    };

    byId.set(queue.queueId, normalized);
  }

  return byId;
}

function evaluateChain(
  chain: QueueRedriveChain,
  queues: ReadonlyMap<string, QueueRedriveHopNode>,
): QueueRedriveHopBudgetCheck {
  if (!isRecord(chain)) invalid();
  if (!isIdentifier(chain.chainId)) invalid();
  if (!isIdentifier(chain.entryQueueId)) invalid();
  if (!isValidSource(chain.source)) invalid();

  const base: CheckBase = {
    chainId: chain.chainId,
    entryQueueId: chain.entryQueueId,
    source: copySource(chain.source),
    evidenceLevel: 'model_inferred',
    validatorVersion: QUEUE_REDRIVE_HOP_BUDGET_VERSION,
  };

  const inconclusive = (
    reason: QueueRedriveHopInconclusiveReason,
    atQueueId?: string,
  ): QueueRedriveHopBudgetCheck =>
    atQueueId === undefined
      ? { ...base, status: 'inconclusive', reason }
      : { ...base, status: 'inconclusive', reason, atQueueId };

  if (!isNonNegativeSafeInt(chain.deadlineMs)) {
    return inconclusive('missing-timing-evidence');
  }

  const deadline = BigInt(chain.deadlineMs);
  const visited = new Set<string>();
  const hops: QueueRedriveHopSummary[] = [];
  let cumulative = 0n;
  let firstExceedingHop: QueueRedriveFirstExceedingHop | null = null;
  let currentQueueId: string | null = chain.entryQueueId;
  let incomingTransferDelay = 0n;

  while (currentQueueId !== null) {
    if (visited.has(currentQueueId)) {
      return inconclusive('cycle-detected', currentQueueId);
    }

    const queue = queues.get(currentQueueId);
    if (!queue) {
      return inconclusive('unresolved-queue', currentQueueId);
    }

    visited.add(currentQueueId);

    const targets = queue.redriveTargets ?? [];
    if (targets.length > 1) {
      return inconclusive('branching-route', queue.queueId);
    }

    if (!isPositiveSafeInt(queue.maxDeliveries)) {
      return inconclusive('missing-timing-evidence', queue.queueId);
    }

    if (!isNonNegativeSafeInt(queue.processingAllowanceMs)) {
      return inconclusive('missing-timing-evidence', queue.queueId);
    }

    const retryCount = BigInt(queue.maxDeliveries - 1);
    let retryDelayMs: number;
    if (queue.retryDelayMs === undefined) {
      if (retryCount > 0n) {
        return inconclusive('missing-timing-evidence', queue.queueId);
      }
      retryDelayMs = 0;
    } else if (isNonNegativeSafeInt(queue.retryDelayMs)) {
      retryDelayMs = queue.retryDelayMs;
    } else {
      return inconclusive('missing-timing-evidence', queue.queueId);
    }

    const processingAllowance = BigInt(queue.processingAllowanceMs);
    const retryDelay = BigInt(retryDelayMs);
    const hopDuration = BigInt(queue.maxDeliveries) * processingAllowance + retryCount * retryDelay;

    if (hopDuration > MAX_SAFE) {
      return inconclusive('unsafe-arithmetic', queue.queueId);
    }

    cumulative += incomingTransferDelay + hopDuration;
    if (cumulative > MAX_SAFE) {
      return inconclusive('unsafe-arithmetic', queue.queueId);
    }

    const hopIndex = hops.length + 1;
    const exceedsDeadline = cumulative > deadline;
    if (firstExceedingHop === null && exceedsDeadline) {
      firstExceedingHop = {
        hopIndex,
        queueId: queue.queueId,
        cumulativeMs: Number(cumulative),
        excessMs: Number(cumulative - deadline),
      };
    }

    hops.push({
      hopIndex,
      queueId: queue.queueId,
      source: copySource(queue.source),
      maxDeliveries: queue.maxDeliveries,
      processingAllowanceMs: queue.processingAllowanceMs,
      retryDelayMs,
      transferDelayInMs: Number(incomingTransferDelay),
      hopDurationMs: Number(hopDuration),
      cumulativeMs: Number(cumulative),
      exceedsDeadline,
    });

    if (targets.length === 0) {
      currentQueueId = null;
    } else {
      const nextLink = targets[0]!;
      if (visited.has(nextLink.targetQueueId)) {
        return inconclusive('cycle-detected', nextLink.targetQueueId);
      }
      if (!queues.has(nextLink.targetQueueId)) {
        return inconclusive('unresolved-queue', nextLink.targetQueueId);
      }
      if (!isNonNegativeSafeInt(nextLink.transferDelayMs)) {
        return inconclusive('missing-timing-evidence', queue.queueId);
      }
      incomingTransferDelay = BigInt(nextLink.transferDelayMs);
      currentQueueId = nextLink.targetQueueId;
    }
  }

  const exceeds = cumulative > deadline;
  const headroom = exceeds ? 0n : deadline - cumulative;
  const excess = exceeds ? cumulative - deadline : 0n;

  return {
    ...base,
    status: exceeds ? 'exceeds-deadline' : 'within-deadline',
    deadlineMs: chain.deadlineMs,
    totalWorstCaseMs: Number(cumulative),
    headroomMs: Number(headroom),
    excessMs: Number(excess),
    exactMatch: cumulative === deadline,
    hopCount: hops.length,
    hops,
    firstExceedingHop,
  };
}

/**
 * Checks each configured finite redrive chain against its explicit end-to-end deadline.
 * Accumulates worst-case configured timing along a single resolved route without broker defaults.
 */
export function assessQueueRedriveHopBudget(
  input: QueueRedriveHopBudgetInput,
): QueueRedriveHopBudgetResult {
  if (!isRecord(input)) invalid();
  if (!Array.isArray(input.chains) || input.chains.length > MAX_CHAINS) invalid();

  const queues = normalizeQueues(input.queues);
  const checks = input.chains.map((chain) => evaluateChain(chain, queues));
  checks.sort(compareChecks);

  return {
    validatorVersion: QUEUE_REDRIVE_HOP_BUDGET_VERSION,
    evidenceLevel: 'model_inferred',
    checks,
  };
}
