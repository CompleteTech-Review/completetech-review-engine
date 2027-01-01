import { NormalizationError } from './sarif.js';

/**
 * Compares caller-normalized condition wait and notify paths offline; it does not
 * inspect source code, execute concurrent programs, or prove a hang or deadlock.
 */
export const LOCK_CONDITION_BROADCAST_ROUTING_VERSION = '1.0.0';

const MAX_WAITS = 2_000;
const MAX_TRANSITIONS = 2_000;
const MAX_PREDICATES_PER_TRANSITION = 64;
const MAX_NOTIFICATIONS = 5_000;
const MAX_CORRESPONDENCES = 1_000;
const MAX_DIAGNOSTICS = 200;
const MAX_ID_LENGTH = 256;
const MAX_PATH_LENGTH = 1_024;

export type ConditionNotifyKind = 'signal' | 'broadcast';

export interface ConditionSourceLocation {
  readonly file: string;
  readonly line: number;
  readonly column?: number;
}

export interface ConditionWaitSite {
  readonly waitId: string;
  readonly lockId: string;
  readonly conditionId: string;
  readonly predicateId: string;
  readonly location: ConditionSourceLocation;
}

export interface ConditionTransition {
  readonly transitionId: string;
  readonly predicateIds: readonly string[];
}

export interface ConditionNotifySite {
  readonly notifyId: string;
  readonly transitionId: string;
  readonly lockId: string;
  readonly conditionId: string;
  readonly kind: ConditionNotifyKind;
  readonly location: ConditionSourceLocation;
}

export interface ConditionRoutingInventory {
  /** False when the caller could not supply every relevant wait, transition, or notify path. */
  readonly complete: boolean;
  readonly waits: readonly ConditionWaitSite[];
  readonly transitions: readonly ConditionTransition[];
  readonly notifications: readonly ConditionNotifySite[];
}

export interface ConditionCorrespondence {
  readonly beforeConditionId: string;
  readonly afterConditionId: string;
}

export interface LockConditionBroadcastRoutingInput {
  readonly before: ConditionRoutingInventory;
  readonly after: ConditionRoutingInventory;
  readonly conditionCorrespondence?: readonly ConditionCorrespondence[];
}

export type ConditionRoutingLossKind =
  'routed-to-other-condition-same-lock' | 'routed-to-other-condition' | 'notification-removed';

export interface ChangedNotificationWitness {
  readonly notifyId: string;
  readonly lockId: string;
  readonly conditionId: string;
  readonly kind: ConditionNotifyKind;
  readonly location: ConditionSourceLocation;
}

export type LockConditionBroadcastRoutingDiagnostic =
  | {
      readonly code: 'lost-matching-notification';
      readonly routingKind: ConditionRoutingLossKind;
      readonly sharedLock: boolean;
      /** Loss of a matching notification is not proof that a hang or deadlock will occur. */
      readonly provenHang: false;
      readonly evidenceLevel: 'model_inferred';
      readonly waitId: string;
      readonly lockId: string;
      readonly conditionId: string;
      readonly predicateId: string;
      readonly transitionId: string;
      readonly waitLocation: ConditionSourceLocation;
      readonly beforeNotificationLocations: readonly ConditionSourceLocation[];
      readonly changedNotifications: readonly ChangedNotificationWitness[];
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'incomplete-inventory';
      readonly evidenceLevel: 'model_inferred';
    };

export interface LockConditionBroadcastRoutingReport {
  readonly checkerVersion: typeof LOCK_CONDITION_BROADCAST_ROUTING_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly truncated: boolean;
  readonly diagnostics: readonly LockConditionBroadcastRoutingDiagnostic[];
  readonly summary: string;
}

interface NormalizedInventory {
  readonly complete: boolean;
  readonly waits: ConditionWaitSite[];
  readonly transitions: Map<string, Set<string>>;
  readonly notificationsByTransition: Map<string, ConditionNotifySite[]>;
}

const invalid = (): never => {
  throw new NormalizationError('invalid_input');
};

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= MAX_ID_LENGTH &&
    !hasControlCharacter(value)
  );
}

