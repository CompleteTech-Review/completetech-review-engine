import { describe, expect, it } from 'vitest';
import {
  compareJourneyEmptyStateActions,
  type JourneyEmptyStateFlow,
} from '../src/journey-empty-state-actions.js';

const state = (id: string, kind: string, permittedOutcomes: readonly string[] = []) => ({
  id,
  kind,
  permittedOutcomes,
  source: { path: `journeys/${id}.tsx`, line: 12 },
});
const flow = (
  states: JourneyEmptyStateFlow['states'],
  edges: JourneyEmptyStateFlow['edges'],
): JourneyEmptyStateFlow => ({
  id: 'library',
  status: 'complete',
  startStateId: 'start',
  states,
  edges,
});
const compare = (previous: JourneyEmptyStateFlow, head: JourneyEmptyStateFlow) =>
  compareJourneyEmptyStateActions({ previous: { flows: [previous] }, head: { flows: [head] } });

describe('journey empty state actions', () => {
  it('reports a reachable empty state that loses its last enabled permitted action', () => {
    const previous = flow(
      [
        state('start', 'content'),
        state('empty', 'no_items', ['create_first_item']),
        state('form', 'form'),
      ],
      [
        { from: 'start', to: 'empty' },
        { from: 'empty', to: 'form', outcome: 'create_first_item', enabled: true },
      ],
    );
    const head = flow(
      [
        state('start', 'content'),
        state('empty', 'no_items', ['create_first_item']),
        state('form', 'form'),
      ],
      [{ from: 'start', to: 'empty' }],
    );
    expect(compare(previous, head).findings).toEqual([
      {
        flowId: 'library',
        stateId: 'empty',
        stateKind: 'no_items',
        lostOutcomes: ['create_first_item'],
        source: { path: 'journeys/empty.tsx', line: 12 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps the state actionable when an alternate permitted outcome remains usable', () => {
    const states = [
      state('start', 'content'),
      state('empty', 'filtered', ['create_first_item', 'clear_filters']),
    ];
    const previous = flow(states, [
      { from: 'start', to: 'empty' },
      { from: 'empty', to: 'next-a', outcome: 'create_first_item', enabled: true },
      { from: 'empty', to: 'next-b', outcome: 'clear_filters', enabled: true },
    ]);
    const head = flow(states, [
      { from: 'start', to: 'empty' },
      { from: 'empty', to: 'next-b', outcome: 'clear_filters', enabled: true },
    ]);
    expect(compare(previous, head).findings).toEqual([]);
  });

  it('does not treat a visible disabled outgoing transition as usable', () => {
    const states = [
      state('start', 'content'),
      state('empty', 'no_items', ['create_first_item']),
      state('form', 'form'),
    ];
    const previous = flow(states, [
      { from: 'start', to: 'empty' },
      { from: 'empty', to: 'form', outcome: 'create_first_item', enabled: true },
    ]);
    const head = flow(states, [
      { from: 'start', to: 'empty' },
      { from: 'empty', to: 'form', outcome: 'create_first_item', enabled: false },
    ]);
    expect(compare(previous, head).findings).toHaveLength(1);
  });

  it('ignores deliberate terminal empty states and unreachable empty states', () => {
    const previous = flow(
      [
        state('start', 'content'),
        state('terminal', 'nothing_available'),
        state('orphan', 'no_items', ['create_first_item']),
        state('form', 'form'),
      ],
      [
        { from: 'start', to: 'terminal' },
        { from: 'orphan', to: 'form', outcome: 'create_first_item', enabled: true },
      ],
    );
    const head = flow(previous.states, [{ from: 'start', to: 'terminal' }]);
    expect(compare(previous, head).findings).toEqual([]);
  });

  it('does not report definite loss when a permitted head action has an unknown guard', () => {
    const states = [state('start', 'content'), state('empty', 'filtered', ['clear_filters'])];
    const previous = flow(states, [
      { from: 'start', to: 'empty' },
      { from: 'empty', to: 'next', outcome: 'clear_filters', enabled: true },
    ]);
    const head = flow(states, [
      { from: 'start', to: 'empty' },
      { from: 'empty', to: 'next', outcome: 'clear_filters', enabled: true, guard: 'unknown' },
    ]);
    expect(compare(previous, head).findings).toEqual([]);
  });

  it('does not infer prior action availability when its guard was unknown', () => {
    const states = [
      state('start', 'content'),
      state('empty', 'filtered', ['clear_filters']),
      state('next', 'content'),
    ];
    const previous = flow(states, [
      { from: 'start', to: 'empty' },
      { from: 'empty', to: 'next', outcome: 'clear_filters', enabled: true, guard: 'unknown' },
    ]);
    const head = flow(states, [{ from: 'start', to: 'empty' }]);
    expect(compare(previous, head).findings).toEqual([]);
  });

  it('requires matching stable flow and state identities and orders findings deterministically', () => {
    const previous = flow(
      [
        state('start', 'content'),
        state('z-empty', 'no_items', ['create_first_item']),
        state('a-empty', 'filtered', ['clear_filters']),
        state('old-z', 'form'),
        state('old-a', 'content'),
      ],
      [
        { from: 'start', to: 'z-empty' },
        { from: 'start', to: 'a-empty' },
        { from: 'z-empty', to: 'old-z', outcome: 'create_first_item', enabled: true },
        { from: 'a-empty', to: 'old-a', outcome: 'clear_filters', enabled: true },
      ],
    );
    const head = flow(previous.states, [
      { from: 'start', to: 'a-empty' },
      { from: 'start', to: 'z-empty' },
    ]);
    expect(compare(previous, head).findings.map((finding) => finding.stateId)).toEqual([
      'a-empty',
      'z-empty',
    ]);
    expect(
      compareJourneyEmptyStateActions({
        previous: { flows: [{ ...previous, id: 'old-flow' }] },
        head: { flows: [head] },
      }).findings,
    ).toEqual([]);
  });
});
