import { describe, expect, it } from 'vitest';
import {
  compareJourneyTerminalOutcomeDrift,
  type JourneyOutcomeDriftFlow,
} from '../src/journey-terminal-outcome-drift.js';

const state = (id: string, outcome?: 'success' | 'failure') => ({
  id,
  ...(outcome ? { outcome } : {}),
});
const flow = (
  id: string,
  states: JourneyOutcomeDriftFlow['states'],
  edges: JourneyOutcomeDriftFlow['edges'],
  actions: JourneyOutcomeDriftFlow['actions'] = [{ id: 'submit', stateId: 'action' }],
): JourneyOutcomeDriftFlow => ({
  id,
  status: 'complete',
  startStateId: 'start',
  states,
  edges,
  actions,
});
const compare = (previous: JourneyOutcomeDriftFlow[], head: JourneyOutcomeDriftFlow[]) =>
  compareJourneyTerminalOutcomeDrift({ previous: { flows: previous }, head: { flows: head } });

describe('journey terminal outcome drift', () => {
  it('reports a retained action whose downstream edge changes success into failure', () => {
    const states = [
      state('start'),
      state('action'),
      state('branch'),
      state('done', 'success'),
      state('bad', 'failure'),
    ];
    const before = flow('checkout', states, [
      { from: 'start', to: 'action' },
      { from: 'action', to: 'branch' },
      { from: 'branch', to: 'done' },
      { from: 'branch', to: 'bad', conditional: true },
    ]);
    const after = flow('checkout', states, [
      { from: 'start', to: 'action' },
      { from: 'action', to: 'branch' },
      { from: 'branch', to: 'bad' },
    ]);
    expect(compare([before], [after]).findings).toEqual([
      {
        flowId: 'checkout',
        actionId: 'submit',
        stateId: 'action',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps actions with an alternate success route clear', () => {
    const states = [
      state('start'),
      state('action'),
      state('route'),
      state('done', 'success'),
      state('bad', 'failure'),
    ];
    const before = flow('checkout', states, [
      { from: 'start', to: 'action' },
      { from: 'action', to: 'route' },
      { from: 'route', to: 'done' },
      { from: 'route', to: 'bad' },
    ]);
    const after = flow('checkout', states, [
      { from: 'start', to: 'action' },
      { from: 'action', to: 'route' },
      { from: 'route', to: 'bad' },
      { from: 'route', to: 'done', conditional: true },
    ]);
    expect(compare([before], [after]).findings).toEqual([]);
  });

  it('traverses cycles with exits and does not confuse a terminal-free loop with failure', () => {
    const states = [
      state('start'),
      state('action'),
      state('loop'),
      state('done', 'success'),
      state('bad', 'failure'),
    ];
    const before = flow('checkout', states, [
      { from: 'start', to: 'action' },
      { from: 'action', to: 'loop' },
      { from: 'loop', to: 'loop' },
      { from: 'loop', to: 'done' },
    ]);
    const failure = flow('checkout', states, [
      { from: 'start', to: 'action' },
      { from: 'action', to: 'loop' },
      { from: 'loop', to: 'loop' },
      { from: 'loop', to: 'bad' },
    ]);
    const terminalFree = flow('checkout', states, [
      { from: 'start', to: 'action' },
      { from: 'action', to: 'loop' },
      { from: 'loop', to: 'loop' },
    ]);
    expect(compare([before], [failure]).findings).toHaveLength(1);
    expect(compare([before], [terminalFree]).findings).toEqual([]);
  });

  it('does not report a newly declared terminal with the same outcome', () => {
    const beforeStates = [state('start'), state('action'), state('end', 'success')];
    const afterStates = [
      state('start'),
      state('action'),
      state('end'),
      state('new-end', 'success'),
    ];
    const before = flow('checkout', beforeStates, [
      { from: 'start', to: 'action' },
      { from: 'action', to: 'end' },
    ]);
    const after = flow('checkout', afterStates, [
      { from: 'start', to: 'action' },
      { from: 'action', to: 'new-end' },
    ]);
    expect(compare([before], [after]).findings).toEqual([]);
  });

  it('scopes identical action and state names to their flow', () => {
    const make = (id: string, good: boolean) =>
      flow(
        id,
        [state('start'), state('action'), state('end', good ? 'success' : 'failure')],
        [
          { from: 'start', to: 'action' },
          { from: 'action', to: 'end' },
        ],
      );
    const result = compare([make('a', true), make('b', true)], [make('a', false), make('b', true)]);
    expect(result.findings.map(({ flowId }) => flowId)).toEqual(['a']);
  });

  it('does not infer outcomes when terminal outcome metadata is missing', () => {
    const before = flow(
      'checkout',
      [state('start'), state('action'), state('end')],
      [
        { from: 'start', to: 'action' },
        { from: 'action', to: 'end' },
      ],
    );
    const after = flow(
      'checkout',
      [state('start'), state('action'), state('bad', 'failure')],
      [
        { from: 'start', to: 'action' },
        { from: 'action', to: 'bad' },
      ],
    );
    expect(compare([before], [after]).findings).toEqual([]);
  });
});