function isValidPath(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_PATH_LENGTH ||
    value.startsWith('/') ||
    value.includes('\\') ||
    hasControlCharacter(value)
  ) {
    return false;
  }
  return value
    .split('/')
    .every((segment) => segment.length > 0 && segment !== '.' && segment !== '..');
}

function compareLocation(a: ConditionSourceLocation, b: ConditionSourceLocation): number {
  return compareText(a.file, b.file) || a.line - b.line || (a.column ?? 0) - (b.column ?? 0);
}

function freezeLocation(loc: ConditionSourceLocation): ConditionSourceLocation {
  return Object.freeze(
    loc.column === undefined
      ? { file: loc.file, line: loc.line }
      : { file: loc.file, line: loc.line, column: loc.column },
  );
}

function normalizeLocation(value: unknown): ConditionSourceLocation {
  if (!isRecord(value) || !isValidPath(value.file)) return invalid();
  if (!Number.isSafeInteger(value.line) || (value.line as number) < 1) return invalid();
  if (
    value.column !== undefined &&
    (!Number.isSafeInteger(value.column) || (value.column as number) < 1)
  ) {
    return invalid();
  }
  return value.column === undefined
    ? { file: value.file, line: value.line as number }
    : { file: value.file, line: value.line as number, column: value.column as number };
}

function normalizeCorrespondence(value: unknown): {
  beforeToAfter: Map<string, string>;
  afterToBefore: Map<string, string>;
} {
  const beforeToAfter = new Map<string, string>();
  const afterToBefore = new Map<string, string>();
  if (value === undefined) return { beforeToAfter, afterToBefore };
  if (!Array.isArray(value) || value.length > MAX_CORRESPONDENCES) return invalid();

  for (const raw of value) {
    if (!isRecord(raw) || !isId(raw.beforeConditionId) || !isId(raw.afterConditionId)) {
      return invalid();
    }
    if (beforeToAfter.has(raw.beforeConditionId) || afterToBefore.has(raw.afterConditionId)) {
      return invalid();
    }
    beforeToAfter.set(raw.beforeConditionId, raw.afterConditionId);
    afterToBefore.set(raw.afterConditionId, raw.beforeConditionId);
  }
  return { beforeToAfter, afterToBefore };
}

function normalizeInventory(value: unknown): NormalizedInventory {
  if (
    !isRecord(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.waits) ||
    value.waits.length > MAX_WAITS ||
    !Array.isArray(value.transitions) ||
    value.transitions.length > MAX_TRANSITIONS ||
    !Array.isArray(value.notifications) ||
    value.notifications.length > MAX_NOTIFICATIONS
  ) {
    return invalid();
  }

  const seenWaitIds = new Set<string>();
  const waits: ConditionWaitSite[] = [];
  for (const raw of value.waits) {
    if (
      !isRecord(raw) ||
      !isId(raw.waitId) ||
      seenWaitIds.has(raw.waitId) ||
      !isId(raw.lockId) ||
      !isId(raw.conditionId) ||
      !isId(raw.predicateId)
    ) {
      return invalid();
    }
    seenWaitIds.add(raw.waitId);
    waits.push({
      waitId: raw.waitId,
      lockId: raw.lockId,
      conditionId: raw.conditionId,
      predicateId: raw.predicateId,
      location: normalizeLocation(raw.location),
    });
  }

  const transitions = new Map<string, Set<string>>();
  for (const raw of value.transitions) {
    if (
      !isRecord(raw) ||
      !isId(raw.transitionId) ||
      transitions.has(raw.transitionId) ||
      !Array.isArray(raw.predicateIds) ||
      raw.predicateIds.length > MAX_PREDICATES_PER_TRANSITION
    ) {
      return invalid();
    }
    const predicateIds = new Set<string>();
    for (const rawPredicateId of raw.predicateIds) {
      if (!isId(rawPredicateId) || predicateIds.has(rawPredicateId)) return invalid();
      predicateIds.add(rawPredicateId);
    }
    transitions.set(raw.transitionId, predicateIds);
  }

  const seenNotifyIds = new Set<string>();
  const notificationsByTransition = new Map<string, ConditionNotifySite[]>();
  for (const raw of value.notifications) {
    if (
      !isRecord(raw) ||
      !isId(raw.notifyId) ||
      seenNotifyIds.has(raw.notifyId) ||
      !isId(raw.transitionId) ||
      !transitions.has(raw.transitionId) ||
      !isId(raw.lockId) ||
      !isId(raw.conditionId) ||
      (raw.kind !== 'signal' && raw.kind !== 'broadcast')
    ) {
      return invalid();
    }
    seenNotifyIds.add(raw.notifyId);
    const site: ConditionNotifySite = {
      notifyId: raw.notifyId,
      transitionId: raw.transitionId,
      lockId: raw.lockId,
      conditionId: raw.conditionId,
      kind: raw.kind,
      location: normalizeLocation(raw.location),
    };
    const list = notificationsByTransition.get(raw.transitionId);
    if (list) list.push(site);
    else notificationsByTransition.set(raw.transitionId, [site]);
  }

  waits.sort(
    (a, b) =>
      compareText(a.lockId, b.lockId) ||
      compareText(a.conditionId, b.conditionId) ||
      compareText(a.predicateId, b.predicateId) ||
      compareText(a.waitId, b.waitId),
  );
  for (const list of notificationsByTransition.values()) {
    list.sort(
      (a, b) =>
        compareText(a.notifyId, b.notifyId) ||
        compareText(a.lockId, b.lockId) ||
        compareText(a.conditionId, b.conditionId) ||
        compareLocation(a.location, b.location),
    );
  }

  return {
    complete: value.complete,
    waits,
    transitions,
    notificationsByTransition,
  };
}

