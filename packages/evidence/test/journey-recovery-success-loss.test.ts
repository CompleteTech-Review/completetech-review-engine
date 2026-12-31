import { describe, expect, it } from 'vitest';
import { compareJourneyRecoverySuccessLoss } from '../src/journey-recovery-success-loss.js';
import type { JourneyRecoveryFlow } from '../src/journey-recovery-paths.js';

const state = (id: string, terminal?: 'success' | 'excluded') => ({
  id,
  ...(terminal ? { terminal } : {}),
  source: { path: `journeys/${id}.tsx`, line: 12 },
});
const error = (id = 'error') => ({
  ...state(id),
  error: { destinations: [{ kind: 'retry' as const, stateId: 'retry' }] },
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
  compareJourneyRecoverySuccessLoss({ previous: { flows: [previous] }, head: { flows: [head] } });

describe('journey recovery success loss', () => {
  it('reports a retry loop that lost its definite success exit with a deterministic prior witness', () => {
    const states = [state('start'), error(), state('retry'), state('done', 'success')];
    const previous = flow(states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'retry' },
      { from: 'retry', to: 'retry' },
      { from: 'retry', to: 'done' },
    ]);
    const head = flow(states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'retry' },
      { from: 'retry', to: 'retry' },
    ]);
    expect(compare(previous, head).findings).toEqual([
      {
        flowId: 'checkout',
        errorStateId: 'error',
        destinationKind: 'retry',
        destinationStateId: 'retry',
        priorWitness: ['retry', 'done'],
        source: { path: 'journeys/error.tsx', line: 12 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps the destination viable when it has an alternate success branch', () => {
    const states = [
      state('start'),
      error(),
      state('retry'),
      state('branch'),
      state('done', 'success'),
    ];
    const edges = [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'retry' },
      { from: 'retry', to: 'branch' },
      { from: 'branch', to: 'done' },
      { from: 'retry', to: 'retry' },
    ];
    expect(
      compare(flow(states, [...edges, { from: 'retry', to: 'done' }]), flow(states, edges))
        .findings,
    ).toEqual([]);
  });

  it('suppresses a definite regression when a conditional route can still succeed', () => {
    const states = [state('start'), error(), state('retry'), state('done', 'success')];
    const previous = flow(states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'retry' },
      { from: 'retry', to: 'done' },
    ]);
    const head = flow(states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'retry' },
      { from: 'retry', to: 'done', conditional: true },
    ]);
    expect(compare(previous, head).findings).toEqual([]);
  });

  it('ignores an unreachable error and paths that leave a terminal state', () => {
    const states = [state('start'), error('orphan'), state('retry'), state('done', 'success')];
    const previous = flow(states, [
      { from: 'start', to: 'retry' },
      { from: 'orphan', to: 'retry' },
      { from: 'retry', to: 'done' },
    ]);
    const head = flow(states, [
      { from: 'start', to: 'retry' },
      { from: 'orphan', to: 'retry' },
    ]);
    expect(compare(previous, head).findings).toEqual([]);
    const terminalStart = flow(
      [state('start', 'excluded'), error(), state('retry'), state('done', 'success')],
      [
        { from: 'start', to: 'error' },
        { from: 'error', to: 'retry' },
        { from: 'retry', to: 'done' },
      ],
    );
    expect(compare(terminalStart, terminalStart).findings).toEqual([]);
  });

  it('leaves ambiguous inventories inconclusive', () => {
    const states = [state('start'), error(), state('retry'), state('done', 'success')];
    const previous = flow(states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'retry' },
      { from: 'retry', to: 'done' },
    ]);
    const head = {
      ...flow(states, [
        { from: 'start', to: 'error' },
        { from: 'error', to: 'retry' },
      ]),
      status: 'ambiguous' as const,
    };
    expect(compare(previous, head).findings).toEqual([]);
  });
});
