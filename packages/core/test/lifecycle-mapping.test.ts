import { describe, expect, it } from 'vitest';
import {
  fromResolutionEvent,
  reconstructFindingLifecycle,
  toResolutionEvent,
  type ResolutionEvent,
} from '../src/index.js';

const at = (minute: number) => `2026-11-03T12:${String(minute).padStart(2, '0')}:00.000Z`;

const persisted = [
  {
    findingId: 'f1',
    eventType: 'detected',
    fromState: null,
    toState: 'detected',
    actorType: 'agent',
    actorId: 'dataguard',
    reason: null,
    occurredAt: new Date(at(0)),
  },
  {
    findingId: 'f1',
    eventType: 'verification_started',
    fromState: 'detected',
    toState: 'verification',
    actorType: 'agent',
    actorId: 'dataguard',
    reason: 'Verify the evidence.',
    occurredAt: new Date(at(1)),
  },
  {
    findingId: 'f1',
    eventType: 'confirmed',
    fromState: 'verification',
    toState: 'confirmed',
    actorType: 'agent',
    actorId: 'policy',
    reason: 'Blocking finding.',
    occurredAt: at(2),
  },
] as const;

describe('persisted lifecycle mapping', () => {
  it('maps a persisted row with a Date occurrence to a core ResolutionEvent', () => {
    const event = toResolutionEvent(persisted[0]);
    expect(event.occurredAt).toBe(at(0));
    expect(event.reason).toBeUndefined();
  });

  it('round-trips a ResolutionEvent through the persisted shape', () => {
    const event: ResolutionEvent = {
      findingId: 'f1',
      fromState: 'verification',
      toState: 'confirmed',
      eventType: 'confirmed',
      actorType: 'agent',
      actorId: 'policy',
      reason: 'Blocking finding.',
      occurredAt: at(2),
    };
    expect(toResolutionEvent(fromResolutionEvent(event))).toEqual(event);
  });

  it('reconstructs and validates a lifecycle', () => {
    const lifecycle = reconstructFindingLifecycle('f1', persisted);
    expect(lifecycle.state).toBe('confirmed');
    expect(lifecycle.events).toHaveLength(3);
    expect(lifecycle.events[2]?.eventType).toBe('confirmed');
  });

  it('rejects empty, broken and wrong-finding histories', () => {
    expect(() => reconstructFindingLifecycle('f1', [])).toThrow('no lifecycle events');
    expect(() => reconstructFindingLifecycle('f1', [persisted[1]])).toThrow();
    expect(() =>
      reconstructFindingLifecycle('f1', [{ ...persisted[0], findingId: 'other' }]),
    ).toThrow();
    expect(() => reconstructFindingLifecycle('f1', [persisted[0], persisted[2]])).toThrow();
  });

  it('rejects a persisted row with an unknown actor', () => {
    expect(() => toResolutionEvent({ ...persisted[0], actorType: 'robot' })).toThrow();
  });
});
