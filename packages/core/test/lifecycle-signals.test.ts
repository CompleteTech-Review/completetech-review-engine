import { describe, expect, it } from 'vitest';
import {
  InvalidFindingLifecycleTransitionError,
  applyConsensusSignal,
  applyFeedbackSignal,
  applyPublicationSignal,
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

function verification() {
  return transitionFindingLifecycle(detected(), {
    to: 'verification',
    actorType: 'agent',
    actorId: 'dataguard',
    occurredAt: at(1),
  });
}

function confirmed() {
  return transitionFindingLifecycle(verification(), {
    to: 'confirmed',
    actorType: 'agent',
    actorId: 'policy',
    occurredAt: at(2),
  });
}

function published() {
  return applyPublicationSignal(confirmed(), {
    published: true,
    actorType: 'github_app',
    actorId: 'ctr-app',
    occurredAt: at(3),
  });
}

function disputed() {
  return transitionFindingLifecycle(verification(), {
    to: 'disputed',
    actorType: 'agent',
    actorId: 'verifier',
    occurredAt: at(2),
  });
}

function rejected() {
  return transitionFindingLifecycle(verification(), {
    to: 'rejected',
    actorType: 'agent',
    actorId: 'verifier',
    occurredAt: at(2),
  });
}

function resolved() {
  return applyFeedbackSignal(published(), {
    signal: 'resolve',
    actorType: 'user',
    actorId: 'developer',
    occurredAt: at(4),
  });
}

describe('lifecycle signals', () => {
  it('publishes a confirmed finding and treats a skipped publication as a no-op', () => {
    const event = applyPublicationSignal(confirmed(), {
      published: true,
      actorType: 'github_app',
      actorId: 'ctr-app',
      occurredAt: at(3),
    });
    expect(event.state).toBe('published');
    expect(event.events.at(-1)?.eventType).toBe('published');

    const skipped = applyPublicationSignal(confirmed(), {
      published: false,
      actorType: 'github_app',
      actorId: 'ctr-app',
      occurredAt: at(3),
    });
    expect(skipped.state).toBe('confirmed');
    expect(skipped.events).toHaveLength(confirmed().events.length);

    expect(() =>
      applyPublicationSignal(verification(), {
        published: true,
        actorType: 'github_app',
        actorId: 'ctr-app',
        occurredAt: at(3),
      }),
    ).toThrow(InvalidFindingLifecycleTransitionError);
  });

  it('applies accepted consensus', () => {
    expect(
      applyConsensusSignal(verification(), {
        outcome: 'accepted',
        actorType: 'agent',
        actorId: 'arbiter',
        occurredAt: at(3),
      }).state,
    ).toBe('confirmed');
    expect(
      applyConsensusSignal(disputed(), {
        outcome: 'accepted',
        actorType: 'agent',
        actorId: 'arbiter',
        occurredAt: at(3),
      }).state,
    ).toBe('confirmed');

    const already = confirmed();
    expect(
      applyConsensusSignal(already, {
        outcome: 'accepted',
        actorType: 'agent',
        actorId: 'arbiter',
        occurredAt: at(3),
      }),
    ).toEqual(already);

    expect(() =>
      applyConsensusSignal(rejected(), {
        outcome: 'accepted',
        actorType: 'agent',
        actorId: 'arbiter',
        occurredAt: at(3),
      }),
    ).toThrow(InvalidFindingLifecycleTransitionError);
  });

  it('applies rejected consensus, including the disputed path', () => {
    expect(
      applyConsensusSignal(verification(), {
        outcome: 'rejected',
        actorType: 'agent',
        actorId: 'arbiter',
        occurredAt: at(3),
      }).state,
    ).toBe('rejected');
    expect(
      applyConsensusSignal(disputed(), {
        outcome: 'rejected',
        actorType: 'agent',
        actorId: 'arbiter',
        occurredAt: at(3),
      }).state,
    ).toBe('rejected');

    const fromConfirmed = applyConsensusSignal(confirmed(), {
      outcome: 'rejected',
      actorType: 'agent',
      actorId: 'arbiter',
      occurredAt: at(3),
    });
    expect(fromConfirmed.state).toBe('rejected');
    expect(fromConfirmed.events.slice(-2).map((event) => event.toState)).toEqual([
      'disputed',
      'rejected',
    ]);

    expect(
      applyConsensusSignal(rejected(), {
        outcome: 'rejected',
        actorType: 'agent',
        actorId: 'arbiter',
        occurredAt: at(3),
      }).state,
    ).toBe('rejected');

    expect(() =>
      applyConsensusSignal(resolved(), {
        outcome: 'rejected',
        actorType: 'agent',
        actorId: 'arbiter',
        occurredAt: at(5),
      }),
    ).toThrow(InvalidFindingLifecycleTransitionError);
  });

  it('applies inconclusive consensus as a dispute', () => {
    expect(
      applyConsensusSignal(verification(), {
        outcome: 'inconclusive',
        actorType: 'agent',
        actorId: 'arbiter',
        occurredAt: at(3),
      }).state,
    ).toBe('disputed');
    expect(
      applyConsensusSignal(confirmed(), {
        outcome: 'inconclusive',
        actorType: 'agent',
        actorId: 'arbiter',
        occurredAt: at(3),
      }).state,
    ).toBe('disputed');
    expect(
      applyConsensusSignal(published(), {
        outcome: 'inconclusive',
        actorType: 'agent',
        actorId: 'arbiter',
        occurredAt: at(4),
      }).state,
    ).toBe('disputed');
    expect(
      applyConsensusSignal(disputed(), {
        outcome: 'inconclusive',
        actorType: 'agent',
        actorId: 'arbiter',
        occurredAt: at(3),
      }).state,
    ).toBe('disputed');

    expect(() =>
      applyConsensusSignal(rejected(), {
        outcome: 'inconclusive',
        actorType: 'agent',
        actorId: 'arbiter',
        occurredAt: at(3),
      }),
    ).toThrow(InvalidFindingLifecycleTransitionError);
  });

  it('applies resolve and dismiss feedback', () => {
    expect(
      applyFeedbackSignal(confirmed(), {
        signal: 'resolve',
        actorType: 'user',
        actorId: 'developer',
        occurredAt: at(3),
      }).state,
    ).toBe('resolved');
    expect(
      applyFeedbackSignal(published(), {
        signal: 'resolve',
        actorType: 'user',
        actorId: 'developer',
        occurredAt: at(4),
      }).state,
    ).toBe('resolved');
    expect(
      applyFeedbackSignal(rejected(), {
        signal: 'resolve',
        actorType: 'user',
        actorId: 'developer',
        occurredAt: at(3),
      }).state,
    ).toBe('resolved');
    expect(
      applyFeedbackSignal(verification(), {
        signal: 'dismiss',
        actorType: 'user',
        actorId: 'developer',
        occurredAt: at(3),
      }).state,
    ).toBe('rejected');

    const dismissed = applyFeedbackSignal(confirmed(), {
      signal: 'dismiss',
      actorType: 'user',
      actorId: 'developer',
      occurredAt: at(3),
    });
    expect(dismissed.state).toBe('rejected');
    expect(dismissed.events.slice(-2).map((event) => event.toState)).toEqual([
      'disputed',
      'rejected',
    ]);

    expect(() =>
      applyFeedbackSignal(verification(), {
        signal: 'resolve',
        actorType: 'user',
        actorId: 'developer',
        occurredAt: at(3),
      }),
    ).toThrow(InvalidFindingLifecycleTransitionError);
    expect(() =>
      applyFeedbackSignal(resolved(), {
        signal: 'dismiss',
        actorType: 'user',
        actorId: 'developer',
        occurredAt: at(5),
      }),
    ).toThrow(InvalidFindingLifecycleTransitionError);
  });

  it('reopens resolved and rejected findings in a new epoch', () => {
    const resolvedReopened = applyFeedbackSignal(resolved(), {
      signal: 'reopen',
      actorType: 'user',
      actorId: 'developer',
      occurredAt: at(5),
    });
    expect(resolvedReopened.state).toBe('detected');
    expect(resolvedReopened.epoch).toBe(2);
    expect(resolvedReopened.events.at(-1)).toMatchObject({
      epoch: 2,
      fromState: null,
      toState: 'detected',
      eventType: 'detected',
    });

    const rejectedReopened = applyFeedbackSignal(rejected(), {
      signal: 'reopen',
      actorType: 'user',
      actorId: 'developer',
      occurredAt: at(3),
    });
    expect(rejectedReopened.state).toBe('detected');
    expect(rejectedReopened.epoch).toBe(2);

    expect(() =>
      applyFeedbackSignal(published(), {
        signal: 'reopen',
        actorType: 'user',
        actorId: 'developer',
        occurredAt: at(4),
      }),
    ).toThrow(InvalidFindingLifecycleTransitionError);
  });

  it('rejects unknown signal input', () => {
    expect(() => applyPublicationSignal(confirmed(), { published: 'yes' })).toThrow();
    expect(() => applyFeedbackSignal(confirmed(), { signal: 'ignore' })).toThrow();
  });
});
