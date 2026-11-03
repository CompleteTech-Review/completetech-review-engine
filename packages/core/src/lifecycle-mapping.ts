import { z } from 'zod';
import {
  FindingLifecycleSchema,
  FindingLifecycleStateSchema,
  ResolutionActorTypeSchema,
  ResolutionEventSchema,
  ResolutionEventTypeSchema,
  type FindingLifecycle,
  type ResolutionEvent,
} from './lifecycle.js';
import { compareCodepoints } from './ordering.js';

/**
 * The shape a resolution_events lifecycle row takes when read back from PostgreSQL.
 * `occurred_at` is a timestamptz, which pg returns as a Date; callers may also pass the
 * ISO string form.
 */
export const PersistedLifecycleEventSchema = z.object({
  findingId: z.string().min(1),
  eventType: ResolutionEventTypeSchema,
  fromState: FindingLifecycleStateSchema.nullable(),
  toState: FindingLifecycleStateSchema,
  actorType: ResolutionActorTypeSchema,
  actorId: z.string().min(1),
  reason: z.string().min(1).nullable().optional(),
  occurredAt: z.union([z.string().datetime({ offset: true }), z.date()]),
  epoch: z.number().int().positive().default(1),
});
export type PersistedLifecycleEvent = z.infer<typeof PersistedLifecycleEventSchema>;

/** The snake_case shape returned by a pg query over resolution_events. */
export const PersistedLifecycleRowSchema = z.object({
  finding_id: z.string().min(1),
  event_type: ResolutionEventTypeSchema,
  from_lifecycle_state: FindingLifecycleStateSchema.nullable(),
  to_lifecycle_state: FindingLifecycleStateSchema,
  actor_type: ResolutionActorTypeSchema,
  actor_id: z.string().min(1),
  reason: z.string().nullable().optional(),
  occurred_at: z.union([z.string().datetime({ offset: true }), z.date()]),
  epoch: z.number().int().positive().default(1),
});
export type PersistedLifecycleRow = z.infer<typeof PersistedLifecycleRowSchema>;

export function toResolutionEvent(input: unknown): ResolutionEvent {
  const parsed = PersistedLifecycleEventSchema.parse(input);
  return ResolutionEventSchema.parse({
    findingId: parsed.findingId,
    fromState: parsed.fromState,
    toState: parsed.toState,
    eventType: parsed.eventType,
    actorType: parsed.actorType,
    actorId: parsed.actorId,
    reason: parsed.reason ?? undefined,
    occurredAt:
      parsed.occurredAt instanceof Date ? parsed.occurredAt.toISOString() : parsed.occurredAt,
    epoch: parsed.epoch,
  });
}

export function fromResolutionEvent(event: ResolutionEvent): PersistedLifecycleEvent {
  return PersistedLifecycleEventSchema.parse({
    ...event,
    reason: event.reason ?? null,
  });
}

export function fromPersistedLifecycleRow(input: unknown): ResolutionEvent {
  const row = PersistedLifecycleRowSchema.parse(input);
  return ResolutionEventSchema.parse({
    findingId: row.finding_id,
    eventType: row.event_type,
    fromState: row.from_lifecycle_state,
    toState: row.to_lifecycle_state,
    actorType: row.actor_type,
    actorId: row.actor_id,
    reason:
      row.reason === undefined || row.reason === null || row.reason === '' ? undefined : row.reason,
    occurredAt: row.occurred_at instanceof Date ? row.occurred_at.toISOString() : row.occurred_at,
    epoch: row.epoch,
  });
}

export function toPersistedLifecycleRow(event: ResolutionEvent): PersistedLifecycleRow {
  return PersistedLifecycleRowSchema.parse({
    finding_id: event.findingId,
    event_type: event.eventType,
    from_lifecycle_state: event.fromState,
    to_lifecycle_state: event.toState,
    actor_type: event.actorType,
    actor_id: event.actorId,
    reason: event.reason ?? null,
    occurred_at: event.occurredAt,
    epoch: event.epoch,
  });
}

