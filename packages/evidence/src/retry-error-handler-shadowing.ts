/** Offline comparison of explicitly ordered handlers over caller supplied finite domains. */
export const RETRY_ERROR_HANDLER_SHADOWING_VERSION = '1.0.0';
const LIMIT = 1000;

export interface RetryErrorHandlerSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}
export interface RetryErrorHandler {
  readonly id: string;
  readonly outcome: 'retry' | 'terminal';
  readonly codes?: readonly string[];
  readonly default?: true;
  readonly source: RetryErrorHandlerSource;
}
export interface RetryErrorHandlerOperation {
  readonly id: string;
  readonly matchingMode: 'finite-code-set-first-match';
  readonly complete: true;
  readonly domain: readonly string[];
  readonly handlers: readonly RetryErrorHandler[];
}
export interface RetryErrorHandlerSnapshot {
  readonly repository: string;
  readonly revision: string;
  readonly complete: true;
  readonly operations: readonly RetryErrorHandlerOperation[];
}
export type RetryErrorHandlerShadowingDiagnostic = {
  readonly code:
    | 'handler-partially-shadowed'
    | 'handler-fully-shadowed'
    | 'effective-outcome-changed'
    | 'effective-handler-changed'
    | 'inconclusive';
  readonly operationId: string;
  readonly handlerId?: string;
  readonly errorCode?: string;
  readonly consumedBy?: readonly string[];
  readonly sources: readonly RetryErrorHandlerSource[];
  readonly evidenceLevel: 'static_tool';
};

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
const validSource = (value: unknown): value is RetryErrorHandlerSource => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as RetryErrorHandlerSource;
  return (
    identifier(source.repository) &&
    identifier(source.revision) &&
    typeof source.path === 'string' &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0
  );
};
const coordinates = ({ repository, revision, path, line }: RetryErrorHandlerSource) => ({
  repository,
  revision,
  path,
  line,
});

function validateSnapshot(value: unknown): RetryErrorHandlerSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const snapshot = value as RetryErrorHandlerSnapshot;
  if (
    !identifier(snapshot.repository) ||
    !identifier(snapshot.revision) ||
    snapshot.complete !== true ||
    !Array.isArray(snapshot.operations) ||
    snapshot.operations.length > LIMIT
  )
    return invalid();
  let total = 0;
  const operations = new Set<string>();
  for (const operation of snapshot.operations) {
    if (
      !operation ||
      !identifier(operation.id) ||
      operations.has(operation.id) ||
      operation.matchingMode !== 'finite-code-set-first-match' ||
      operation.complete !== true ||
      !Array.isArray(operation.domain) ||
      !Array.isArray(operation.handlers) ||
      operation.domain.length > LIMIT ||
      operation.handlers.length > LIMIT
    )
      return invalid();
    operations.add(operation.id);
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
      const matchedCodes = new Set<string>();
      for (const code of handler.codes ?? []) {
        if (!identifier(code) || !domain.has(code) || matchedCodes.has(code)) return invalid();
        matchedCodes.add(code);
        total++;
      }
    }
    if (
      operation.domain.some(
        (code: string) =>
          !operation.handlers.some(
            (handler: RetryErrorHandler) =>
              handler.default === true || handler.codes!.includes(code),
          ),
      )
    )
      return invalid();
    total += operation.domain.length + operation.handlers.length;
    if (total > LIMIT) return invalid();
  }
  return snapshot;
}

function selected(
  operation: RetryErrorHandlerOperation,
  code: string,
): RetryErrorHandler | undefined {
  return operation.handlers.find(
    (handler) => handler.default === true || handler.codes!.includes(code),
  );
}

