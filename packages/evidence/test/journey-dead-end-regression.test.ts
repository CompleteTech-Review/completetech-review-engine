import { describe, expect, it } from 'vitest';
import { compareJourneyDeadEndRegression } from '../src/journey-dead-end-regression.js';

const state = (id: string, terminal: 'none' | 'success' | 'excluded' = 'none') => ({
  id,
  terminal,
});
const edge = (from: string, action: string, to: string) => ({ from, action, to });
const flow = (
  states: ReturnType<typeof state>[],
  edges: ReturnType<typeof edge>[],
  entryStateId = 'start',
) => ({ id: 'checkout', complete: true, entryStateId, states, edges });
const compare = (before: ReturnType<typeof flow>, after: ReturnType<typeof flow>) =>
  compareJourneyDeadEndRegression({ before: { flows: [before] }, after: { flows: [after] } });

describe('journey dead-end regression', () => {
  it('reports a newly connected orphan with a stable shortest path', () => {
    const states = [state('start'), state('branch'), state('orphan'), state('done', 'success')];
    const before = flow(states, [edge('start', 'go', 'done')]);
    const edges = [
      edge('start', 'direct', 'orphan'),
      edge('start', 'branch', 'branch'),
      edge('branch', 'reach', 'orphan'),
    ];
    const result = compare(before, flow(states, edges));
    expect(compare(before, flow(states, [...edges].reverse()))).toEqual(result);
    expect(result.findings).toEqual([
      {
        flowId: 'checkout',
        stateId: 'orphan',
        kind: 'newly-connected-orphan',
        path: [{ from: 'start', action: 'direct', to: 'orphan' }],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('distinguishes a reachable state that lost its last action', () => {
    const states = [state('start'), state('form'), state('done', 'success')];
    expect(
      compare(
        flow(states, [edge('start', 'open', 'form'), edge('form', 'submit', 'done')]),
        flow(states, [edge('start', 'open', 'form')]),
      ).findings,
    ).toEqual([
      {
        flowId: 'checkout',
        stateId: 'form',
        kind: 'lost-last-action',
        path: [edge('start', 'open', 'form')],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores terminals, unreachable orphans, and cycles that retain exits', () => {
    const states = [
      state('start'),
      state('cycle'),
      state('dead'),
      state('done', 'success'),
      state('cancel', 'excluded'),
    ];
    const edges = [
      edge('start', 'loop', 'cycle'),
      edge('cycle', 'loop', 'cycle'),
      edge('cycle', 'exit', 'done'),
    ];
    const result = compare(
      flow(states, edges),
      flow(states, [...edges, edge('start', 'cancel', 'cancel')]),
    );
    expect(result.findings).toEqual([]);
  });

  it('finds a self-loop as an outgoing action and handles multiple flows sharing labels', () => {
    const a = flow(
      [state('start'), state('loop'), state('done', 'success')],
      [edge('start', 'go', 'loop'), edge('loop', 'again', 'loop')],
    );
    const b = {
      ...flow(
        [state('start'), state('loop'), state('done', 'success')],
        [edge('start', 'go', 'loop'), edge('loop', 'leave', 'done')],
      ),
      id: 'signup',
    };
    const result = compareJourneyDeadEndRegression({
      before: { flows: [a, b] },
      after: { flows: [a, { ...b, edges: [edge('start', 'go', 'loop')] }] },
    });
    expect(result.findings.map(({ flowId, stateId, kind }) => [flowId, stateId, kind])).toEqual([
      ['signup', 'loop', 'lost-last-action'],
    ]);
  });

  it('is independent of edge order and ignores edges with missing destinations', () => {
    const states = [state('start'), state('end', 'success')];
    const expected = compare(
      flow(states, [edge('start', 'go', 'end')]),
      flow(states, [edge('start', 'broken', 'missing')]),
    );
    expect(expected.findings).toEqual([
      {
        flowId: 'checkout',
        stateId: 'start',
        kind: 'lost-last-action',
        path: [],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('requires complete revisions and explicit entry, terminal and state inventory data', () => {
    const valid = flow([state('start'), state('done', 'success')], [edge('start', 'go', 'done')]);
    expect(
      compareJourneyDeadEndRegression({
        before: { flows: [valid] },
        after: { flows: [{ ...valid, complete: false }] },
      }),
    ).toMatchObject({ status: 'inconclusive', findings: [] });
    expect(() =>
      compareJourneyDeadEndRegression({
        before: { flows: [{ ...valid, entryStateId: undefined } as never] },
        after: { flows: [valid] },
      }),
    ).toThrow();
    expect(() =>
      compareJourneyDeadEndRegression({
        before: { flows: [{ ...valid, states: [{ id: 'start' }] }] as never },
        after: { flows: [valid] },
      }),
    ).toThrow();
  });
});
