import { describe, expect, it } from 'vitest';
import {
  JOURNEY_TERMINAL_STEP_DISTANCE_VERSION,
  compareJourneyTerminalStepDistance,
  type JourneyStepDistanceEdge,
  type JourneyStepDistanceFlow,
} from '../src/journey-terminal-step-distance.js';

const state = (id: string, terminal?: 'success' | 'excluded') => ({
  id,
  ...(terminal ? { terminal } : {}),
});

const auto = (from: string, to: string): JourneyStepDistanceEdge => ({
  from,
  to,
  trigger: 'automatic',
});

const user = (from: string, to: string, conditional?: boolean): JourneyStepDistanceEdge => ({
  from,
  to,
  trigger: 'user',
  ...(conditional !== undefined ? { conditional } : {}),
});

const flow = (
  states: JourneyStepDistanceFlow['states'],
  edges: JourneyStepDistanceFlow['edges'],
  status: JourneyStepDistanceFlow['status'] = 'complete',
  id = 'checkout',
  startStateId: string | undefined = 'start',
): JourneyStepDistanceFlow => ({
  id,
  status,
  ...(startStateId !== undefined ? { startStateId } : {}),
  states,
  edges,
});

const compare = (previous: JourneyStepDistanceFlow, head: JourneyStepDistanceFlow) =>
  compareJourneyTerminalStepDistance({
    previous: { flows: [previous] },
    head: { flows: [head] },
  });

