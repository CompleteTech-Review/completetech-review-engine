import { describe, expect, it } from 'vitest';
import {
  compareJourneyTerminalReachability,
  type JourneyReachabilityFlow,
} from '../src/journey-terminal-reachability.js';

const state = (id: string, terminal?: 'success' | 'excluded') => ({
  id,
  ...(terminal ? { terminal } : {}),
});
const flow = (
  states: JourneyReachabilityFlow['states'],
  edges: JourneyReachabilityFlow['edges'],
  status: JourneyReachabilityFlow['status'] = 'complete',
): JourneyReachabilityFlow => ({
  id: 'checkout',
  status,
  startStateId: 'start',
  states,
  edges,
});
const compare = (previous: JourneyReachabilityFlow, head: JourneyReachabilityFlow) =>
  compareJourneyTerminalReachability({ previous: { flows: [previous] }, head: { flows: [head] } });

describe('journey terminal reachability', () => {
  it('reports a newly trapped reachable cycle with a deterministic witness', () => {
    const states = [state('start'), state('loop-a'), state('loop-b'), state('done', 'success')];
    const previous = flow(states, [
      { from: 'start', to: 'loop-a' },
      { from: 'start', to: 'done' },
      { from: 'loop-a', to: 'loop-b' },
      { from: 'loop-b', to: 'loop-a' },
      { from: 'loop-b', to: 'done' },
    ]);
    const head = flow(states, [
      { from: 'start', to: 'loop-a' },
      { from: 'start', to: 'done' },
      { from: 'loop-a', to: 'loop-b' },
      { from: 'loop-b', to: 'loop-a' },
    ]);

    expect(compare(previous, head).findings).toEqual([
      {
        flowId: 'checkout',
        stateIds: ['loop-a', 'loop-b'],
        cycleWitness: ['loop-a', 'loop-b', 'loop-a'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not report an alternate exit or a disconnected cycle', () => {
    const states = [
      state('start'),
      state('loop'),
      state('done', 'success'),
      state('isolated-a'),
      state('isolated-b'),
    ];
    const edges = [
      { from: 'start', to: 'loop' },
      { from: 'loop', to: 'loop' },
      { from: 'loop', to: 'done' },
      { from: 'isolated-a', to: 'isolated-b' },
      { from: 'isolated-b', to: 'isolated-a' },
    ];
    expect(compare(flow(states, edges), flow(states, edges)).findings).toEqual([]);
  });

  it('does not repeat an existing trapped component', () => {
    const states = [state('start'), state('loop'), state('done', 'success')];
    const trapped = flow(states, [
      { from: 'start', to: 'loop' },
      { from: 'loop', to: 'loop' },
    ]);
    expect(compare(trapped, trapped).findings).toEqual([]);
  });

  it('detects an escape edge removed from a previously terminal-reaching cycle', () => {
    const states = [state('start'), state('loop'), state('done', 'success')];
    const previous = flow(states, [
      { from: 'start', to: 'loop' },
      { from: 'start', to: 'done' },
      { from: 'loop', to: 'loop' },
      { from: 'loop', to: 'done' },
    ]);
    const head = flow(states, [
      { from: 'start', to: 'loop' },
      { from: 'start', to: 'done' },
      { from: 'loop', to: 'loop' },
    ]);
    expect(compare(previous, head).findings[0]?.cycleWitness).toEqual(['loop', 'loop']);
  });

  it('leaves incomplete inventories inconclusive', () => {
    const states = [state('start'), state('loop'), state('done', 'success')];
    const complete = flow(states, [
      { from: 'start', to: 'loop' },
      { from: 'loop', to: 'loop' },
      { from: 'loop', to: 'done' },
    ]);
    const trapped = flow(
      states,
      [
        { from: 'start', to: 'loop' },
        { from: 'loop', to: 'loop' },
      ],
      'incomplete',
    );
    expect(compare(complete, trapped).findings).toEqual([]);
    expect(
      compareJourneyTerminalReachability({ previous: { flows: [complete] }, head: { flows: [] } })
        .findings,
    ).toEqual([]);
  });

  it('produces the same sorted findings for permuted flow, state, and edge input', () => {
    const states = [state('start'), state('a'), state('b'), state('done', 'success')];
    const previousEdges = [
      { from: 'start', to: 'a' },
      { from: 'a', to: 'b' },
      { from: 'b', to: 'a' },
      { from: 'b', to: 'done' },
    ];
    const headEdges = previousEdges.slice(0, 3);
    const a = flow(states, previousEdges);
    const b = flow([...states].reverse(), [...previousEdges].reverse());
    const headA = flow(states, headEdges);
    const headB = flow([...states].reverse(), [...headEdges].reverse());
    expect(compare(a, headA)).toEqual(compare(b, headB));
  });
});
