import { describe, expect, it } from 'vitest';
import {
  FindingLifecycleSchema,
  InvalidFindingLifecycleTransitionError,
  canTransitionFindingLifecycle,
  reopenFindingLifecycle,
  startFindingLifecycle,
  transitionFindingLifecycle,
} from '../src/index.js';

const at = (minute: number) => `2026-11-03T12:${String(minute).padStart(2, '0')}:00.000Z`;

function detected() {
  return startFindingLifecycle({
    findingId: 'f1',
    actorType: 'agent',
    actorId: 'dataguard',
    occurredAt: at(0),
  });
}

function published() {
  let lifecycle = detected();
  lifecycle = transitionFindingLifecycle(lifecycle, {
    to: 'verification',
    actorType: 'agent',
    actorId: 'dataguard',
    occurredAt: at(1),
  });
  lifecycle = transitionFindingLifecycle(lifecycle, {
    to: 'confirmed',
    actorType: 'agent',
    actorId: 'verifier',
    occurredAt: at(2),
  });
  return transitionFindingLifecycle(lifecycle, {
    to: 'published',
    actorType: 'github_app',
    actorId: 'ctr-app',
    occurredAt: at(3),
  });
}

describe('finding lifecycle', () => {
  it('starts detected with one ResolutionEvent', () => {
    const lifecycle = detected();
    expect(lifecycle.state).toBe('detected');
    expect(lifecycle.epoch).toBe(1);
    expect(lifecycle.events).toHaveLength(1);
    expect(lifecycle.events[0]).toMatchObject({
      findingId: 'f1',
      fromState: null,
      toState: 'detected',
      eventType: 'detected',
      actorType: 'agent',
      actorId: 'dataguard',
      epoch: 1,
    });
  });

  it('appends one ResolutionEvent per transition along the happy path', () => {
    let lifecycle = detected();
    lifecycle = transitionFindingLifecycle(lifecycle, {
      to: 'verification',
      actorType: 'agent',
      actorId: 'dataguard',
      occurredAt: at(1),
    });
    lifecycle = transitionFindingLifecycle(lifecycle, {
      to: 'confirmed',
      actorType: 'agent',
      actorId: 'verifier',
      occurredAt: at(2),
    });
    lifecycle = transitionFindingLifecycle(lifecycle, {
      to: 'published',
      actorType: 'github_app',
      actorId: 'ctr-app',
      occurredAt: at(3),
    });
    lifecycle = transitionFindingLifecycle(lifecycle, {
      to: 'resolved',
      actorType: 'user',
      actorId: 'developer',
      reason: 'Fixed in 0003.',
      occurredAt: at(4),
    });

    expect(lifecycle.state).toBe('resolved');
    expect(lifecycle.events.map((event) => event.eventType)).toEqual([
      'detected',
      'verification_started',
      'confirmed',
      'published',
      'resolved',
    ]);
    expect(lifecycle.events.map((event) => event.fromState)).toEqual([
      null,
      'detected',
      'verification',
      'confirmed',
      'published',
    ]);
    expect(lifecycle.events.map((event) => event.toState)).toEqual([
      'detected',
      'verification',
      'confirmed',
      'published',
      'resolved',
    ]);
    expect(lifecycle.events[4]?.reason).toBe('Fixed in 0003.');
    expect(lifecycle.epoch).toBe(1);
    expect(lifecycle.events.every((event) => event.epoch === 1)).toBe(true);
  });

  it('reopens a resolved finding in a new epoch and preserves history', () => {
    const resolved = transitionFindingLifecycle(published(), {
      to: 'resolved',
      actorType: 'user',
      actorId: 'developer',
      occurredAt: at(4),
    });
    const reopened = reopenFindingLifecycle(resolved, {
      actorType: 'user',
      actorId: 'developer',
      reason: 'Still reproducible.',
      occurredAt: at(5),
    });

    expect(reopened.state).toBe('detected');
    expect(reopened.epoch).toBe(2);
    expect(reopened.events).toHaveLength(6);
    expect(reopened.events[4]).toMatchObject({ epoch: 1, toState: 'resolved' });
    expect(reopened.events[5]).toMatchObject({
      epoch: 2,
      fromState: null,
      toState: 'detected',
      eventType: 'detected',
      reason: 'Still reproducible.',
    });

    const verified = transitionFindingLifecycle(reopened, {
      to: 'verification',
      actorType: 'agent',
      actorId: 'dataguard',
      occurredAt: at(6),
    });
    expect(verified.epoch).toBe(2);
    expect(verified.events[6]).toMatchObject({
      epoch: 2,
      fromState: 'detected',
      toState: 'verification',
    });
  });

  it('reopens a rejected finding and refuses to reopen an active one', () => {
    let rejected = detected();
    rejected = transitionFindingLifecycle(rejected, {
      to: 'verification',
      actorType: 'agent',
      actorId: 'dataguard',
      occurredAt: at(1),
    });
    rejected = transitionFindingLifecycle(rejected, {
      to: 'rejected',
      actorType: 'agent',
      actorId: 'verifier',
      occurredAt: at(2),
    });

    const reopened = reopenFindingLifecycle(rejected, {
      actorType: 'user',
      actorId: 'developer',
      occurredAt: at(3),
    });
    expect(reopened.state).toBe('detected');
    expect(reopened.epoch).toBe(2);

    expect(() =>
      reopenFindingLifecycle(detected(), {
        actorType: 'user',
        actorId: 'developer',
        occurredAt: at(1),
      }),
    ).toThrow(InvalidFindingLifecycleTransitionError);
  });

  it('rejects malformed epoch histories', () => {
    const resolved = transitionFindingLifecycle(published(), {
      to: 'resolved',
      actorType: 'user',
      actorId: 'developer',
      occurredAt: at(4),
    });
    const reopened = reopenFindingLifecycle(resolved, {
      actorType: 'user',
      actorId: 'developer',
      occurredAt: at(5),
    });

    expect(() => FindingLifecycleSchema.parse({ ...reopened, epoch: 3 })).toThrow();
    expect(() =>
      FindingLifecycleSchema.parse({
        ...reopened,
        events: [...reopened.events.slice(0, 5), { ...reopened.events[5]!, fromState: 'resolved' }],
      }),
    ).toThrow();
    expect(() =>
      FindingLifecycleSchema.parse({
        ...reopened,
        events: [...reopened.events.slice(0, 5), { ...reopened.events[5]!, epoch: 3 }],
      }),
    ).toThrow();
  });

  it('supports rejection and dispute branches', () => {
    let rejected = detected();
    rejected = transitionFindingLifecycle(rejected, {
      to: 'verification',
      actorType: 'agent',
      actorId: 'dataguard',
      occurredAt: at(1),
    });
    rejected = transitionFindingLifecycle(rejected, {
      to: 'rejected',
      actorType: 'agent',
      actorId: 'verifier',
      reason: 'Not reproducible.',
      occurredAt: at(2),
    });
    rejected = transitionFindingLifecycle(rejected, {
      to: 'resolved',
      actorType: 'system',
      actorId: 'resolver',
      occurredAt: at(3),
    });
    expect(rejected.state).toBe('resolved');

    let disputed = detected();
    disputed = transitionFindingLifecycle(disputed, {
      to: 'verification',
      actorType: 'agent',
      actorId: 'dataguard',
      occurredAt: at(1),
    });
    disputed = transitionFindingLifecycle(disputed, {
      to: 'disputed',
      actorType: 'agent',
      actorId: 'verifier',
      reason: 'The path is unreachable.',
      occurredAt: at(2),
    });
    disputed = transitionFindingLifecycle(disputed, {
      to: 'confirmed',
      actorType: 'agent',
      actorId: 'arbiter',
      reason: 'Reachability confirmed.',
      occurredAt: at(3),
    });
    expect(disputed.state).toBe('confirmed');
  });

  it('allows a published finding to be disputed or resolved', () => {
    const lifecycle = published();
    const disputed = transitionFindingLifecycle(lifecycle, {
      to: 'disputed',
      actorType: 'user',
      actorId: 'developer',
      occurredAt: at(4),
    });
    expect(disputed.state).toBe('disputed');

    const resolved = transitionFindingLifecycle(lifecycle, {
      to: 'resolved',
      actorType: 'user',
      actorId: 'developer',
      occurredAt: at(4),
    });
    expect(resolved.state).toBe('resolved');
  });

  it('rejects illegal transitions', () => {
    const lifecycle = detected();
    expect(() =>
      transitionFindingLifecycle(lifecycle, {
        to: 'published',
        actorType: 'agent',
        actorId: 'dataguard',
        occurredAt: at(1),
      }),
    ).toThrow(InvalidFindingLifecycleTransitionError);

    expect(canTransitionFindingLifecycle('detected', 'published')).toBe(false);
    expect(canTransitionFindingLifecycle('detected', 'verification')).toBe(true);
    expect(canTransitionFindingLifecycle('resolved', 'verification')).toBe(false);
    expect(canTransitionFindingLifecycle('rejected', 'published')).toBe(false);

    const resolved = transitionFindingLifecycle(published(), {
      to: 'resolved',
      actorType: 'system',
      actorId: 'resolver',
      occurredAt: at(4),
    });
    expect(() =>
      transitionFindingLifecycle(resolved, {
        to: 'verification',
        actorType: 'agent',
        actorId: 'dataguard',
      }),
    ).toThrow(InvalidFindingLifecycleTransitionError);
  });

  it('does not mutate the previous lifecycle', () => {
    const lifecycle = detected();
    const verification = transitionFindingLifecycle(lifecycle, {
      to: 'verification',
      actorType: 'agent',
      actorId: 'dataguard',
      occurredAt: at(1),
    });
    expect(lifecycle.state).toBe('detected');
    expect(lifecycle.events).toHaveLength(1);
    expect(verification.state).toBe('verification');
    expect(verification.events).toHaveLength(2);
  });

  it('rejects unknown actors and tampered histories', () => {
    expect(() =>
      startFindingLifecycle({
        findingId: 'f1',
        actorType: 'robot',
        actorId: 'x',
      }),
    ).toThrow();

    const lifecycle = detected();
    const first = lifecycle.events[0]!;
    expect(() => FindingLifecycleSchema.parse({ ...lifecycle, state: 'confirmed' })).toThrow();
    expect(() =>
      FindingLifecycleSchema.parse({
        ...lifecycle,
        events: [{ ...first, eventType: 'resolved' }],
      }),
    ).toThrow();
    expect(() =>
      FindingLifecycleSchema.parse({
        ...lifecycle,
        events: [{ ...first, findingId: 'other' }],
      }),
    ).toThrow();
    expect(() =>
      FindingLifecycleSchema.parse({
        ...lifecycle,
        events: [{ ...first, toState: 'verification' }],
      }),
    ).toThrow();
    expect(() =>
      transitionFindingLifecycle(
        {
          ...lifecycle,
          events: [...lifecycle.events, { ...first, toState: 'confirmed' }],
        },
        { to: 'verification', actorType: 'agent', actorId: 'dataguard' },
      ),
    ).toThrow();

    const verification = transitionFindingLifecycle(lifecycle, {
      to: 'verification',
      actorType: 'agent',
      actorId: 'dataguard',
      occurredAt: at(1),
    });
    const second = verification.events[1]!;
    expect(() =>
      FindingLifecycleSchema.parse({
        ...verification,
        events: [verification.events[0]!, { ...second, eventType: 'rejected' }],
      }),
    ).toThrow();
    expect(() =>
      FindingLifecycleSchema.parse({
        ...verification,
        events: [verification.events[0]!, { ...second, occurredAt: '2026-11-02T12:00:00.000Z' }],
      }),
    ).toThrow();
  });
});
