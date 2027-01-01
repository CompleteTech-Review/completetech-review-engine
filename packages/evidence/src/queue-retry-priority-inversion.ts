/** Offline comparison of retry routes and strict-priority class orderings. */
export const QUEUE_RETRY_PRIORITY_INVERSION_VERSION = '1.0.0';

const MAX_QUEUES = 100;
const MAX_ROUTES = 200;
const MAX_CLASSES = 100;
const MAX_TEXT = 1024;

export type QueueSchedulingDiscipline =
  'strict-priority' | 'fair' | 'fifo' | 'weighted-fair' | 'unknown' | (string & {});

export type QueuePriorityOrder = 'lower-is-higher' | 'higher-is-higher' | 'unknown';

export interface QueueRetryPrioritySource {
  readonly file: string;
  readonly line?: number;
}

export interface QueueRetryPriorityQueueConfig {
  readonly id: string;
  readonly scheduling: QueueSchedulingDiscipline;
  /** Direction used to compare numeric priorities inside this queue. */
  readonly priorityOrder: QueuePriorityOrder;
  /** Map from class name to finite safe integer priority. Omit when absent. */
  readonly priorities?: Readonly<Record<string, number>>;
  readonly source?: QueueRetryPrioritySource;
}

export interface QueueRetryRoute {
  readonly id: string;
  readonly sourceQueueId: string;
  readonly sourceClass: string;
  readonly targetQueueId: string;
  readonly targetClass: string;
  readonly source?: QueueRetryPrioritySource;
}

export interface QueueRetryPrioritySnapshot {
  readonly queues: readonly QueueRetryPriorityQueueConfig[];
  readonly routes: readonly QueueRetryRoute[];
}

export interface CompareQueueRetryPriorityInversionInput {
  readonly base: QueueRetryPrioritySnapshot;
  readonly head: QueueRetryPrioritySnapshot;
}

export type QueueRetryInconclusiveReason =
  | 'missing-base-route'
  | 'missing-target-queue'
  | 'target-queue-changed'
  | 'unknown-scheduling'
  | 'non-strict-scheduling'
  | 'unknown-priority-order'
  | 'missing-priority-map'
  | 'missing-class-priority';

export interface QueueRetryPriorityInversionFinding {
  readonly routeId: string;
  readonly sourceQueueId: string;
  readonly sourceClass: string;
  readonly targetQueueId: string;
  readonly baseTargetClass: string;
  readonly headTargetClass: string;
  /** Fresh classes strictly ahead in base and strictly behind in head. */
  readonly crossedClasses: readonly string[];
  /** Fresh classes strictly ahead in base that tie in numeric priority in head. */
  readonly equalPriorityClasses: readonly string[];
  readonly evidenceLevel: 'model_inferred';
  readonly sourceLocations: readonly QueueRetryPrioritySource[];
}

export interface QueueRetryPriorityInconclusiveRoute {
  readonly routeId: string;
  readonly sourceQueueId: string;
  readonly sourceClass: string;
  readonly targetQueueId: string;
  readonly targetClass: string;
  readonly reason: QueueRetryInconclusiveReason;
  readonly evidenceLevel: 'model_inferred';
}

export interface QueueRetryPriorityInversionResult {
  readonly validatorVersion: typeof QUEUE_RETRY_PRIORITY_INVERSION_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly QueueRetryPriorityInversionFinding[];
  readonly equalPriorityRouteIds: readonly string[];
  readonly inconclusiveRoutes: readonly QueueRetryPriorityInconclusiveRoute[];
}

const INVALID_INPUT_MESSAGE = 'invalid queue retry priority inversion input';

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isValidText = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_TEXT;

const isValidPriority = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && Number.isSafeInteger(value);

function fail(): never {
  throw new Error(INVALID_INPUT_MESSAGE);
}

function validateSource(value: unknown): void {
  if (value === undefined) return;
  if (
    !isRecord(value) ||
    !isValidText(value.file) ||
    (value.line !== undefined && (!Number.isSafeInteger(value.line) || (value.line as number) < 1))
  ) {
    fail();
  }
}

