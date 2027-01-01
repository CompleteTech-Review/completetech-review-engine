/** Offline comparison of retry payload replayability across explicitly normalized snapshots. */
export const RETRY_PAYLOAD_REPLAYABILITY_VERSION = '1.0.0';
const LIMIT = 1000;

export type RetryPayloadBodyMode = 'buffered' | 'rebuild-callback' | 'single-use-stream' | 'none';
export type RetryPayloadFailurePhase =
  'before-body-consumption' | 'after-body-consumption' | 'unknown';
export type RetryPayloadOutcome = 'retry' | 'terminal';

export interface RetryPayloadReplayabilitySource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}
export interface RetryPayloadErrorRoute {
  readonly errorCode: string;
  readonly outcome: RetryPayloadOutcome;
  readonly failurePhase: RetryPayloadFailurePhase;
  readonly source: RetryPayloadReplayabilitySource;
}
export interface RetryPayloadReplayabilityOperation {
  readonly id: string;
  readonly complete: true;
  readonly bodyMode: RetryPayloadBodyMode;
  readonly domain: readonly string[];
  readonly routes: readonly RetryPayloadErrorRoute[];
}
export interface RetryPayloadReplayabilitySnapshot {
  readonly repository: string;
  readonly revision: string;
  readonly complete: true;
  readonly operations: readonly RetryPayloadReplayabilityOperation[];
}
export type RetryPayloadReplayabilityDiagnostic = {
  readonly code: 'non-replayable-retry-added' | 'inconclusive';
  readonly operationId: string;
  readonly errorCode: string;
  readonly bodyMode: RetryPayloadBodyMode;
  readonly failurePhase: RetryPayloadFailurePhase;
  readonly sources: readonly RetryPayloadReplayabilitySource[];
  readonly evidenceLevel: 'static_tool';
};

const BODY_MODES = new Set<string>(['buffered', 'rebuild-callback', 'single-use-stream', 'none']);
const FAILURE_PHASES = new Set<string>([
  'before-body-consumption',
  'after-body-consumption',
  'unknown',
]);
const OUTCOMES = new Set<string>(['retry', 'terminal']);

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
const validSource = (value: unknown): value is RetryPayloadReplayabilitySource => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as RetryPayloadReplayabilitySource;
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
const coordinates = ({ repository, revision, path, line }: RetryPayloadReplayabilitySource) => ({
  repository,
  revision,
  path,
  line,
});

function validateSnapshot(value: unknown): RetryPayloadReplayabilitySnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const snapshot = value as RetryPayloadReplayabilitySnapshot;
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
      typeof operation !== 'object' ||
      Array.isArray(operation) ||
      !identifier(operation.id) ||
      operations.has(operation.id) ||
      operation.complete !== true ||
      !BODY_MODES.has(operation.bodyMode) ||
      !Array.isArray(operation.domain) ||
      !Array.isArray(operation.routes) ||
      operation.domain.length > LIMIT ||
      operation.routes.length > LIMIT
    )
      return invalid();
    operations.add(operation.id);
    const domain = new Set<string>();
    for (const code of operation.domain) {
      if (!identifier(code) || domain.has(code)) return invalid();
      domain.add(code);
    }
    const routeCodes = new Set<string>();
    for (const route of operation.routes) {
      if (
        !route ||
        typeof route !== 'object' ||
        Array.isArray(route) ||
        !identifier(route.errorCode) ||
        !domain.has(route.errorCode) ||
        routeCodes.has(route.errorCode) ||
        !OUTCOMES.has(route.outcome) ||
        !FAILURE_PHASES.has(route.failurePhase) ||
        !validSource(route.source) ||
        route.source.repository !== snapshot.repository ||
        route.source.revision !== snapshot.revision
      )
        return invalid();
      routeCodes.add(route.errorCode);
    }
    if (routeCodes.size !== domain.size) return invalid();
    total += operation.domain.length + operation.routes.length;
    if (total > LIMIT) return invalid();
  }
  return snapshot;
}

type RouteReplayStatus = 'not-retried' | 'replayable' | 'non-replayable-retry' | 'inconclusive';

function classifyRoute(
  bodyMode: RetryPayloadBodyMode,
  route: RetryPayloadErrorRoute,
): RouteReplayStatus {
  if (route.outcome !== 'retry') return 'not-retried';
  if (bodyMode !== 'single-use-stream') return 'replayable';
  if (route.failurePhase === 'before-body-consumption') return 'replayable';
  if (route.failurePhase === 'after-body-consumption') return 'non-replayable-retry';
  return 'inconclusive';
}

/** The caller must bind complete normalized operations, body modes, failure phases, and source references to each revision. */
export function compareRetryPayloadReplayability(input: {
  readonly before: RetryPayloadReplayabilitySnapshot;
  readonly after: RetryPayloadReplayabilitySnapshot;
}): {
  readonly validatorVersion: typeof RETRY_PAYLOAD_REPLAYABILITY_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly RetryPayloadReplayabilityDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const before = validateSnapshot(input.before);
  const after = validateSnapshot(input.after);
  if (before.repository !== after.repository || before.revision === after.revision)
    return invalid();
  const beforeOperations = new Map(before.operations.map((operation) => [operation.id, operation]));
  const afterOperations = new Map(after.operations.map((operation) => [operation.id, operation]));
  if (beforeOperations.size !== afterOperations.size) return invalid();
  const diagnostics: RetryPayloadReplayabilityDiagnostic[] = [];
  const emit = (diagnostic: RetryPayloadReplayabilityDiagnostic) => {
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
    const oldRoutes = new Map(oldOperation.routes.map((route) => [route.errorCode, route]));
    const newRoutes = new Map(newOperation.routes.map((route) => [route.errorCode, route]));
    for (const errorCode of [...oldOperation.domain].sort()) {
      const oldRoute = oldRoutes.get(errorCode)!;
      const newRoute = newRoutes.get(errorCode)!;
      const oldStatus = classifyRoute(oldOperation.bodyMode, oldRoute);
      const newStatus = classifyRoute(newOperation.bodyMode, newRoute);
      if (newStatus === 'non-replayable-retry' && oldStatus !== 'non-replayable-retry') {
        emit({
          code: 'non-replayable-retry-added',
          operationId,
          errorCode,
          bodyMode: newOperation.bodyMode,
          failurePhase: newRoute.failurePhase,
          sources: [coordinates(oldRoute.source), coordinates(newRoute.source)],
          evidenceLevel: 'static_tool',
        });
      } else if (newStatus === 'inconclusive' && oldStatus !== 'inconclusive') {
        emit({
          code: 'inconclusive',
          operationId,
          errorCode,
          bodyMode: newOperation.bodyMode,
          failurePhase: newRoute.failurePhase,
          sources: [coordinates(oldRoute.source), coordinates(newRoute.source)],
          evidenceLevel: 'static_tool',
        });
      }
    }
  }
  return {
    validatorVersion: RETRY_PAYLOAD_REPLAYABILITY_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
