import { NormalizationError } from './sarif.js';

/** Compares caller-normalized condition-notify sequences; it does not inspect or execute code. */
export const LOCK_CONDITION_NOTIFY_CARDINALITY_VERSION = '1.0.0';

const MAX_COHORTS = 200;
const MAX_WAITERS_PER_COHORT = 256;
const MAX_EVENTS_PER_COHORT = 256;
const MAX_EVENTS_PER_SEQUENCE = 2_000;
const MAX_FINDINGS = 200;
const MAX_INCONCLUSIVE = 200;
const MAX_ID_LENGTH = 256;
const MAX_PATH_LENGTH = 1024;

export interface NotifySourceLocation {
  readonly file: string;
  readonly line: number;
  readonly column?: number;
}

export type NotifyKind = 'broadcast' | 'single' | 'unknown';

export interface ConditionWaitCohort {
  /** Stable identifier for this caller-confirmed wait cohort across before and after. */
  readonly cohortId: string;
  /** Canonical identifier for the condition variable. */
  readonly conditionId: string;
  /**
   * Caller-supplied distinct waiter identifiers already waiting before notification.
   * Must be non-empty and unique within the cohort.
   */
  readonly waiterIds: readonly string[];
  /** True when the caller confirms the predicate is already true for every waiter in the cohort. */
  readonly predicateTrueForAll: boolean;
  /** True when the caller confirms no new waiters enter during the sequence. */
  readonly noNewWaiters: boolean;
}

export interface ConditionNotifyEvent {
  /** Stable identifier for the notification source site. */
  readonly siteId: string;
  readonly cohortId: string;
  readonly conditionId: string;
  /** Strict order of this event within the cohort's notification sequence. */
  readonly order: number;
  readonly kind: NotifyKind;
  readonly location: NotifySourceLocation;
}

export interface ConditionNotifySequence {
  /** False when the caller could not supply every relevant notification event up to the declared end. */
  readonly complete: boolean;
  readonly events: readonly ConditionNotifyEvent[];
}

export interface LockConditionNotifyCardinalityInput {
  readonly cohorts: readonly ConditionWaitCohort[];
  readonly before: ConditionNotifySequence;
  readonly after: ConditionNotifySequence;
}

export interface ConditionNotifyWitnessEvent {
  readonly siteId: string;
  readonly order: number;
  readonly kind: NotifyKind;
  readonly location: NotifySourceLocation;
}

export interface ConditionNotifyCardinalityFinding {
  readonly cohortId: string;
  readonly conditionId: string;
  readonly reason: 'broadcast-replaced-with-insufficient-singles';
  readonly waiterCount: number;
  readonly afterSingleCount: number;
  readonly uncoveredCount: number;
  readonly sourceSiteId: string;
  readonly sourceLocation: NotifySourceLocation;
  readonly beforeEvents: readonly ConditionNotifyWitnessEvent[];
  readonly afterEvents: readonly ConditionNotifyWitnessEvent[];
  readonly evidenceLevel: 'model_inferred';
}

export type ConditionNotifyInconclusiveReason =
  'incomplete-sequence' | 'incomplete-cohort' | 'ambiguous-wake-semantics' | 'output-truncated';

export interface ConditionNotifyCardinalityInconclusive {
  readonly cohortId?: string;
  readonly conditionId?: string;
  readonly reason: ConditionNotifyInconclusiveReason;
}