/** The caller must bind complete normalized operations, domains, and source references to each revision. */
export function compareRetryErrorHandlerShadowing(input: {
  readonly before: RetryErrorHandlerSnapshot;
  readonly after: RetryErrorHandlerSnapshot;
}): {
  readonly validatorVersion: typeof RETRY_ERROR_HANDLER_SHADOWING_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly RetryErrorHandlerShadowingDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const before = validateSnapshot(input.before);
  const after = validateSnapshot(input.after);
  if (before.repository !== after.repository || before.revision === after.revision)
    return invalid();
  const beforeOperations = new Map(before.operations.map((operation) => [operation.id, operation]));
  const afterOperations = new Map(after.operations.map((operation) => [operation.id, operation]));
  if (beforeOperations.size !== afterOperations.size) return invalid();
  const diagnostics: RetryErrorHandlerShadowingDiagnostic[] = [];
  const emit = (diagnostic: RetryErrorHandlerShadowingDiagnostic) => {
    if (diagnostics.length >= LIMIT) return;
    diagnostics.push(diagnostic);
  };
  for (const operationId of [...beforeOperations.keys()].sort()) {
    const oldOperation = beforeOperations.get(operationId)!;
    const newOperation = afterOperations.get(operationId);
    if (
      !newOperation ||
      [...oldOperation.domain].sort().join('\0') !== [...newOperation.domain].sort().join('\0')
    )
      return invalid();
    const oldHandlers = new Map(oldOperation.handlers.map((handler) => [handler.id, handler]));
    const newHandlers = new Map(newOperation.handlers.map((handler) => [handler.id, handler]));
    const newHandlerPositions = new Map(
      newOperation.handlers.map((handler, index) => [handler.id, index]),
    );
    const selectableBefore = new Map<string, string[]>();
    const lostCodes = new Map<string, { codes: string[]; consumers: Set<string> }>();
    for (const code of [...oldOperation.domain].sort()) {
      const oldHandler = selected(oldOperation, code);
      const newHandler = selected(newOperation, code);
      if (oldHandler)
        selectableBefore.set(oldHandler.id, [...(selectableBefore.get(oldHandler.id) ?? []), code]);
      if (oldHandler && newHandler && oldHandler.id !== newHandler.id) {
        const oldHandlerPosition = newHandlerPositions.get(oldHandler.id);
        const newHandlerPosition = newHandlerPositions.get(newHandler.id)!;
        if (oldHandlerPosition !== undefined && newHandlerPosition < oldHandlerPosition) {
          const entry = lostCodes.get(oldHandler.id) ?? { codes: [], consumers: new Set<string>() };
          entry.codes.push(code);
          entry.consumers.add(newHandler.id);
          lostCodes.set(oldHandler.id, entry);
        }
      }
      if (oldHandler?.id !== newHandler?.id || oldHandler?.outcome !== newHandler?.outcome) {
        if (oldHandler && newHandler) {
          const sources = [coordinates(oldHandler.source), coordinates(newHandler.source)];
          if (oldHandler.outcome !== newHandler.outcome)
            emit({
              code: 'effective-outcome-changed',
              operationId,
              errorCode: code,
              sources,
              evidenceLevel: 'static_tool',
            });
          else
            emit({
              code: 'effective-handler-changed',
              operationId,
              errorCode: code,
              sources,
              evidenceLevel: 'static_tool',
            });
        }
      }
    }
    for (const [handlerId, lost] of [...lostCodes].sort(([a], [b]) => a.localeCompare(b))) {
      const handler = oldHandlers.get(handlerId)!;
      const selectable = selectableBefore.get(handlerId) ?? [];
      const code =
        lost.codes.length === selectable.length
          ? 'handler-fully-shadowed'
          : 'handler-partially-shadowed';
      const consumers = [...lost.consumers].sort();
      const sources = [
        coordinates(handler.source),
        ...consumers.flatMap((id) => {
          const consumer = newHandlers.get(id);
          return consumer ? [coordinates(consumer.source)] : [];
        }),
      ];
      emit({
        code,
        operationId,
        handlerId,
        consumedBy: consumers,
        sources,
        evidenceLevel: 'static_tool',
      });
    }
  }
  return {
    validatorVersion: RETRY_ERROR_HANDLER_SHADOWING_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
