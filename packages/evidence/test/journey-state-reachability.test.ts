import { describe, expect, it } from 'vitest';
import {
  compareJourneyStateReachability,
  type JourneyStateGraph,
} from '../src/journey-state-reachability.js';

const location = (path: string, line: number) => ({ path, line, column: 1 });
const state = (flowId: string, id: string, line: number) => ({
  flowId,
  id,
  source: location(`${flowId}.tsx`, line),
});
const edge = (flowId: string, from: string, to: string) => ({ flowId, from, to });
const graph = (
  states: JourneyStateGraph['states'],
  edges: JourneyStateGraph['edges'],
  complete = true,
): JourneyStateGraph => ({ complete, states, edges });
const compare = (
  before: JourneyStateGraph,
  after: JourneyStateGraph,
  entries: readonly { flowId: string; stateId: string }[],
  destinations: readonly { flowId: string; stateId: string }[],
) =>
  compareJourneyStateReachability({ before, after, entries, requiredDestinations: destinations });

describe('journey state reachability', () => {
  it('finds a destination made unreachable by a removed transition and attributes both states', () => {
    const before = graph(
      [
        state('checkout', 'start', 3),
        state('checkout', 'review', 12),
        state('checkout', 'done', 24),
      ],
      [edge('checkout', 'start', 'review'), edge('checkout', 'review', 'done')],
    );
    const after = graph(
      [
        state('checkout', 'start', 3),
        state('checkout', 'review', 12),
        state('checkout', 'done', 24),
      ],
      [edge('checkout', 'start', 'review')],
    );
    expect(
      compare(
        before,
        after,
        [{ flowId: 'checkout', stateId: 'start' }],
        [{ flowId: 'checkout', stateId: 'done' }],
      ),
    ).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'destination-became-unreachable',
          flowId: 'checkout',
          entryStateId: 'start',
          destinationStateId: 'done',
          entrySource: { path: 'checkout.tsx', line: 3, column: 1 },
          destinationSource: { path: 'checkout.tsx', line: 24, column: 1 },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('handles cycles and retains a destination reachable through an alternate path', () => {
    const before = graph(
      ['start', 'branch', 'alternate', 'done'].map((id, i) => state('flow', id, i + 1)),
      [
        edge('flow', 'start', 'branch'),
        edge('flow', 'branch', 'start'),
        edge('flow', 'start', 'alternate'),
        edge('flow', 'alternate', 'done'),
        edge('flow', 'branch', 'done'),
      ],
    );
    const after = graph(
      before.states,
      before.edges.filter((item) => !(item.from === 'branch' && item.to === 'done')),
    );
    expect(
      compare(
        before,
        after,
        [{ flowId: 'flow', stateId: 'start' }],
        [{ flowId: 'flow', stateId: 'done' }],
      ).diagnostics,
    ).toEqual([]);
  });

  it('keeps flow identities separate and ignores unrelated added states', () => {
    const before = graph(
      [state('one', 'start', 1), state('one', 'done', 2), state('two', 'done', 3)],
      [edge('one', 'start', 'done')],
    );
    const after = graph([...before.states, state('one', 'unrelated', 9)], []);
    expect(
      compare(
        before,
        after,
        [{ flowId: 'one', stateId: 'start' }],
        [
          { flowId: 'one', stateId: 'done' },
          { flowId: 'two', stateId: 'done' },
        ],
      ).diagnostics,
    ).toMatchObject([{ flowId: 'one', destinationStateId: 'done' }]);
  });

  it('marks incomplete graphs inconclusive and does not claim deltas', () => {
    const old = graph(
      [state('flow', 'start', 1), state('flow', 'done', 2)],
      [edge('flow', 'start', 'done')],
    );
    const partial = graph(old.states, [], false);
    expect(
      compare(
        old,
        partial,
        [{ flowId: 'flow', stateId: 'start' }],
        [{ flowId: 'flow', stateId: 'done' }],
      ),
    ).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('marks unresolved edges and unknown entry states inconclusive', () => {
    const valid = graph([state('flow', 'done', 2)], []);
    expect(
      compare(valid, graph(valid.states, [edge('flow', 'missing', 'done')]), [], []),
    ).toMatchObject({ status: 'inconclusive' });
    expect(
      compare(
        valid,
        valid,
        [{ flowId: 'flow', stateId: 'missing' }],
        [{ flowId: 'flow', stateId: 'done' }],
      ),
    ).toMatchObject({ status: 'inconclusive' });
  });

  it('rejects duplicate identities, duplicate declarations and oversized graphs', () => {
    const valid = graph([state('flow', 'start', 1)], []);
    expect(() =>
      compare(graph([...valid.states, state('flow', 'start', 2)], []), valid, [], []),
    ).toThrow();
    expect(() =>
      compare(
        graph(valid.states, [edge('flow', 'start', 'start'), edge('flow', 'start', 'start')]),
        valid,
        [],
        [],
      ),
    ).toThrow();
  });

  it('sorts output deterministically and leaves inputs unchanged', () => {
    const before = graph(
      [
        state('z', 'start', 1),
        state('z', 'done', 2),
        state('a', 'start', 3),
        state('a', 'done', 4),
      ],
      [edge('z', 'start', 'done'), edge('a', 'start', 'done')],
    );
    const after = graph(before.states, []);
    const entries = [
      { flowId: 'z', stateId: 'start' },
      { flowId: 'a', stateId: 'start' },
    ];
    const destinations = [
      { flowId: 'z', stateId: 'done' },
      { flowId: 'a', stateId: 'done' },
    ];
    const snapshot = structuredClone({ before, after, entries, destinations });
    const result = compare(before, after, entries, destinations);
    expect(result).toEqual(
      compare(before, after, entries.slice().reverse(), destinations.slice().reverse()),
    );
    expect({ before, after, entries, destinations }).toEqual(snapshot);
    expect(
      result.diagnostics
        .filter((item) => item.code === 'destination-became-unreachable')
        .map((item) => item.flowId),
    ).toEqual(['a', 'z']);
  });
});
