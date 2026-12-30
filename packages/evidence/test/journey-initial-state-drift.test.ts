import { describe, expect, it } from 'vitest';
import { compareJourneyInitialStateDrift } from '../src/journey-initial-state-drift.js';

const entry = (flowId: string, name: string, stateId: string) => ({ flowId, name, stateId });
const edge = (flowId: string, sourceState: string, action: string, destinationState: string) => ({
  flowId,
  sourceState,
  action,
  destinationState,
});
const snapshot = (
  states: readonly { flowId: string; stateId: string }[],
  entries: ReturnType<typeof entry>[],
  edges: ReturnType<typeof edge>[] = [],
  complete = true,
) => ({ complete, states, entries, edges });
const states = (flowId: string, ...stateIds: string[]) =>
  stateIds.map((stateId) => ({ flowId, stateId }));
const compare = (before: unknown, after: unknown) =>
  compareJourneyInitialStateDrift({ before: before as never, after: after as never });

describe('journey initial state drift', () => {
  it('detects reachability loss per named entry, even when entries share a destination', () => {
    const old = snapshot(
      states('checkout', 'desktop-start', 'mobile-start', 'shared', 'done'),
      [entry('checkout', 'desktop', 'desktop-start'), entry('checkout', 'mobile', 'mobile-start')],
      [
        edge('checkout', 'desktop-start', 'continue', 'shared'),
        edge('checkout', 'mobile-start', 'continue', 'shared'),
        edge('checkout', 'shared', 'finish', 'done'),
      ],
    );
    const head = snapshot(
      states('checkout', 'desktop-start', 'mobile-start', 'shared', 'done'),
      [entry('checkout', 'desktop', 'desktop-start'), entry('checkout', 'mobile', 'mobile-start')],
      [
        edge('checkout', 'desktop-start', 'continue', 'shared'),
        edge('checkout', 'mobile-start', 'continue', 'shared'),
      ],
    );
    expect(compare(old, head).diagnostics).toEqual([
      {
        code: 'newly-unreachable',
        flowId: 'checkout',
        entryName: 'desktop',
        entryStateId: 'desktop-start',
        stateId: 'done',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'newly-unreachable',
        flowId: 'checkout',
        entryName: 'mobile',
        entryStateId: 'mobile-start',
        stateId: 'done',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('preserves states reachable by alternate paths and handles cycles and self loops', () => {
    const old = snapshot(
      states('f', 'start', 'left', 'right', 'done'),
      [entry('f', 'main', 'start')],
      [
        edge('f', 'start', 'left', 'left'),
        edge('f', 'start', 'right', 'right'),
        edge('f', 'left', 'loop', 'left'),
        edge('f', 'left', 'next', 'done'),
        edge('f', 'right', 'next', 'done'),
        edge('f', 'done', 'again', 'start'),
      ],
    );
    const head = snapshot(
      states('f', 'start', 'left', 'right', 'done'),
      [entry('f', 'main', 'start')],
      [
        edge('f', 'start', 'right', 'right'),
        edge('f', 'right', 'next', 'done'),
        edge('f', 'done', 'again', 'start'),
      ],
    );
    expect(compare(old, head).diagnostics).toEqual([
      {
        code: 'newly-unreachable',
        flowId: 'f',
        entryName: 'main',
        entryStateId: 'start',
        stateId: 'left',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps same entry names isolated by flow identity', () => {
    const before = snapshot(
      [...states('a', 'start', 'lost'), ...states('b', 'start', 'lost')],
      [entry('a', 'home', 'start'), entry('b', 'home', 'start')],
      [edge('a', 'start', 'go', 'lost'), edge('b', 'start', 'go', 'lost')],
    );
    const after = snapshot(
      [...states('a', 'start', 'lost'), ...states('b', 'start', 'lost')],
      [entry('a', 'home', 'start'), entry('b', 'home', 'start')],
      [edge('b', 'start', 'go', 'lost')],
    );
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'newly-unreachable',
        flowId: 'a',
        entryName: 'home',
        entryStateId: 'start',
        stateId: 'lost',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports removed and retargeted entries, and a destination absent from the head inventory', () => {
    const before = snapshot(
      states('f', 'start', 'old', 'gone'),
      [entry('f', 'kept', 'start'), entry('f', 'removed', 'gone')],
      [edge('f', 'start', 'go', 'old')],
    );
    const after = snapshot(
      states('f', 'start', 'new', 'gone'),
      [entry('f', 'kept', 'new')],
      [edge('f', 'start', 'go', 'unlisted')],
    );
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'missing-destination',
        ...edge('f', 'start', 'go', 'unlisted'),
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'retargeted-entry',
        flowId: 'f',
        name: 'kept',
        beforeStateId: 'start',
        afterStateId: 'new',
        evidenceLevel: 'model_inferred',
      },
      { code: 'removed-entry', ...entry('f', 'removed', 'gone'), evidenceLevel: 'model_inferred' },
    ]);
  });

  it('does not call an inventory removal newly unreachable for a retained entry', () => {
    const before = snapshot(
      states('f', 'start', 'gone'),
      [entry('f', 'main', 'start')],
      [edge('f', 'start', 'go', 'gone')],
    );
    const after = snapshot(
      states('f', 'start'),
      [entry('f', 'main', 'start')],
      [edge('f', 'start', 'go', 'gone')],
    );
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'missing-destination',
        ...edge('f', 'start', 'go', 'gone'),
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'newly-unreachable',
        flowId: 'f',
        entryName: 'main',
        entryStateId: 'start',
        stateId: 'gone',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('marks incomplete snapshots inconclusive and validates their shape', () => {
    const before = snapshot(states('f', 'start'), [entry('f', 'main', 'start')]);
    expect(compare(before, snapshot([], [], [], false))).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      evidenceLevel: 'model_inferred',
    });
    expect(() => compare(before, snapshot([{ flowId: 'f', stateId: ' ' }], []))).toThrow();
  });
});
