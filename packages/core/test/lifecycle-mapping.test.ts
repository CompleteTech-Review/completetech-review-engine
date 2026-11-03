import { describe, expect, it } from 'vitest';
import {
  fromPersistedLifecycleRow,
  fromResolutionEvent,
  reconstructFindingLifecycle,
  toPersistedLifecycleRow,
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

const rows = [
  {
    finding_id: 'f1',
    event_type: 'detected',
    from_lifecycle_state: null,
    to_lifecycle_state: 'detected',
    actor_type: 'agent',
    actor_id: 'dataguard',
    reason: null,
    occurred_at: new Date(at(0)),
  },
  {
    finding_id: 'f1',
    event_type: 'verification_started',
    from_lifecycle_state: 'detected',
    to_lifecycle_state: 'verification',
    actor_type: 'agent',
    actor_id: 'dataguard',
    reason: 'Verify the evidence.',
    occurred_at: new Date(at(1)),
  },
  {
    finding_id: 'f1',
    event_type: 'confirmed',
    from_lifecycle_state: 'verification',
    to_lifecycle_state: 'confirmed',
    actor_type: 'agent',
    actor_id: 'policy',
    reason: 'Blocking finding.',
    occurred_at: at(2),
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
      epoch: 1,
    };
    expect(toResolutionEvent(fromResolutionEvent(event))).toEqual(event);
  });

  it('reconstructs and validates a lifecycle from snake_case rows', () => {
    const lifecycle = reconstructFindingLifecycle('f1', rows);
    expect(lifecycle.state).toBe('confirmed');
    expect(lifecycle.epoch).toBe(1);
    expect(lifecycle.events).toHaveLength(3);
    expect(lifecycle.events[2]?.eventType).toBe('confirmed');
  });

  it('reconstructs multiple epochs and returns the current one', () => {
    const multi = [
      ...rows,
      {
        finding_id: 'f1',
        event_type: 'resolved',
        from_lifecycle_state: 'confirmed',
        to_lifecycle_state: 'resolved',
        actor_type: 'user',
        actor_id: 'developer',
        reason: 'Fixed.',
        occurred_at: at(3),
        epoch: 1,
      },
      {
        finding_id: 'f1',
        event_type: 'detected',
        from_lifecycle_state: null,
        to_lifecycle_state: 'detected',
        actor_type: 'user',
        actor_id: 'developer',
        reason: 'Reopened.',
        occurred_at: at(4),
        epoch: 2,
      },
    ];

    const lifecycle = reconstructFindingLifecycle('f1', multi);
    expect(lifecycle.epoch).toBe(2);
    expect(lifecycle.state).toBe('detected');
    expect(lifecycle.events).toHaveLength(5);
    expect(lifecycle.events[3]).toMatchObject({ epoch: 1, toState: 'resolved' });
    expect(lifecycle.events[4]).toMatchObject({
      epoch: 2,
      fromState: null,
      toState: 'detected',
    });
  });

  it('maps a snake_case pg row and round-trips it', () => {
    const event = fromPersistedLifecycleRow(rows[0]);
    expect(event).toMatchObject({
      findingId: 'f1',
      eventType: 'detected',
      fromState: null,
      toState: 'detected',
      occurredAt: at(0),
    });
    expect(toPersistedLifecycleRow(event)).toMatchObject({
      finding_id: 'f1',
      event_type: 'detected',
      from_lifecycle_state: null,
      to_lifecycle_state: 'detected',
      reason: null,
      occurred_at: at(0),
    });
  });

  it('treats an empty database reason as absent', () => {
    expect(fromPersistedLifecycleRow({ ...rows[0], reason: '' }).reason).toBeUndefined();
  });

  it('orders mixed-precision timestamps numerically', () => {
    const mixed = [
      { ...rows[1], occurred_at: '2026-11-03T12:00:00.500Z' },
      { ...rows[0], occurred_at: '2026-11-03T12:00:00Z' },
    ];
    const lifecycle = reconstructFindingLifecycle('f1', mixed);
    expect(lifecycle.state).toBe('verification');
    expect(lifecycle.events.map((event) => event.toState)).toEqual(['detected', 'verification']);
  });

  it('orders equal timestamps by the lifecycle chain', () => {
    const equal = [
      { ...rows[0], occurred_at: at(0) },
      { ...rows[1], occurred_at: at(0) },
    ];
    const forward = reconstructFindingLifecycle('f1', equal);
    expect(forward.events.map((event) => event.toState)).toEqual(['detected', 'verification']);

    const reversed = reconstructFindingLifecycle('f1', [equal[1]!, equal[0]!]);
    expect(reversed.events.map((event) => event.toState)).toEqual(['detected', 'verification']);
  });

  it('chain-orders equal instants with offsets and mixed precision', () => {
    const detected = { ...rows[0], occurred_at: '2026-11-03T12:00:00Z' };
    const offsetVerification = { ...rows[1], occurred_at: '2026-11-03T13:00:00+01:00' };
    for (const input of [
      [detected, offsetVerification],
      [offsetVerification, detected],
    ]) {
      const lifecycle = reconstructFindingLifecycle('f1', input);
      expect(lifecycle.events.map((event) => event.toState)).toEqual(['detected', 'verification']);
    }

    const preciseVerification = { ...rows[1], occurred_at: '2026-11-03T12:00:00.000Z' };
    for (const input of [
      [detected, preciseVerification],
      [preciseVerification, detected],
    ]) {
      const lifecycle = reconstructFindingLifecycle('f1', input);
      expect(lifecycle.events.map((event) => event.toState)).toEqual(['detected', 'verification']);
    }
  });

  it('chain-orders a longer tied chain in either input order', () => {
    const tied = [
      { ...rows[0], occurred_at: at(0) },
      { ...rows[1], occurred_at: at(0) },
      { ...rows[2], occurred_at: at(0) },
    ];
    for (const input of [tied, [...tied].reverse()]) {
      const lifecycle = reconstructFindingLifecycle('f1', input);
      expect(lifecycle.events.map((event) => event.toState)).toEqual([
        'detected',
        'verification',
        'confirmed',
      ]);
    }
  });

  it('accepts offset-aware ISO datetimes', () => {
    const event = fromPersistedLifecycleRow({
      ...rows[0],
      occurred_at: '2026-11-03T13:00:00+01:00',
    });
    expect(event.occurredAt).toBe('2026-11-03T13:00:00+01:00');
  });

  it('ignores status-only rows before reconstruction', () => {
    const statusOnly = {
      finding_id: 'f1',
      event_type: 'opened',
      from_lifecycle_state: null,
      to_lifecycle_state: null,
      actor_type: 'system',
      actor_id: 'system',
      reason: null,
      occurred_at: new Date(at(0)),
    };
    const lifecycle = reconstructFindingLifecycle('f1', [statusOnly, ...rows]);
    expect(lifecycle.events).toHaveLength(3);
    expect(lifecycle.state).toBe('confirmed');
  });

  it('rejects empty, broken and wrong-finding histories', () => {
    expect(() => reconstructFindingLifecycle('f1', [])).toThrow('no lifecycle events');
    expect(() => reconstructFindingLifecycle('f1', [rows[1]])).toThrow();
    expect(() =>
      reconstructFindingLifecycle('f1', [{ ...rows[0], finding_id: 'other' }]),
    ).toThrow();
    expect(() => reconstructFindingLifecycle('f1', [rows[0], rows[2]])).toThrow();
  });

  it('rejects a persisted row with an unknown actor', () => {
    expect(() => toResolutionEvent({ ...persisted[0], actorType: 'robot' })).toThrow();
  });
});