function validateSnapshot(snapshot: unknown): asserts snapshot is QueueRetryPrioritySnapshot {
  if (
    !isRecord(snapshot) ||
    !Array.isArray(snapshot.queues) ||
    !Array.isArray(snapshot.routes) ||
    snapshot.queues.length > MAX_QUEUES ||
    snapshot.routes.length > MAX_ROUTES
  ) {
    fail();
  }

  const queueIds = new Set<string>();
  for (const rawQueue of snapshot.queues) {
    if (
      !isRecord(rawQueue) ||
      !isValidText(rawQueue.id) ||
      queueIds.has(rawQueue.id) ||
      !isValidText(rawQueue.scheduling) ||
      (rawQueue.priorityOrder !== 'lower-is-higher' &&
        rawQueue.priorityOrder !== 'higher-is-higher' &&
        rawQueue.priorityOrder !== 'unknown')
    ) {
      fail();
    }
    queueIds.add(rawQueue.id);
    validateSource(rawQueue.source);
    if (rawQueue.priorities !== undefined) {
      if (!isRecord(rawQueue.priorities)) fail();
      const entries = Object.entries(rawQueue.priorities);
      if (entries.length > MAX_CLASSES) fail();
      for (const [className, priority] of entries) {
        if (!isValidText(className) || !isValidPriority(priority)) fail();
      }
    }
  }

  const routeIds = new Set<string>();
  for (const rawRoute of snapshot.routes) {
    if (
      !isRecord(rawRoute) ||
      !isValidText(rawRoute.id) ||
      routeIds.has(rawRoute.id) ||
      !isValidText(rawRoute.sourceQueueId) ||
      !isValidText(rawRoute.sourceClass) ||
      !isValidText(rawRoute.targetQueueId) ||
      !isValidText(rawRoute.targetClass)
    ) {
      fail();
    }
    routeIds.add(rawRoute.id);
    validateSource(rawRoute.source);
  }
}

function validateInput(input: unknown): asserts input is CompareQueueRetryPriorityInversionInput {
  if (!isRecord(input)) fail();
  validateSnapshot(input.base);
  validateSnapshot(input.head);
}

function readPriority(
  priorities: Readonly<Record<string, number>>,
  className: string,
): number | undefined {
  return Object.hasOwn(priorities, className) ? priorities[className] : undefined;
}

function isStrictlyAhead(
  a: number,
  b: number,
  order: Exclude<QueuePriorityOrder, 'unknown'>,
): boolean {
  return order === 'lower-is-higher' ? a < b : a > b;
}

function checkQueueComparable(
  queue: QueueRetryPriorityQueueConfig,
): QueueRetryInconclusiveReason | null {
  if (queue.scheduling === 'unknown') return 'unknown-scheduling';
  if (queue.scheduling !== 'strict-priority') return 'non-strict-scheduling';
  if (queue.priorityOrder === 'unknown') return 'unknown-priority-order';
  if (queue.priorities === undefined) return 'missing-priority-map';
  return null;
}

function collectSources(
  route: QueueRetryRoute,
  targetQueue: QueueRetryPriorityQueueConfig,
): readonly QueueRetryPrioritySource[] {
  const sources: QueueRetryPrioritySource[] = [];
  if (route.source !== undefined) {
    sources.push({
      file: route.source.file,
      ...(route.source.line === undefined ? {} : { line: route.source.line }),
    });
  }
  if (targetQueue.source !== undefined) {
    sources.push({
      file: targetQueue.source.file,
      ...(targetQueue.source.line === undefined ? {} : { line: targetQueue.source.line }),
    });
  }
  sources.sort((a, b) => cmp(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0));
  return sources;
}

function makeInconclusive(
  route: QueueRetryRoute,
  reason: QueueRetryInconclusiveReason,
): QueueRetryPriorityInconclusiveRoute {
  return {
    routeId: route.id,
    sourceQueueId: route.sourceQueueId,
    sourceClass: route.sourceClass,
    targetQueueId: route.targetQueueId,
    targetClass: route.targetClass,
    reason,
    evidenceLevel: 'model_inferred',
  };
}

/**
 * Compare normalized base and head queue/retry-route configurations to detect
 * retry routes whose target class moves strictly ahead of previously
 * higher-priority fresh classes under a declared strict priority ordering.
 *
 * Evidence is capped at `model_inferred`; no starvation, runtime delay, or
 * broker default assumptions are produced.
 */