function hasLifecycleTarget(row: unknown): boolean {
  if (typeof row !== 'object' || row === null) {
    return true;
  }
  if ('to_lifecycle_state' in row) {
    return (row as { to_lifecycle_state: unknown }).to_lifecycle_state !== null;
  }
  if ('toState' in row) {
    return (row as { toState: unknown }).toState !== null;
  }
  return true;
}

function normalizePersistedEvent(row: unknown): ResolutionEvent {
  if (typeof row === 'object' && row !== null && 'finding_id' in row) {
    return fromPersistedLifecycleRow(row);
  }
  return toResolutionEvent(row);
}

/**
 * Order events that share a timestamp and epoch by following the state chain: starting
 * from the previous event's `toState`, repeatedly take the remaining event whose
 * `fromState` matches the cursor. Candidates are pre-sorted by event type, then actor id
 * (codepoint order), so chain selection is deterministic. When no remaining event
 * continues the chain — an incomplete or mixed batch — those events keep the
 * deterministic pre-sort order and are appended without being cross-ordered against
 * other timestamp groups.
 */
function orderTiedEvents(
  group: readonly ResolutionEvent[],
  previousToState: ResolutionEvent['fromState'],
): ResolutionEvent[] {
  const remaining = [...group].sort((left, right) => {
    const type = compareCodepoints(left.eventType, right.eventType);
    return type !== 0 ? type : compareCodepoints(left.actorId, right.actorId);
  });
  const ordered: ResolutionEvent[] = [];
  let cursor = previousToState;
  while (remaining.length > 0) {
    const index = remaining.findIndex((event) => event.fromState === cursor);
    if (index < 0) {
      return [...ordered, ...remaining];
    }
    const [next] = remaining.splice(index, 1);
    if (next === undefined) {
      break;
    }
    ordered.push(next);
    cursor = next.toState;
  }
  return ordered;
}

/**
 * Rebuild and validate the core lifecycle from persisted rows. Status-only rows are
 * ignored. Events are first ordered by timestamp and epoch; events that still tie are
 * chain-ordered by following `fromState` to `toState`, with event type and actor as a
 * deterministic tie-break. The lifecycle schema proves the chain starts at epoch 1, every
 * epoch starts at detected, transitions are continuous and the current state/epoch match
 * the final event. Previous epochs are preserved.
 */
export function reconstructFindingLifecycle(
  findingId: string,
  rows: readonly unknown[],
): FindingLifecycle {
  const events = rows
    .filter(hasLifecycleTarget)
    .map(normalizePersistedEvent)
    .map((event, index) => ({ event, index }))
    .sort((left, right) => {
      const time = Date.parse(left.event.occurredAt) - Date.parse(right.event.occurredAt);
      if (time !== 0) {
        return time;
      }
      if (left.event.epoch !== right.event.epoch) {
        return left.event.epoch - right.event.epoch;
      }
      return left.index - right.index;
    })
    .map(({ event }) => event);

  if (events.length === 0) {
    throw new Error(`finding ${findingId} has no lifecycle events`);
  }

  const ordered: ResolutionEvent[] = [];
  let index = 0;
  while (index < events.length) {
    const first = events[index]!;
    const firstTime = Date.parse(first.occurredAt);
    let end = index + 1;
    while (
      end < events.length &&
      Date.parse(events[end]!.occurredAt) === firstTime &&
      events[end]!.epoch === first.epoch
    ) {
      end += 1;
    }
    const previous = ordered[ordered.length - 1];
    const previousToState =
      previous === undefined || previous.epoch !== first.epoch ? null : previous.toState;
    ordered.push(...orderTiedEvents(events.slice(index, end), previousToState));
    index = end;
  }

  const last = ordered[ordered.length - 1]!;
  return FindingLifecycleSchema.parse({
    findingId,
    state: last.toState,
    epoch: last.epoch,
    events: ordered,
  });
}
