import { describe, expect, it } from 'vitest';
import {
  compareJourneyExclusiveBranchReentry,
  type JourneyExclusiveBranchReentryInput,
} from '../src/journey-exclusive-branch-reentry.js';

const state = (flowId: string, id: string) => ({
  flowId,
  id,
  source: { path: 'flow.ts', line: 1, column: 1 },
});
const edge = (flowId: string, from: string, to: string) => ({ flowId, from, to });
const graph = (states: string[], edges: ReturnType<typeof edge>[], complete = true) => ({
  complete,
  states: [...new Set([...states, 'reset'])].map((id) => state('flow', id)),
  edges,
});
const base = (before: ReturnType<typeof graph>, after: ReturnType<typeof graph>, extras = {}) =>
  ({
    before,
    after,
    entries: [{ flowId: 'flow', stateId: 'entry' }],
    exclusivePairs: [{ flowId: 'flow', firstStateId: 'a', secondStateId: 'b' }],
    resetStates: [{ flowId: 'flow', stateId: 'reset' }],
    ...extras,
  }) as JourneyExclusiveBranchReentryInput;

describe('journey exclusive branch reentry', () => {
  it('reports a shortest back path that opens the incompatible branch', () => {
    const before = graph(['entry', 'a', 'b'], [edge('flow', 'entry', 'a')]);
    const after = graph(
      ['entry', 'a', 'back', 'b'],
      [edge('flow', 'entry', 'a'), edge('flow', 'a', 'back'), edge('flow', 'back', 'b')],
    );
    const result = compareJourneyExclusiveBranchReentry(base(before, after));
    expect(result).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'exclusive-branch-reentry',
          visitOrder: ['a', 'b'],
          stateIds: ['entry', 'a', 'back', 'b'],
        },
      ],
    });
  });

  it('allows switching when a caller-declared reset intervenes', () => {
    const after = graph(
      ['entry', 'a', 'reset', 'b'],
      [edge('flow', 'entry', 'a'), edge('flow', 'a', 'reset'), edge('flow', 'reset', 'b')],
    );
    expect(
      compareJourneyExclusiveBranchReentry(base(graph(['entry', 'a', 'b'], []), after)).diagnostics,
    ).toEqual([]);
  });

  it('ignores disconnected pair states', () => {
    const after = graph(['entry', 'a', 'b'], []);
    expect(
      compareJourneyExclusiveBranchReentry(base(graph(['entry', 'a', 'b'], []), after)).diagnostics,
    ).toEqual([]);
  });

  it('handles cycles and finds the shortest reentry witness', () => {
    const after = graph(
      ['entry', 'a', 'loop', 'b'],
      [
        edge('flow', 'entry', 'a'),
        edge('flow', 'a', 'loop'),
        edge('flow', 'loop', 'loop'),
        edge('flow', 'loop', 'b'),
      ],
    );
    const result = compareJourneyExclusiveBranchReentry(
      base(graph(['entry', 'a', 'b'], []), after),
    );
    expect(result.diagnostics[0]).toMatchObject({ stateIds: ['entry', 'a', 'loop', 'b'] });
  });

  it('chooses deterministically between equal length paths independent of edge order', () => {
    const states = ['entry', 'a', 'z', 'm', 'b'];
    const edges = [
      edge('flow', 'entry', 'a'),
      edge('flow', 'a', 'z'),
      edge('flow', 'z', 'b'),
      edge('flow', 'a', 'm'),
      edge('flow', 'm', 'b'),
    ];
    const a = compareJourneyExclusiveBranchReentry(base(graph(states, []), graph(states, edges)));
    const b = compareJourneyExclusiveBranchReentry(
      base(graph(states, []), graph(states, [...edges].reverse())),
    );
    expect(a).toEqual(b);
    expect(a.diagnostics[0]).toMatchObject({ stateIds: ['entry', 'a', 'm', 'b'] });
  });

  it('keeps identical state IDs in independent flows separate', () => {
    const states = [
      state('one', 'entry'),
      state('one', 'a'),
      state('one', 'b'),
      state('two', 'entry'),
      state('two', 'a'),
      state('two', 'b'),
    ];
    const after = {
      complete: true,
      states,
      edges: [edge('one', 'entry', 'a'), edge('one', 'a', 'b'), edge('two', 'entry', 'b')],
    };
    const before = { complete: true, states, edges: [] };
    const result = compareJourneyExclusiveBranchReentry({
      before,
      after,
      entries: [
        { flowId: 'one', stateId: 'entry' },
        { flowId: 'two', stateId: 'entry' },
      ],
      exclusivePairs: [
        { flowId: 'one', firstStateId: 'a', secondStateId: 'b' },
        { flowId: 'two', firstStateId: 'a', secondStateId: 'b' },
      ],
      resetStates: [],
    });
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({ flowId: 'one', stateIds: ['entry', 'a', 'b'] });
  });

  it('distinguishes incomplete graphs and dangling edges from a clean comparison', () => {
    const complete = graph(['entry', 'a', 'b'], []);
    expect(
      compareJourneyExclusiveBranchReentry(base(graph(['entry', 'a', 'b'], [], false), complete)),
    ).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
    const dangling = { ...complete, edges: [edge('flow', 'entry', 'missing')] };
    expect(compareJourneyExclusiveBranchReentry(base(complete, dangling)).status).toBe(
      'inconclusive',
    );
    expect(compareJourneyExclusiveBranchReentry(base(complete, complete))).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
  });
});
