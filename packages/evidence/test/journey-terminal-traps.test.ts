import { describe, expect, it } from 'vitest';
import {
  compareJourneyTerminalTraps,
  type JourneyTrapFlow,
} from '../src/journey-terminal-traps.js';

const state = (id: string, terminal?: 'success' | 'excluded') => ({
  id,
  ...(terminal ? { terminal } : {}),
  source: { path: `journeys/${id}.ts`, line: 7 },
});
const flow = (
  states: JourneyTrapFlow['states'],
  edges: JourneyTrapFlow['edges'],
): JourneyTrapFlow => ({
  id: 'checkout',
  status: 'complete',
  startStateId: 'start',
  states,
  edges,
});
const compare = (previous: JourneyTrapFlow, head: JourneyTrapFlow) =>
  compareJourneyTerminalTraps({ previous: { flows: [previous] }, head: { flows: [head] } });

describe('journey terminal traps', () => {
  it('reports a newly closed reachable group after its exit is removed', () => {
    const states = [state('start'), state('loop-a'), state('loop-b'), state('done', 'success')];
    const previous = flow(states, [
      { from: 'start', to: 'loop-a' },
      { from: 'loop-a', to: 'loop-b' },
      { from: 'loop-b', to: 'loop-a' },
      { from: 'loop-b', to: 'done' },
    ]);
    const head = flow(states, previous.edges.slice(0, 3));
    expect(compare(previous, head).findings).toEqual([
      {
        flowId: 'checkout',
        entryStateId: 'loop-a',
        groupStateIds: ['loop-a', 'loop-b'],
        source: { path: 'journeys/loop-a.ts', line: 7 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores unreachable loops and reports a singleton self loop', () => {
    const states = [state('start'), state('orphan'), state('self'), state('done', 'success')];
    const previous = flow(states, [
      { from: 'start', to: 'done' },
      { from: 'orphan', to: 'orphan' },
    ]);
    const head = flow(states, [
      { from: 'start', to: 'self' },
      { from: 'self', to: 'self' },
      { from: 'orphan', to: 'orphan' },
    ]);
    expect(
      compare(previous, head).findings.map(({ entryStateId, groupStateIds }) => ({
        entryStateId,
        groupStateIds,
      })),
    ).toEqual([{ entryStateId: 'self', groupStateIds: ['self'] }]);
  });

  it('includes user-triggered loops when another branch can still finish', () => {
    const states = [state('start'), state('interactive'), state('done', 'success')];
    const previous = flow(states, [
      { from: 'start', to: 'done' },
      { from: 'start', to: 'interactive', trigger: 'user' },
      { from: 'interactive', to: 'done', trigger: 'user' },
    ]);
    const head = flow(states, [
      { from: 'start', to: 'done' },
      { from: 'start', to: 'interactive', trigger: 'user' },
      { from: 'interactive', to: 'interactive', trigger: 'user' },
    ]);
    expect(compare(previous, head).findings.map(({ entryStateId }) => entryStateId)).toEqual([
      'interactive',
    ]);
  });

  it('does not report a retry cycle with a cancel path or a group containing a terminal', () => {
    const states = [
      state('start'),
      state('retry'),
      state('cancel', 'excluded'),
      state('done', 'success'),
    ];
    const previous = flow(states, [
      { from: 'start', to: 'retry' },
      { from: 'retry', to: 'retry' },
      { from: 'retry', to: 'cancel' },
      { from: 'cancel', to: 'done' },
    ]);
    const head = flow(states, previous.edges);
    expect(compare(previous, head).findings).toEqual([]);
  });

  it('is stable under transition reordering and ignores unknown destinations', () => {
    const states = [state('start'), state('a'), state('b'), state('done', 'success')];
    const previous = flow(states, [{ from: 'start', to: 'done' }]);
    const edges = [
      { from: 'b', to: 'a' },
      { from: 'start', to: 'a' },
      { from: 'a', to: 'b' },
      { from: 'b', to: 'missing' },
    ];
    const first = compare(previous, flow(states, edges));
    const second = compare(previous, flow([...states].reverse(), [...edges].reverse()));
    expect(first).toEqual(second);
    expect(first.findings.map(({ entryStateId }) => entryStateId)).toEqual(['a']);
  });
});