describe('journey terminal step distance', () => {
  it('reports a newly added confirmation user action with a shortest witness', () => {
    const previous = flow([state('start'), state('done', 'success')], [user('start', 'done')]);
    const head = flow(
      [state('start'), state('confirm'), state('done', 'success')],
      [user('start', 'confirm'), user('confirm', 'done')],
    );

    const result = compare(previous, head);
    expect(result.version).toBe(JOURNEY_TERMINAL_STEP_DISTANCE_VERSION);
    expect(result.findings).toEqual([
      {
        flowId: 'checkout',
        destinationStateId: 'done',
        previousActionCount: 1,
        headActionCount: 2,
        pathWitness: ['start', 'confirm', 'done'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not report a longer automatic chain at equal user action cost', () => {
    const previous = flow([state('start'), state('done', 'success')], [user('start', 'done')]);
    const head = flow(
      [state('start'), state('redirect-1'), state('redirect-2'), state('done', 'success')],
      [user('start', 'redirect-1'), auto('redirect-1', 'redirect-2'), auto('redirect-2', 'done')],
    );

    expect(compare(previous, head).findings).toEqual([]);
  });

  it('uses a cheaper alternate route when one remains available', () => {
    const previous = flow([state('start'), state('done', 'success')], [user('start', 'done')]);
    const head = flow(
      [state('start'), state('slow-1'), state('slow-2'), state('fast'), state('done', 'success')],
      [
        user('start', 'slow-1'),
        user('slow-1', 'slow-2'),
        user('slow-2', 'done'),
        auto('start', 'fast'),
        user('fast', 'done'),
      ],
    );

    expect(compare(previous, head).findings).toEqual([]);
  });

  it('handles zero-cost automatic cycles without looping', () => {
    const states = [state('start'), state('a'), state('b'), state('done', 'success')];
    const previous = flow(states, [
      auto('start', 'a'),
      auto('a', 'b'),
      auto('b', 'a'),
      user('b', 'done'),
    ]);
    const head = flow(
      [...states, state('confirm')],
      [
        auto('start', 'a'),
        auto('a', 'b'),
        auto('b', 'a'),
        user('b', 'confirm'),
        user('confirm', 'done'),
      ],
    );

    expect(compare(previous, head).findings).toEqual([
      {
        flowId: 'checkout',
        destinationStateId: 'done',
        previousActionCount: 1,
        headActionCount: 2,
        pathWitness: ['start', 'a', 'b', 'confirm', 'done'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('evaluates two success outcomes independently', () => {
    const states = [
      state('start'),
      state('review'),
      state('confirm'),
      state('paid', 'success'),
      state('saved', 'success'),
    ];
    const previous = flow(states, [user('start', 'paid'), user('start', 'saved')]);
    const head = flow(states, [
      user('start', 'review'),
      user('review', 'confirm'),
      user('confirm', 'paid'),
      auto('start', 'review'),
      user('review', 'saved'),
    ]);

    expect(compare(previous, head).findings).toEqual([
      {
        flowId: 'checkout',
        destinationStateId: 'paid',
        previousActionCount: 1,
        headActionCount: 2,
        pathWitness: ['start', 'review', 'confirm', 'paid'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('leaves unreachable destinations to existing reachability checks', () => {
    const states = [state('start'), state('done', 'success')];
    const previous = flow(states, [user('start', 'done')]);
    const head = flow(states, []);

    expect(compare(previous, head).findings).toEqual([]);
  });

  it('treats incomplete, ambiguous, missing-start, and unmatched flows as inconclusive', () => {
    const states = [state('start'), state('confirm'), state('done', 'success')];
    const previous = flow(states, [user('start', 'done')]);
    const longerEdges = [user('start', 'confirm'), user('confirm', 'done')];

    expect(compare(previous, flow(states, longerEdges, 'incomplete')).findings).toEqual([]);
    expect(compare(previous, flow(states, longerEdges, 'ambiguous')).findings).toEqual([]);
    const noStart: JourneyStepDistanceFlow = {
      id: 'checkout',
      status: 'complete',
      states,
      edges: longerEdges,
    };
    expect(compare(previous, noStart).findings).toEqual([]);
    expect(
      compareJourneyTerminalStepDistance({
        previous: { flows: [previous] },
        head: { flows: [flow(states, longerEdges, 'complete', 'other')] },
      }).findings,
    ).toEqual([]);
  });

  it('produces identical sorted output for reordered flows, states, and edges', () => {
    const statesA = [
      state('start'),
      state('mid'),
      state('done', 'success'),
      state('alt', 'success'),
    ];
    const prevEdgesA = [user('start', 'done'), user('start', 'alt')];
    const headEdgesA = [
      user('start', 'mid'),
      user('mid', 'done'),
      user('start', 'mid'),
      user('mid', 'alt'),
    ];
    const flowA = flow(statesA, prevEdgesA, 'complete', 'flow-a');
    const flowB = flow(statesA, prevEdgesA, 'complete', 'flow-b');
    const headFlowA = flow(statesA, headEdgesA, 'complete', 'flow-a');
    const headFlowB = flow(statesA, headEdgesA, 'complete', 'flow-b');

    const forward = compareJourneyTerminalStepDistance({
      previous: { flows: [flowA, flowB] },
      head: { flows: [headFlowA, headFlowB] },
    });
    const reversed = compareJourneyTerminalStepDistance({
      previous: {
        flows: [
          flow([...statesA].reverse(), [...prevEdgesA].reverse(), 'complete', 'flow-b'),
          flow([...statesA].reverse(), [...prevEdgesA].reverse(), 'complete', 'flow-a'),
        ],
      },
      head: {
        flows: [
          flow([...statesA].reverse(), [...headEdgesA].reverse(), 'complete', 'flow-b'),
          flow([...statesA].reverse(), [...headEdgesA].reverse(), 'complete', 'flow-a'),
        ],
      },
    });

    expect(reversed).toEqual(forward);
    expect(forward.findings.map((f) => `${f.flowId}:${f.destinationStateId}`)).toEqual([
      'flow-a:alt',
      'flow-a:done',
      'flow-b:alt',
      'flow-b:done',
    ]);
  });

  it('prefers minimum cost when parallel edges share the same endpoints', () => {
    const states = [state('start'), state('done', 'success')];
    const previous = flow(states, [auto('start', 'done')]);
    const head = flow(states, [user('start', 'done'), auto('start', 'done')]);

    expect(compare(previous, head).findings).toEqual([]);
  });

  it('rejects unknown edge trigger classifications', () => {
    const states = [state('start'), state('done', 'success')];
    const valid = flow(states, [user('start', 'done')]);
    const unknown = flow(states, [
      {
        from: 'start',
        to: 'done',
        trigger: 'unknown' as JourneyStepDistanceEdge['trigger'],
      },
    ]);

    expect(() => compare(valid, unknown)).toThrow('invalid normalized input');
    expect(() => compare(unknown, valid)).toThrow('invalid normalized input');
  });

  it('rejects oversized inventories beyond traversal bounds', () => {
    const states = Array.from({ length: 10_001 }, (_, i) => state(`s${i}`));
    const oversized = flow(states, []);
    const empty = flow([state('start')], []);

    expect(() => compare(empty, oversized)).toThrow('invalid normalized input');
  });

  it('ignores dangling edges whose endpoints are undeclared', () => {
    const states = [state('start'), state('confirm'), state('done', 'success')];
    const previous = flow(states, [user('start', 'done')]);
    const head = flow(states, [
      auto('start', 'ghost'),
      auto('ghost', 'done'),
      user('start', 'confirm'),
      user('confirm', 'done'),
    ]);

    expect(compare(previous, head).findings).toEqual([
      {
        flowId: 'checkout',
        destinationStateId: 'done',
        previousActionCount: 1,
        headActionCount: 2,
        pathWitness: ['start', 'confirm', 'done'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });
});
