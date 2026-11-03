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
    .map(toResolutionEvent)
    .sort((left, right) => left.occurredAt.localeCompare(right.occurredAt));

  if (events.length === 0) {
    throw new Error(`finding ${findingId} has no lifecycle events`);
  }

  return FindingLifecycleSchema.parse({
    findingId,
    state: events[events.length - 1]!.toState,
    events,
  });
}
