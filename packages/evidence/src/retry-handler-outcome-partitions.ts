/** Offline comparison of effective outcomes over retained finite error-code domains. */
export const RETRY_HANDLER_OUTCOME_PARTITIONS_VERSION = '1.0.0';
const LIMIT = 1000;

export interface RetryHandlerOutcomeSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}
export interface RetryHandlerOutcomeHandler {
  readonly id: string;
  readonly outcome: 'retry' | 'terminal';
  readonly codes?: readonly string[];
  readonly default?: true;
  readonly source: RetryHandlerOutcomeSource;
}
export interface RetryHandlerOutcomeOperation {
  readonly id: string;
  readonly matchingMode: 'finite-code-set-first-match';
  readonly complete: true;
  readonly domain: readonly string[];
  readonly handlers: readonly RetryHandlerOutcomeHandler[];
}
export interface RetryHandlerOutcomeSnapshot {
  readonly repository: string;
  readonly revision: string;
  readonly complete: true;
  readonly operations: readonly RetryHandlerOutcomeOperation[];
}
export type RetryHandlerOutcomeDirection =
  'unchanged' | 'handler-changed' | 'retry-to-terminal' | 'terminal-to-retry';
export interface RetryHandlerOutcomePartition {
  readonly operationId: string;
  readonly beforeHandlerId: string;
  readonly afterHandlerId: string;
  readonly beforeOutcome: 'retry' | 'terminal';
  readonly afterOutcome: 'retry' | 'terminal';
  readonly direction: RetryHandlerOutcomeDirection;
  readonly codes: readonly string[];
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
const validSource = (value: unknown): value is RetryHandlerOutcomeSource => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as RetryHandlerOutcomeSource;
  return (
    identifier(source.repository) &&
    identifier(source.revision) &&
    typeof source.path === 'string' &&
    source.path.length > 0 &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0
  );
};

function validateSnapshot(value: unknown): asserts value is RetryHandlerOutcomeSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const snapshot = value as RetryHandlerOutcomeSnapshot;
  if (
    !identifier(snapshot.repository) ||
    !identifier(snapshot.revision) ||
    snapshot.complete !== true ||
    !Array.isArray(snapshot.operations) ||
    snapshot.operations.length > LIMIT
  )
    return invalid();
  let total = snapshot.operations.length;
  const operationIds = new Set<string>();
  for (const operation of snapshot.operations) {
    if (
      !operation ||
      !identifier(operation.id) ||
      operationIds.has(operation.id) ||
      operation.matchingMode !== 'finite-code-set-first-match' ||
      operation.complete !== true ||
      !Array.isArray(operation.domain) ||
      !Array.isArray(operation.handlers)
    )
      return invalid();
    operationIds.add(operation.id);
    total += operation.domain.length + operation.handlers.length;
    if (total > LIMIT) return invalid();
    const domain = new Set<string>();
    for (const code of operation.domain) {
      if (!identifier(code) || domain.has(code)) return invalid();
      domain.add(code);
    }
    const handlerIds = new Set<string>();
    let defaults = 0;
    for (const handler of operation.handlers) {
      if (
        !handler ||
        !identifier(handler.id) ||
        handlerIds.has(handler.id) ||
        !['retry', 'terminal'].includes(handler.outcome) ||
        !validSource(handler.source) ||
        handler.source.repository !== snapshot.repository ||
        handler.source.revision !== snapshot.revision ||
        (handler.default !== undefined && handler.default !== true) ||
        (handler.default === true && handler.codes !== undefined) ||
        (handler.default !== true && !Array.isArray(handler.codes))
      )
        return invalid();
      handlerIds.add(handler.id);
      if (handler.default === true && ++defaults > 1) return invalid();
      const handlerCodes = new Set<string>();
      for (const code of handler.codes ?? []) {
        if (!identifier(code) || !domain.has(code) || handlerCodes.has(code)) return invalid();
        handlerCodes.add(code);
        if (++total > LIMIT) return invalid();
      }
    }
  }
}

function winner(
  operation: RetryHandlerOutcomeOperation,
  code: string,
): RetryHandlerOutcomeHandler | undefined {
  return operation.handlers.find(
    (handler) => handler.default === true || handler.codes!.includes(code),
  );
}
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function direction(
  before: RetryHandlerOutcomeHandler,
  after: RetryHandlerOutcomeHandler,
): RetryHandlerOutcomeDirection {
  if (before.outcome === 'retry' && after.outcome === 'terminal') return 'retry-to-terminal';
  if (before.outcome === 'terminal' && after.outcome === 'retry') return 'terminal-to-retry';
  return before.id === after.id ? 'unchanged' : 'handler-changed';
}

/** Compare complete normalized snapshots; callers bind observations to their revisions. */
export function compareRetryHandlerOutcomePartitions(input: {
  readonly before: RetryHandlerOutcomeSnapshot;
  readonly after: RetryHandlerOutcomeSnapshot;
}): {
  readonly validatorVersion: typeof RETRY_HANDLER_OUTCOME_PARTITIONS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly partitions: readonly RetryHandlerOutcomePartition[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  validateSnapshot(input.before);
  validateSnapshot(input.after);
  const before = input.before;
  const after = input.after;
  if (before.repository !== after.repository || before.revision === after.revision)
    return invalid();
  const oldOperations = new Map(before.operations.map((operation) => [operation.id, operation]));
  const newOperations = new Map(after.operations.map((operation) => [operation.id, operation]));
  if (
    oldOperations.size !== newOperations.size ||
    [...oldOperations.keys()].some((id) => !newOperations.has(id))
  )
    return invalid();

  const grouped = new Map<string, RetryHandlerOutcomePartition & { codes: string[] }>();
  for (const operationId of [...oldOperations.keys()].sort(compareText)) {
    const oldOperation = oldOperations.get(operationId)!;
    const newOperation = newOperations.get(operationId)!;
    const retained = [...new Set(oldOperation.domain)]
      .filter((code) => new Set(newOperation.domain).has(code))
      .sort(compareText);
    for (const code of retained) {
      const oldWinner = winner(oldOperation, code);
      const newWinner = winner(newOperation, code);
      if (!oldWinner || !newWinner) continue;
      const change = direction(oldWinner, newWinner);
      const key = JSON.stringify([operationId, oldWinner.id, newWinner.id, change]);
      const group = grouped.get(key) ?? {
        operationId,
        beforeHandlerId: oldWinner.id,
        afterHandlerId: newWinner.id,
        beforeOutcome: oldWinner.outcome,
        afterOutcome: newWinner.outcome,
        direction: change,
        codes: [],
      };
      group.codes.push(code);
      grouped.set(key, group);
    }
  }
  const partitions = [...grouped.values()].sort(
    (a, b) =>
      compareText(a.operationId, b.operationId) ||
      compareText(a.beforeHandlerId, b.beforeHandlerId) ||
      compareText(a.afterHandlerId, b.afterHandlerId) ||
      compareText(a.direction, b.direction),
  );
  if (partitions.length > LIMIT) return invalid();
  return {
    validatorVersion: RETRY_HANDLER_OUTCOME_PARTITIONS_VERSION,
    evidenceLevel: 'static_tool',
    partitions: partitions.map((partition) => ({
      ...partition,
      codes: partition.codes.sort(compareText),
    })),
  };
}
