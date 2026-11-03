import { z } from 'zod';

/**
 * The finding lifecycle from §17. A finding is detected, verified, then confirmed,
 * rejected or disputed, published to GitHub, and finally resolved. Every transition
 * appends exactly one ResolutionEvent so the history is a traceable chain.
 */
export const FindingLifecycleStateSchema = z.enum([
  'detected',
  'verification',
  'confirmed',
  'rejected',
  'disputed',
  'published',
  'resolved',
]);
export type FindingLifecycleState = z.infer<typeof FindingLifecycleStateSchema>;

export const ResolutionEventTypeSchema = z.enum([
  'detected',
  'verification_started',
  'confirmed',
  'rejected',
  'disputed',
  'published',
  'resolved',
]);
export type ResolutionEventType = z.infer<typeof ResolutionEventTypeSchema>;

export const ResolutionActorTypeSchema = z.enum(['agent', 'user', 'system', 'github_app']);
export type ResolutionActorType = z.infer<typeof ResolutionActorTypeSchema>;

export const ResolutionEventSchema = z.object({
  findingId: z.string().min(1),
  fromState: FindingLifecycleStateSchema.nullable(),
  toState: FindingLifecycleStateSchema,
  eventType: ResolutionEventTypeSchema,
  actorType: ResolutionActorTypeSchema,
  actorId: z.string().min(1),
  reason: z.string().min(1).optional(),
  occurredAt: z.string().datetime({ offset: true }),
  /** Lifecycle epoch; a reopen starts a new epoch at `previous + 1`. */
  epoch: z.number().int().positive().default(1),
});
export type ResolutionEvent = z.infer<typeof ResolutionEventSchema>;

const ALLOWED_TRANSITIONS: Record<FindingLifecycleState, readonly FindingLifecycleState[]> = {
  detected: ['verification'],
  verification: ['confirmed', 'rejected', 'disputed'],
  confirmed: ['published', 'disputed', 'resolved'],
  rejected: ['resolved'],
  disputed: ['confirmed', 'rejected', 'resolved'],
  published: ['resolved', 'disputed'],
  resolved: [],
};

const EVENT_FOR_STATE: Record<FindingLifecycleState, ResolutionEventType> = {
  detected: 'detected',
  verification: 'verification_started',
  confirmed: 'confirmed',
  rejected: 'rejected',
  disputed: 'disputed',
  published: 'published',
  resolved: 'resolved',
};

export const FindingLifecycleSchema = z
  .object({
    findingId: z.string().min(1),
    state: FindingLifecycleStateSchema,
    /** Current (highest) lifecycle epoch. */
    epoch: z.number().int().positive(),
    events: z.array(ResolutionEventSchema).min(1),
  })
  .strict()
  .superRefine((value, ctx) => {
    const first = value.events[0];
    if (
      first === undefined ||
      first.fromState !== null ||
      first.toState !== 'detected' ||
      first.epoch !== 1
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['events', 0],
        message: 'lifecycle must start with an epoch 1 detected event',
      });
    }

    const last = value.events[value.events.length - 1];
    if (last !== undefined && last.toState !== value.state) {
      ctx.addIssue({
        code: 'custom',
        path: ['state'],
        message: 'state must match the last event',
      });
    }
    if (last !== undefined && last.epoch !== value.epoch) {
      ctx.addIssue({
        code: 'custom',
        path: ['epoch'],
        message: 'epoch must match the last event',
      });
    }

    value.events.forEach((event, index) => {
      if (event.findingId !== value.findingId) {
        ctx.addIssue({
          code: 'custom',
          path: ['events', index, 'findingId'],
          message: 'event findingId must match the lifecycle',
        });
      }
      if (event.eventType !== EVENT_FOR_STATE[event.toState]) {
        ctx.addIssue({
          code: 'custom',
          path: ['events', index, 'eventType'],
          message: `eventType must be ${EVENT_FOR_STATE[event.toState]} for ${event.toState}`,
        });
      }
      if (index === 0) {
        return;
      }
      const previous = value.events[index - 1];
      if (previous === undefined) {
        return;
      }
      if (Date.parse(event.occurredAt) < Date.parse(previous.occurredAt)) {
        ctx.addIssue({
          code: 'custom',
          path: ['events', index, 'occurredAt'],
          message: 'event timestamps must be non-decreasing',
        });
      }

      if (event.epoch === previous.epoch) {
        if (event.fromState !== previous.toState) {
          ctx.addIssue({
            code: 'custom',
            path: ['events', index, 'fromState'],
            message: 'event must continue from the previous state within its epoch',
          });
        }
        const from = event.fromState;
        if (from === null) {
          ctx.addIssue({
            code: 'custom',
            path: ['events', index, 'fromState'],
            message: 'only the first event of an epoch may omit a from state',
          });
        } else if (!ALLOWED_TRANSITIONS[from].includes(event.toState)) {
          ctx.addIssue({
            code: 'custom',
            path: ['events', index, 'toState'],
            message: `illegal transition ${from} -> ${event.toState}`,
          });
        }
        return;
      }

      if (event.epoch !== previous.epoch + 1) {
        ctx.addIssue({
          code: 'custom',
          path: ['events', index, 'epoch'],
          message: 'epochs must increase by one',
        });
        return;
      }
      if (
        event.fromState !== null ||
        event.toState !== 'detected' ||
        event.eventType !== 'detected'
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['events', index],
          message: 'a new epoch must start with a detected event and no from state',
        });
      }
      if (previous.toState !== 'resolved' && previous.toState !== 'rejected') {
        ctx.addIssue({
          code: 'custom',
          path: ['events', index],
          message: 'only a resolved or rejected finding may open a new epoch',
        });
      }
    });
  });
