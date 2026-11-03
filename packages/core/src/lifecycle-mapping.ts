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
  occurredAt: z.union([z.string().datetime(), z.date()]),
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
  occurred_at: z.union([z.string().datetime(), z.date()]),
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
  });
}

function normalizePersistedEvent(row: unknown): ResolutionEvent {
  if (typeof row === 'object' && row !== null && 'finding_id' in row) {
    return fromPersistedLifecycleRow(row);
  }
  return toResolutionEvent(row);
}

/**
 * Rebuild and validate the core lifecycle from persisted rows. The rows are ordered by
 * their event timestamp; the lifecycle schema then proves the chain starts at detected,
 * is continuous and ends at the returned state.
 */
export function reconstructFindingLifecycle(
  findingId: string,
  rows: readonly unknown[],
): FindingLifecycle {
  const events = rows
    .map(normalizePersistedEvent)
    .sort((left, right) => Date.parse(left.occurredAt) - Date.parse(right.occurredAt));

  if (events.length === 0) {
    throw new Error(`finding ${findingId} has no lifecycle events`);
  }

  return FindingLifecycleSchema.parse({
    findingId,
    state: events[events.length - 1]!.toState,
    events,
  });
}
