import { describe, expect, it } from 'vitest';
import {
  compareJourneyRecoveryPaths,
  type JourneyRecoveryDestination,
  type JourneyRecoveryFlow,
} from '../src/journey-recovery-paths.js';

const state = (id: string, terminal?: 'success' | 'excluded') => ({
  id,
  ...(terminal ? { terminal } : {}),
  source: { path: `journeys/${id}.tsx`, line: 9 },
});
const flow = (
  states: JourneyRecoveryFlow['states'],
  edges: JourneyRecoveryFlow['edges'],
): JourneyRecoveryFlow => ({
  id: 'checkout',
  status: 'complete',
  startStateId: 'start',
  states,
  edges,
});
const compare = (previous: JourneyRecoveryFlow, head: JourneyRecoveryFlow) =>
  compareJourneyRecoveryPaths({ previous: { flows: [previous] }, head: { flows: [head] } });
const errorState = (
  id = 'error',
  destinations: readonly JourneyRecoveryDestination[] = [{ kind: 'retry', stateId: 'retry' }],
) => ({
  ...state(id),
  error: { destinations },
});

describe('journey recovery paths', () => {
  it('detects a lost retry destination even when another path still reaches success', () => {
    const states = [
      state('start'),
      errorState(),
      state('retry'),
      state('help'),
      state('done', 'success'),
    ];
    const previous = flow(states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'retry' },
      { from: 'start', to: 'help' },
      { from: 'help', to: 'done' },
    ]);
    const head = flow(states, [
      { from: 'start', to: 'error' },
      { from: 'start', to: 'help' },
      { from: 'help', to: 'done' },
    ]);
    expect(compare(previous, head).findings).toEqual([
      {
        flowId: 'checkout',
        errorStateId: 'error',
        destinationKind: 'retry',
        destinationStateId: 'retry',
        priorReachability: 'definite',
        source: { path: 'journeys/error.tsx', line: 9 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('finds indirect routes through cycles and keeps an alternative route', () => {
    const states = [state('start'), errorState(), state('loop'), state('retry')];
    const previous = flow(states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'loop' },
      { from: 'loop', to: 'loop' },
      { from: 'loop', to: 'retry' },
    ]);
    const stillReachable = flow(states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'loop' },
      { from: 'loop', to: 'loop' },
      { from: 'loop', to: 'retry' },
    ]);
    expect(compare(previous, stillReachable).findings).toEqual([]);
    expect(
      compare(
        previous,
        flow(states, [
          { from: 'start', to: 'error' },
          { from: 'error', to: 'loop' },
          { from: 'loop', to: 'loop' },
        ]),
      ).findings,
    ).toHaveLength(1);
  });

  it('marks a lost conditional-only route as possible and handles return destinations', () => {
    const states = [
      state('start'),
      errorState('error', [{ kind: 'return', stateId: 'home' }]),
      state('home'),
    ];
    const previous = flow(states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'home', conditional: true },
    ]);
    const head = flow(states, [{ from: 'start', to: 'error' }]);
    expect(compare(previous, head).findings[0]).toMatchObject({
      destinationKind: 'return',
      destinationStateId: 'home',
      priorReachability: 'possible',
    });
  });

  it('reports removed declared destinations and ignores inaccessible error states', () => {
    const previous = flow(
      [state('start'), errorState(), state('retry'), state('orphan')],
      [
        { from: 'start', to: 'error' },
        { from: 'error', to: 'retry' },
        { from: 'orphan', to: 'retry' },
      ],
    );
    const head = flow(
      [state('start'), errorState(), state('orphan')],
      [{ from: 'start', to: 'error' }],
    );
    expect(compare(previous, head).findings.map((finding) => finding.destinationStateId)).toEqual([
      'retry',
    ]);
  });

  it('reports a removed recovery declaration even when the graph route remains', () => {
    const previous = flow(
      [state('start'), errorState(), state('retry')],
      [
        { from: 'start', to: 'error' },
        { from: 'error', to: 'retry' },
      ],
    );
    const head = flow(
      [state('start'), { ...state('error'), error: { destinations: [] } }, state('retry')],
      [
        { from: 'start', to: 'error' },
        { from: 'error', to: 'retry' },
      ],
    );
    expect(compare(previous, head).findings.map((finding) => finding.destinationKind)).toEqual([
      'retry',
    ]);
  });

  it('scopes repeated state IDs to flows and leaves incomplete or ambiguous snapshots inconclusive', () => {
    const previous = flow(
      [state('start'), errorState(), state('retry')],
      [
        { from: 'start', to: 'error' },
        { from: 'error', to: 'retry' },
      ],
    );
    const head = flow(
      [state('start'), errorState(), state('retry')],
      [{ from: 'start', to: 'error' }],
    );
    const multi = compareJourneyRecoveryPaths({
      previous: {
        flows: [
          { ...previous, id: 'a' },
          { ...previous, id: 'b' },
        ],
      },
      head: {
        flows: [
          { ...head, id: 'b' },
          { ...head, id: 'a' },
        ],
      },
    });
    expect(multi.findings.map((finding) => finding.flowId)).toEqual(['a', 'b']);
    expect(compare(previous, { ...head, status: 'incomplete' }).findings).toEqual([]);
    expect(compare(previous, { ...head, status: 'ambiguous' }).findings).toEqual([]);
  });
});