export function compareQueueRetryPriorityInversion(
  input: CompareQueueRetryPriorityInversionInput,
): QueueRetryPriorityInversionResult {
  validateInput(input);

  const baseQueues = new Map(input.base.queues.map((q) => [q.id, q]));
  const headQueues = new Map(input.head.queues.map((q) => [q.id, q]));
  const baseRoutes = new Map(input.base.routes.map((r) => [r.id, r]));

  const findings: QueueRetryPriorityInversionFinding[] = [];
  const equalPriorityRouteIds: string[] = [];
  const inconclusiveRoutes: QueueRetryPriorityInconclusiveRoute[] = [];

  for (const headRoute of [...input.head.routes].sort((a, b) => cmp(a.id, b.id))) {
    const baseRoute = baseRoutes.get(headRoute.id);
    if (!baseRoute) {
      inconclusiveRoutes.push(makeInconclusive(headRoute, 'missing-base-route'));
      continue;
    }

    if (baseRoute.targetQueueId !== headRoute.targetQueueId) {
      inconclusiveRoutes.push(makeInconclusive(headRoute, 'target-queue-changed'));
      continue;
    }

    const baseTarget = baseQueues.get(baseRoute.targetQueueId);
    const headTarget = headQueues.get(headRoute.targetQueueId);
    if (!baseTarget || !headTarget) {
      inconclusiveRoutes.push(makeInconclusive(headRoute, 'missing-target-queue'));
      continue;
    }

    const baseIssue = checkQueueComparable(baseTarget);
    if (baseIssue !== null) {
      inconclusiveRoutes.push(makeInconclusive(headRoute, baseIssue));
      continue;
    }

    const headIssue = checkQueueComparable(headTarget);
    if (headIssue !== null) {
      inconclusiveRoutes.push(makeInconclusive(headRoute, headIssue));
      continue;
    }

    const baseOrder = baseTarget.priorityOrder as Exclude<QueuePriorityOrder, 'unknown'>;
    const headOrder = headTarget.priorityOrder as Exclude<QueuePriorityOrder, 'unknown'>;
    const basePriorities = baseTarget.priorities!;
    const headPriorities = headTarget.priorities!;

    const baseTargetPriority = readPriority(basePriorities, baseRoute.targetClass);
    const headTargetPriority = readPriority(headPriorities, headRoute.targetClass);
    if (baseTargetPriority === undefined || headTargetPriority === undefined) {
      inconclusiveRoutes.push(makeInconclusive(headRoute, 'missing-class-priority'));
      continue;
    }

    const crossedClasses: string[] = [];
    const equalPriorityClasses: string[] = [];

    for (const className of Object.keys(headPriorities).sort(cmp)) {
      const baseClassPriority = readPriority(basePriorities, className);
      if (baseClassPriority === undefined) continue;
      if (!isStrictlyAhead(baseClassPriority, baseTargetPriority, baseOrder)) continue;

      const headClassPriority = readPriority(headPriorities, className)!;
      if (isStrictlyAhead(headTargetPriority, headClassPriority, headOrder)) {
        crossedClasses.push(className);
      } else if (headTargetPriority === headClassPriority) {
        equalPriorityClasses.push(className);
      }
    }

    if (crossedClasses.length > 0) {
      findings.push({
        routeId: headRoute.id,
        sourceQueueId: headRoute.sourceQueueId,
        sourceClass: headRoute.sourceClass,
        targetQueueId: headRoute.targetQueueId,
        baseTargetClass: baseRoute.targetClass,
        headTargetClass: headRoute.targetClass,
        crossedClasses,
        equalPriorityClasses,
        evidenceLevel: 'model_inferred',
        sourceLocations: collectSources(headRoute, headTarget),
      });
    } else if (equalPriorityClasses.length > 0) {
      equalPriorityRouteIds.push(headRoute.id);
    }
  }

  findings.sort(
    (a, b) =>
      cmp(a.targetQueueId, b.targetQueueId) ||
      cmp(a.sourceQueueId, b.sourceQueueId) ||
      cmp(a.routeId, b.routeId),
  );
  equalPriorityRouteIds.sort(cmp);
  inconclusiveRoutes.sort((a, b) => cmp(a.routeId, b.routeId));

  return {
    validatorVersion: QUEUE_RETRY_PRIORITY_INVERSION_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    equalPriorityRouteIds,
    inconclusiveRoutes,
  };
}
