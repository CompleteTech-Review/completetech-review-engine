import { describe, expect, it } from 'vitest';
import {
  observeSynchronize,
  releaseSynchronize,
  type SynchronizeState,
} from '../src/synchronize-window.js';

const key = { tenant: 'tenant', repository: 'repo', pullRequest: 1 };
const observation = (order: number, head: string, scope = key) => ({ ...scope, order, head });

describe('synchronize quiet window', () => {
  it('releases only the newest observation when older events and timers are replayed out of order', () => {
    const older = observeSynchronize(undefined, observation(1, 'a'), 0, 10);
    let state = observeSynchronize(older, observation(2, 'b'), 1, 10);
    const newestTimer = state;
    const runs = [];

    for (const event of [observation(2, 'b'), observation(1, 'a'), observation(2, 'b')]) {
      state = observeSynchronize(state, event, 5, 10);
    }
    expect(state).toBe(newestTimer);
    expect(() => observeSynchronize(state, observation(2, 'conflict'), 5, 10)).toThrow();
    for (const timer of [older, newestTimer, older, newestTimer]) {
      const result = releaseSynchronize(state, timer, 11);
      state = result.state;
      if (result.run) runs.push(result.run);
    }
    state = observeSynchronize(state, observation(1, 'a'), 12, 10);
    state = observeSynchronize(state, observation(2, 'b'), 12, 10);
    expect(releaseSynchronize(state, newestTimer, 12).run).toBeUndefined();
    expect(runs).toEqual([observation(2, 'b')]);
  });

  it('moves a burst deadline and only releases the newest observation at the deadline', () => {
    const first = observeSynchronize(undefined, observation(1, 'a'), 1000);
    const second = observeSynchronize(first, observation(2, 'b'), 2000);
    const third = observeSynchronize(second, observation(3, 'c'), 3000);
    expect(third.deadline).toBe(93000);
    expect(releaseSynchronize(third, first, 100000)).toEqual({ state: third });
    expect(releaseSynchronize(third, third, 92999)).toEqual({ state: third });
    const released = releaseSynchronize(third, third, 93000);
    expect(released.run).toEqual(observation(3, 'c'));
    expect(releaseSynchronize(released.state, third, 94000).run).toBeUndefined();
  });
  it('ignores old and identical events without moving deadlines, including after release', () => {
    const state = observeSynchronize(undefined, observation(2, 'b'), 100, 500);
    expect(observeSynchronize(state, observation(1, 'a'), 400, 500)).toEqual(state);
    expect(observeSynchronize(state, observation(2, 'b'), 400, 500)).toEqual(state);
    expect(() => observeSynchronize(state, observation(2, 'different'), 400, 500)).toThrow();
    const released = releaseSynchronize(state, state, 600).state;
    expect(observeSynchronize(released, observation(2, 'b'), 700, 500)).toEqual(released);
    expect(observeSynchronize(released, observation(3, 'b'), 700, 500).deadline).toBe(1200);
  });
  it('preserves pending state near the safe integer limit for replays and older events', () => {
    const state = observeSynchronize(
      undefined,
      observation(2, 'b'),
      Number.MAX_SAFE_INTEGER - 90000,
    );
    const now = Number.MAX_SAFE_INTEGER - 89999;
    expect(observeSynchronize(state, observation(2, 'b'), now)).toBe(state);
    expect(observeSynchronize(state, observation(1, 'a'), now)).toBe(state);
    expect(() => observeSynchronize(state, observation(3, 'c'), now)).toThrow(
      'Invalid synchronize timing',
    );
  });
  it('isolates identical timestamps and markers by full PR identity', () => {
    const a = observeSynchronize(undefined, observation(1, 'a'), 0);
    for (const scope of [
      { ...key, tenant: 'other' },
      { ...key, repository: 'other' },
      { ...key, pullRequest: 2 },
    ]) {
      const b = observeSynchronize(undefined, observation(1, 'a', scope), 0);
      expect(releaseSynchronize(a, b, 90000)).toEqual({ state: a });
      expect(() => observeSynchronize(a, observation(2, 'b', scope), 1)).toThrow();
      expect(releaseSynchronize(b, b, 90000).run).toEqual(observation(1, 'a', scope));
    }
  });
  it('rejects invalid timing and ordering without mutating existing state', () => {
    const state = observeSynchronize(undefined, observation(1, 'a'), 0);
    const snapshot: SynchronizeState = structuredClone(state);
    for (const [time, period] of [
      [-1, 1],
      [NaN, 1],
      [1, -1],
      [1, Infinity],
      [Number.MAX_SAFE_INTEGER, 1],
    ] as const) {
      expect(() => observeSynchronize(state, observation(2, 'b'), time, period)).toThrow();
    }
    expect(() => observeSynchronize(state, observation(1.5, 'b'), 1)).toThrow();
    expect(() => releaseSynchronize(state, state, NaN)).toThrow();
    expect(state).toEqual(snapshot);
  });
});
