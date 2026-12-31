import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SYNCHRONIZE_QUIET_MS,
  observeSynchronize,
  releaseSynchronize,
  type SynchronizeObservation,
  type SynchronizeState,
} from '../src/synchronize-window.js';

type Scope = Pick<SynchronizeObservation, 'tenant' | 'repository' | 'pullRequest'>;
type ObservationEvent = {
  kind: 'observe';
  label: string;
  value: SynchronizeObservation;
  at: number;
  quiet?: number;
};
type TimerEvent = { kind: 'timer'; label: string; timer: string; at: number };
type Event = ObservationEvent | TimerEvent;

const scope = (pullRequest = 1): Scope => ({ tenant: 'tenant', repository: 'repo', pullRequest });
const observed = (order: number, head: string, pullRequest = 1): SynchronizeObservation => ({
  ...scope(pullRequest),
  order,
  head,
});
const keyOf = (value: Scope) => `${value.tenant}/${value.repository}#${value.pullRequest}`;
const sameObservation = (a: SynchronizeObservation, b: SynchronizeObservation) =>
  keyOf(a) === keyOf(b) && a.order === b.order && a.head === b.head;

interface ModelState {
  observation: SynchronizeObservation;
  deadline: number;
  emitted: boolean;
}

/** Small trace oracle: it stores the max accepted order and an independent emission bit per PR. */
class TraceModel {
  readonly states = new Map<string, ModelState>();

  observe(value: SynchronizeObservation, at: number, quiet: number): ModelState {
    const key = keyOf(value);
    const prior = this.states.get(key);
    if (prior && value.order < prior.observation.order) return prior;
    if (prior && value.order === prior.observation.order) {
      if (value.head !== prior.observation.head) throw new Error('model conflict');
      return prior;
    }
    const next = { observation: { ...value }, deadline: at + quiet, emitted: false };
    this.states.set(key, next);
    return next;
  }

  fire(
    value: SynchronizeObservation,
    deadline: number,
    at: number,
  ): SynchronizeObservation | undefined {
    const current = this.states.get(keyOf(value));
    if (
      !current ||
      current.emitted ||
      !sameObservation(current.observation, value) ||
      current.deadline !== deadline ||
      at < deadline
    ) {
      return undefined;
    }
    current.emitted = true;
    return { ...current.observation };
  }
}

function replay(events: Event[], description: string): void {
  const model = new TraceModel();
  const actual = new Map<string, SynchronizeState>();
  const timers = new Map<string, SynchronizeState>();
  const modelTimers = new Map<string, { observation: SynchronizeObservation; deadline: number }>();
  const runs: SynchronizeObservation[] = [];
  const modelRuns: SynchronizeObservation[] = [];
  const trace: string[] = [];

  for (const event of events) {
    trace.push(
      event.kind === 'observe'
        ? `observe ${event.value.pullRequest}:${event.value.order}/${event.value.head} at ${event.at} quiet ${event.quiet ?? DEFAULT_SYNCHRONIZE_QUIET_MS}`
        : `timer ${event.timer} at ${event.at}`,
    );
    const label = `${description}\n${trace.join('\n')}`;
    if (event.kind === 'observe') {
      const key = keyOf(event.value);
      const before = actual.get(key);
      const beforeModel = model.states.get(key);
      let expectedError = false;
      try {
        model.observe(event.value, event.at, event.quiet ?? DEFAULT_SYNCHRONIZE_QUIET_MS);
      } catch {
        expectedError = true;
      }
      let actualError = false;
      try {
        const next = observeSynchronize(
          before,
          event.value,
          event.at,
          event.quiet ?? DEFAULT_SYNCHRONIZE_QUIET_MS,
        );
        actual.set(key, next);
        if (next !== before) timers.set(event.label, next);
      } catch {
        actualError = true;
      }
      expect(actualError, label).toBe(expectedError);
      if (!expectedError) {
        const current = model.states.get(key)!;
        if (current !== beforeModel)
          modelTimers.set(event.label, {
            observation: current.observation,
            deadline: current.deadline,
          });
      }
      const expected = model.states.get(key);
      const got = actual.get(key);
      expect(
        got && { observation: got.observation, deadline: got.deadline, emitted: got.released },
        label,
      ).toEqual(
        expected && {
          observation: expected.observation,
          deadline: expected.deadline,
          emitted: expected.emitted,
        },
      );
    } else {
      const captured = timers.get(event.timer);
      const modelCaptured = modelTimers.get(event.timer);
      expect(Boolean(captured), label).toBe(Boolean(modelCaptured));
      if (!captured || !modelCaptured) continue;
      const key = keyOf(captured.observation);
      const current = actual.get(key);
      if (!current) continue;
      const result = releaseSynchronize(current, captured, event.at);
      actual.set(key, result.state);
      if (result.run) runs.push(result.run);
      const modeled = model.fire(modelCaptured.observation, modelCaptured.deadline, event.at);
      if (modeled) modelRuns.push(modeled);
      expect(result.run, label).toEqual(modeled);
      expect(runs, label).toEqual(modelRuns);
    }
  }
}