export interface LockConditionNotifyCardinalityReport {
  readonly checkerVersion: typeof LOCK_CONDITION_NOTIFY_CARDINALITY_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly ConditionNotifyCardinalityFinding[];
  readonly inconclusive: readonly ConditionNotifyCardinalityInconclusive[];
  readonly truncated: boolean;
  readonly summary: string;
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

function isNotifyKind(value: unknown): value is NotifyKind {
  return value === 'broadcast' || value === 'single' || value === 'unknown';
}

function normalizeLocation(value: unknown): NotifySourceLocation {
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

interface NormalizedCohort {
  readonly cohortId: string;
  readonly conditionId: string;
  readonly waiterCount: number;
  readonly predicateTrueForAll: boolean;
  readonly noNewWaiters: boolean;
}

function normalizeCohorts(value: unknown): Map<string, NormalizedCohort> {
  if (!Array.isArray(value) || value.length > MAX_COHORTS) return invalid();
  const cohorts = new Map<string, NormalizedCohort>();
  for (const raw of value) {
    if (
      !isRecord(raw) ||
      !isId(raw.cohortId) ||
      cohorts.has(raw.cohortId) ||
      !isId(raw.conditionId) ||
      typeof raw.predicateTrueForAll !== 'boolean' ||
      typeof raw.noNewWaiters !== 'boolean' ||
      !Array.isArray(raw.waiterIds) ||
      raw.waiterIds.length === 0 ||
      raw.waiterIds.length > MAX_WAITERS_PER_COHORT
    ) {
      return invalid();
    }
    const waiters = new Set<string>();
    for (const waiterId of raw.waiterIds) {
      if (!isId(waiterId) || waiters.has(waiterId)) return invalid();
      waiters.add(waiterId);
    }
    cohorts.set(raw.cohortId, {
      cohortId: raw.cohortId,
      conditionId: raw.conditionId,
      waiterCount: waiters.size,
      predicateTrueForAll: raw.predicateTrueForAll,
      noNewWaiters: raw.noNewWaiters,
    });
  }
  return cohorts;
}

function normalizeSequence(
  value: unknown,
  cohorts: ReadonlyMap<string, NormalizedCohort>,
): { complete: boolean; byCohort: Map<string, ConditionNotifyEvent[]> } {
  if (
    !isRecord(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.events) ||
    value.events.length > MAX_EVENTS_PER_SEQUENCE
  ) {
    return invalid();
  }
  const byCohort = new Map<string, ConditionNotifyEvent[]>();
  const ordersByCohort = new Map<string, Set<number>>();

  for (const raw of value.events) {
    if (
      !isRecord(raw) ||
      !isId(raw.siteId) ||
      !isId(raw.cohortId) ||
      !isId(raw.conditionId) ||
      !Number.isSafeInteger(raw.order) ||
      (raw.order as number) < 0 ||
      !isNotifyKind(raw.kind)
    ) {
      return invalid();
    }
    const cohort = cohorts.get(raw.cohortId);
    if (!cohort || cohort.conditionId !== raw.conditionId) return invalid();

    let events = byCohort.get(raw.cohortId);
    if (!events) {
      events = [];
      byCohort.set(raw.cohortId, events);
    }
    if (events.length >= MAX_EVENTS_PER_COHORT) return invalid();

    let orders = ordersByCohort.get(raw.cohortId);
    if (!orders) {
      orders = new Set<number>();
      ordersByCohort.set(raw.cohortId, orders);
    }
    if (orders.has(raw.order as number)) return invalid();
    orders.add(raw.order as number);

    events.push({
      siteId: raw.siteId,
      cohortId: raw.cohortId,
      conditionId: raw.conditionId,
      order: raw.order as number,
      kind: raw.kind,
      location: normalizeLocation(raw.location),
    });
  }

  for (const events of byCohort.values()) {
    events.sort((a, b) => a.order - b.order || compareText(a.siteId, b.siteId));
  }

  return { complete: value.complete, byCohort };
}

function toWitnessEvent(event: ConditionNotifyEvent): ConditionNotifyWitnessEvent {
  return Object.freeze({
    siteId: event.siteId,
    order: event.order,
    kind: event.kind,
    location: Object.freeze({ ...event.location }),
  });
}

/**
 * Compares caller-confirmed condition wait cohorts across before and after notification
 * sequences. Flags a broadcast replaced by too few single notifications before the
 * declared end of the sequence. Results are bounded, deterministic, model-inferred
 * witnesses only; they do not claim a deadlock or execute concurrent customer code.
 */
export function compareLockConditionNotifyCardinality(
  input: LockConditionNotifyCardinalityInput,
): LockConditionNotifyCardinalityReport {
  if (!isRecord(input)) return invalid();
  const cohorts = normalizeCohorts(input.cohorts);
  const before = normalizeSequence(input.before, cohorts);
  const after = normalizeSequence(input.after, cohorts);

  if (!before.complete || !after.complete) {
    return Object.freeze({
      checkerVersion: LOCK_CONDITION_NOTIFY_CARDINALITY_VERSION,
      evidenceLevel: 'model_inferred',
      findings: Object.freeze([]),
      inconclusive: Object.freeze([Object.freeze({ reason: 'incomplete-sequence' })]),
      truncated: false,
      summary:
        'Condition notification sequence is incomplete; no notify cardinality conclusion can be drawn.',
    });
  }

  const findings: ConditionNotifyCardinalityFinding[] = [];
  const inconclusive: ConditionNotifyCardinalityInconclusive[] = [];

  const sortedCohorts = [...cohorts.values()].sort(
    (a, b) => compareText(a.cohortId, b.cohortId) || compareText(a.conditionId, b.conditionId),
  );

  for (const cohort of sortedCohorts) {
    if (!cohort.predicateTrueForAll || !cohort.noNewWaiters) {
      inconclusive.push({
        cohortId: cohort.cohortId,
        conditionId: cohort.conditionId,
        reason: 'incomplete-cohort',
      });
      continue;
    }

    const beforeEvents = before.byCohort.get(cohort.cohortId) ?? [];
    const afterEvents = after.byCohort.get(cohort.cohortId) ?? [];

    if (
      beforeEvents.some((event) => event.kind === 'unknown') ||
      afterEvents.some((event) => event.kind === 'unknown')
    ) {
      inconclusive.push({
        cohortId: cohort.cohortId,
        conditionId: cohort.conditionId,
        reason: 'ambiguous-wake-semantics',
      });
      continue;
    }

    const beforeBroadcast = beforeEvents.find((event) => event.kind === 'broadcast');
    if (!beforeBroadcast) continue;

    if (afterEvents.some((event) => event.kind === 'broadcast')) continue;

    const afterSingleCount = afterEvents.filter((event) => event.kind === 'single').length;
    if (afterSingleCount >= cohort.waiterCount) continue;

    const attribution = afterEvents[0] ?? beforeBroadcast;
    findings.push(
      Object.freeze({
        cohortId: cohort.cohortId,
        conditionId: cohort.conditionId,
        reason: 'broadcast-replaced-with-insufficient-singles',
        waiterCount: cohort.waiterCount,
        afterSingleCount,
        uncoveredCount: cohort.waiterCount - afterSingleCount,
        sourceSiteId: attribution.siteId,
        sourceLocation: Object.freeze({ ...attribution.location }),
        beforeEvents: Object.freeze(beforeEvents.map(toWitnessEvent)),
        afterEvents: Object.freeze(afterEvents.map(toWitnessEvent)),
        evidenceLevel: 'model_inferred',
      }),
    );
  }

  findings.sort(
    (a, b) => compareText(a.cohortId, b.cohortId) || compareText(a.conditionId, b.conditionId),
  );
  inconclusive.sort(
    (a, b) =>
      compareText(a.cohortId ?? '', b.cohortId ?? '') ||
      compareText(a.conditionId ?? '', b.conditionId ?? '') ||
      compareText(a.reason, b.reason),
  );

  let truncated = false;
  let boundedFindings = findings;
  if (boundedFindings.length > MAX_FINDINGS) {
    boundedFindings = boundedFindings.slice(0, MAX_FINDINGS);
    truncated = true;
  }

  let boundedInconclusive = inconclusive;
  if (truncated) {
    boundedInconclusive = boundedInconclusive.slice(0, MAX_INCONCLUSIVE - 1);
    boundedInconclusive.push({ reason: 'output-truncated' });
  } else if (boundedInconclusive.length > MAX_INCONCLUSIVE) {
    boundedInconclusive = boundedInconclusive.slice(0, MAX_INCONCLUSIVE - 1);
    boundedInconclusive.push({ reason: 'output-truncated' });
    truncated = true;
  }

  const summary =
    boundedFindings.length === 0
      ? 'No broadcast-to-insufficient-single notification regression was observed across confirmed wait cohorts.'
      : `Observed ${boundedFindings.length} condition wait cohort${boundedFindings.length === 1 ? '' : 's'} where a broadcast was replaced with fewer single notifications than waiting threads (model-inferred witness only).`;

  return Object.freeze({
    checkerVersion: LOCK_CONDITION_NOTIFY_CARDINALITY_VERSION,
    evidenceLevel: 'model_inferred',
    findings: Object.freeze(boundedFindings),
    inconclusive: Object.freeze(boundedInconclusive.map((entry) => Object.freeze({ ...entry }))),
    truncated,
    summary,
  });
}