export type FindingLifecycle = z.infer<typeof FindingLifecycleSchema>;

export class InvalidFindingLifecycleTransitionError extends Error {
  constructor(
    readonly from: FindingLifecycleState,
    readonly to: FindingLifecycleState,
  ) {
    super(`cannot transition finding lifecycle from ${from} to ${to}`);
    this.name = 'InvalidFindingLifecycleTransitionError';
  }
}

export function canTransitionFindingLifecycle(from: unknown, to: unknown): boolean {
  const parsedFrom = FindingLifecycleStateSchema.parse(from);
  const parsedTo = FindingLifecycleStateSchema.parse(to);
  return ALLOWED_TRANSITIONS[parsedFrom].includes(parsedTo);
}

const StartInputSchema = z
  .object({
    findingId: z.string().min(1),
    actorType: ResolutionActorTypeSchema,
    actorId: z.string().min(1),
    occurredAt: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

export function startFindingLifecycle(input: unknown): FindingLifecycle {
  const parsed = StartInputSchema.parse(input);
  return FindingLifecycleSchema.parse({
    findingId: parsed.findingId,
    state: 'detected',
    epoch: 1,
    events: [
      {
        findingId: parsed.findingId,
        fromState: null,
        toState: 'detected',
        eventType: 'detected',
        actorType: parsed.actorType,
        actorId: parsed.actorId,
        occurredAt: parsed.occurredAt ?? new Date().toISOString(),
        epoch: 1,
      },
    ],
  });
}

const TransitionInputSchema = z
  .object({
    to: FindingLifecycleStateSchema,
    actorType: ResolutionActorTypeSchema,
    actorId: z.string().min(1),
    reason: z.string().min(1).optional(),
    occurredAt: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

export function transitionFindingLifecycle(lifecycle: unknown, input: unknown): FindingLifecycle {
  const parsed = FindingLifecycleSchema.parse(lifecycle);
  const transition = TransitionInputSchema.parse(input);
  if (!canTransitionFindingLifecycle(parsed.state, transition.to)) {
    throw new InvalidFindingLifecycleTransitionError(parsed.state, transition.to);
  }

  return FindingLifecycleSchema.parse({
    findingId: parsed.findingId,
    state: transition.to,
    epoch: parsed.epoch,
    events: [
      ...parsed.events,
      {
        findingId: parsed.findingId,
        fromState: parsed.state,
        toState: transition.to,
        eventType: EVENT_FOR_STATE[transition.to],
        actorType: transition.actorType,
        actorId: transition.actorId,
        reason: transition.reason,
        occurredAt: transition.occurredAt ?? new Date().toISOString(),
        epoch: parsed.epoch,
      },
    ],
  });
}

const ReopenInputSchema = z
  .object({
    actorType: ResolutionActorTypeSchema,
    actorId: z.string().min(1),
    reason: z.string().min(1).optional(),
    occurredAt: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

/**
 * Reopen a resolved or rejected finding by starting a new lifecycle epoch. The previous
 * events are preserved; the new epoch begins with a `detected` event whose `fromState`
 * is null, and the lifecycle's `epoch` advances by one.
 */
export function reopenFindingLifecycle(lifecycleInput: unknown, input: unknown): FindingLifecycle {
  const parsed = FindingLifecycleSchema.parse(lifecycleInput);
  const reopen = ReopenInputSchema.parse(input);
  if (parsed.state !== 'resolved' && parsed.state !== 'rejected') {
    throw new InvalidFindingLifecycleTransitionError(parsed.state, 'detected');
  }

  const epoch = parsed.epoch + 1;
  return FindingLifecycleSchema.parse({
    findingId: parsed.findingId,
    state: 'detected',
    epoch,
    events: [
      ...parsed.events,
      {
        findingId: parsed.findingId,
        fromState: null,
        toState: 'detected',
        eventType: 'detected',
        actorType: reopen.actorType,
        actorId: reopen.actorId,
        reason: reopen.reason,
        occurredAt: reopen.occurredAt ?? new Date().toISOString(),
        epoch,
      },
    ],
  });
}