describe('synchronize bounded burst trace replay', () => {
  it('matches the independent oracle through A → B → A, duplicate deliveries and old timer firings', () => {
    replay(
      [
        { kind: 'observe', label: 'a1', value: observed(1, 'A'), at: 0, quiet: 10 },
        { kind: 'observe', label: 'b2', value: observed(2, 'B'), at: 2, quiet: 10 },
        { kind: 'observe', label: 'a3', value: observed(3, 'A'), at: 4, quiet: 10 },
        { kind: 'observe', label: 'dup', value: observed(3, 'A'), at: 8, quiet: 10 },
        { kind: 'timer', label: 'timer', timer: 'a1', at: 100 },
        { kind: 'timer', label: 'timer', timer: 'b2', at: 100 },
        { kind: 'timer', label: 'timer', timer: 'a3', at: 13 },
        { kind: 'timer', label: 'timer', timer: 'a3', at: 14 },
      ],
      'A-B-A duplicate and stale timers',
    );
  });

  it('keeps independent PR watermarks when heads and deadlines match', () => {
    replay(
      [
        { kind: 'observe', label: 'pr1', value: observed(1, 'same', 1), at: 5, quiet: 0 },
        { kind: 'observe', label: 'pr2', value: observed(1, 'same', 2), at: 5, quiet: 0 },
        { kind: 'timer', label: 'timer', timer: 'pr2', at: 5 },
        { kind: 'timer', label: 'timer', timer: 'pr1', at: 5 },
      ],
      'identical head and deadline on separate PRs',
    );
  });

  it('checks both same-time orders and same-order head conflicts', () => {
    const timerFirst: Event[] = [
      { kind: 'observe', label: 'first', value: observed(1, 'A'), at: 0, quiet: 10 },
      { kind: 'timer', label: 'timer', timer: 'first', at: 10 },
      { kind: 'observe', label: 'second', value: observed(2, 'B'), at: 10, quiet: 10 },
      { kind: 'timer', label: 'timer', timer: 'second', at: 20 },
    ];
    const observeFirst: Event[] = [
      { kind: 'observe', label: 'first', value: observed(1, 'A'), at: 0, quiet: 10 },
      { kind: 'observe', label: 'second', value: observed(2, 'B'), at: 10, quiet: 10 },
      { kind: 'timer', label: 'timer', timer: 'first', at: 10 },
      { kind: 'timer', label: 'timer', timer: 'second', at: 20 },
      { kind: 'observe', label: 'conflict', value: observed(2, 'C'), at: 20, quiet: 10 },
    ];
    replay(timerFirst, 'deadline timer before same-time observation');
    replay(observeFirst, 'same-time observation before old timer and conflict');
  });

  it('uses the 90 second default, zero quiet period, duplicate non-extension and delayed old timers', () => {
    replay(
      [
        { kind: 'observe', label: 'default', value: observed(1, 'A'), at: 1000 },
        { kind: 'observe', label: 'duplicate', value: observed(1, 'A'), at: 50000 },
        { kind: 'observe', label: 'new', value: observed(2, 'B'), at: 50000, quiet: 0 },
        { kind: 'timer', label: 'timer', timer: 'default', at: 90000 },
        { kind: 'timer', label: 'timer', timer: 'new', at: 50000 },
        { kind: 'timer', label: 'timer', timer: 'new', at: 50001 },
      ],
      'default and zero quiet periods',
    );
  });
});