function waitPopulationKey(lockId: string, canonicalConditionId: string, predicateId: string) {
  return JSON.stringify([lockId, canonicalConditionId, predicateId]);
}

function dedupeLocations(locations: readonly ConditionSourceLocation[]): ConditionSourceLocation[] {
  const seen = new Set<string>();
  const result: ConditionSourceLocation[] = [];
  for (const loc of [...locations].sort(compareLocation)) {
    const key = JSON.stringify([loc.file, loc.line, loc.column ?? null]);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(freezeLocation(loc));
  }
  return result;
}

/**
 * Compares caller-normalized condition waits, transitions, and notifications before and after.
 * Flags lost matching notifications only when both inventories are complete and the previously
 * covered transition still occurs for the same predicate. Results are model-inferred source
 * witnesses only; they do not execute concurrent programs or prove a hang or deadlock.
 */
export function compareLockConditionBroadcastRouting(
  input: LockConditionBroadcastRoutingInput,
): LockConditionBroadcastRoutingReport {
  if (!isRecord(input)) return invalid();
  const before = normalizeInventory(input.before);
  const after = normalizeInventory(input.after);
  const { beforeToAfter, afterToBefore } = normalizeCorrespondence(input.conditionCorrespondence);

  if (!before.complete || !after.complete) {
    return Object.freeze({
      checkerVersion: LOCK_CONDITION_BROADCAST_ROUTING_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      truncated: false,
      diagnostics: Object.freeze([
        Object.freeze({
          code: 'inconclusive' as const,
          reason: 'incomplete-inventory' as const,
          evidenceLevel: 'model_inferred' as const,
        }),
      ]),
      summary:
        'Condition wait or notification inventory is incomplete; no broadcast routing conclusion can be drawn.',
    });
  }

  const canonicalAfterCondition = (conditionId: string): string => {
    const mapped = afterToBefore.get(conditionId);
    if (mapped !== undefined) return mapped;
    // Prevent an unmapped old name from colliding with a condition explicitly renamed away.
    return beforeToAfter.has(conditionId) ? `\u0000unmapped:${conditionId}` : conditionId;
  };

  const beforeWaitPopulations = new Set<string>(
    before.waits.map((wait) => waitPopulationKey(wait.lockId, wait.conditionId, wait.predicateId)),
  );

  // Index previously covered (lockId, conditionId, predicateId) -> transitionId -> matching notifications.
  const beforeCoverage = new Map<string, Map<string, ConditionNotifySite[]>>();
  for (const [transitionId, predicateIds] of before.transitions) {
    const notifications = before.notificationsByTransition.get(transitionId) ?? [];
    if (notifications.length === 0) continue;
    for (const predicateId of predicateIds) {
      for (const notify of notifications) {
        const key = waitPopulationKey(notify.lockId, notify.conditionId, predicateId);
        if (!beforeWaitPopulations.has(key)) continue;
        let byTransition = beforeCoverage.get(key);
        if (!byTransition) {
          byTransition = new Map();
          beforeCoverage.set(key, byTransition);
        }
        const list = byTransition.get(transitionId);
        if (list) list.push(notify);
        else byTransition.set(transitionId, [notify]);
      }
    }
  }

  const diagnostics: LockConditionBroadcastRoutingDiagnostic[] = [];

  for (const wait of after.waits) {
    const canonicalConditionId = canonicalAfterCondition(wait.conditionId);
    const key = waitPopulationKey(wait.lockId, canonicalConditionId, wait.predicateId);
    const coveredBy = beforeCoverage.get(key);
    if (!coveredBy) continue;

    const transitionIds = [...coveredBy.keys()].sort(compareText);
    for (const transitionId of transitionIds) {
      const afterPredicates = after.transitions.get(transitionId);
      if (!afterPredicates || !afterPredicates.has(wait.predicateId)) continue;

      const afterNotifications = after.notificationsByTransition.get(transitionId) ?? [];
      const retained = afterNotifications.some(
        (notify) =>
          notify.lockId === wait.lockId &&
          canonicalAfterCondition(notify.conditionId) === canonicalConditionId,
      );
      if (retained) continue;

      const sharedLock = afterNotifications.some((notify) => notify.lockId === wait.lockId);
      const routingKind: ConditionRoutingLossKind =
        afterNotifications.length === 0
          ? 'notification-removed'
          : sharedLock
            ? 'routed-to-other-condition-same-lock'
            : 'routed-to-other-condition';

      const beforeMatches = coveredBy.get(transitionId)!;
      diagnostics.push(
        Object.freeze({
          code: 'lost-matching-notification' as const,
          routingKind,
          sharedLock,
          provenHang: false as const,
          evidenceLevel: 'model_inferred' as const,
          waitId: wait.waitId,
          lockId: wait.lockId,
          conditionId: wait.conditionId,
          predicateId: wait.predicateId,
          transitionId,
          waitLocation: freezeLocation(wait.location),
          beforeNotificationLocations: Object.freeze(
            dedupeLocations(beforeMatches.map((notify) => notify.location)),
          ),
          changedNotifications: Object.freeze(
            afterNotifications.map((notify) =>
              Object.freeze({
                notifyId: notify.notifyId,
                lockId: notify.lockId,
                conditionId: notify.conditionId,
                kind: notify.kind,
                location: freezeLocation(notify.location),
              }),
            ),
          ),
        }),
      );
    }
  }

  diagnostics.sort((a, b) => {
    if (a.code !== b.code) return compareText(a.code, b.code);
    if (a.code === 'inconclusive' || b.code === 'inconclusive') return 0;
    return (
      compareText(a.lockId, b.lockId) ||
      compareText(a.conditionId, b.conditionId) ||
      compareText(a.predicateId, b.predicateId) ||
      compareText(a.transitionId, b.transitionId) ||
      compareText(a.waitId, b.waitId)
    );
  });

  const truncated = diagnostics.length > MAX_DIAGNOSTICS;
  const boundedDiagnostics = truncated ? diagnostics.slice(0, MAX_DIAGNOSTICS) : diagnostics;
  const summary =
    boundedDiagnostics.length === 0
      ? 'No lost matching condition notification was observed across complete inventories.'
      : `Observed ${boundedDiagnostics.length} lost matching condition notification${boundedDiagnostics.length === 1 ? '' : 's'} (model-inferred signal loss, not a proven hang).`;

  return Object.freeze({
    checkerVersion: LOCK_CONDITION_BROADCAST_ROUTING_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    truncated,
    diagnostics: Object.freeze(boundedDiagnostics),
    summary,
  });
}
