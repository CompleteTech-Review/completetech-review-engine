import { describe, expect, it } from 'vitest';
import { compareJourneyRecoveryConditionalDrift } from '../src/journey-recovery-conditional-drift.js';
import {
  type JourneyRecoveryDestination,
  type JourneyRecoveryFlow,
} from '../src/journey-recovery-paths.js';

const state = (id: string, terminal?: 'success' | 'excluded') => ({
  id,
  ...(terminal ? { terminal } : {}),
  source: { path: `journeys/${id}.tsx`, line: 9 },
});
const errorState = (
  destinations: readonly JourneyRecoveryDestination[] = [{ kind: 'retry', stateId: 'retry' }],
) => ({
  ...state('error'),
  error: { destinations },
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
  compareJourneyRecoveryConditionalDrift({
    previous: { flows: [previous] },
    head: { flows: [head] },
  });

describe('journey recovery conditional drift', () => {
  it('reports conditional-only remaining recovery with a deterministic witness', () => {
    const states = [state('start'), errorState(), state('retry'), state('a'), state('b')];
    const previous = flow(states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'retry' },
    ]);
    const head = flow(states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'b', conditional: true },
      { from: 'b', to: 'retry' },
      { from: 'error', to: 'a', conditional: true },
      { from: 'a', to: 'retry' },
    ]);
    expect(compare(previous, head).findings).toEqual([
      {
        flowId: 'checkout',
        errorStateId: 'error',
        destinationKind: 'retry',
        destinationStateId: 'retry',
        witness: {
          stateIds: ['error', 'a', 'retry'],
          conditionalTransitions: [{ from: 'error', to: 'a' }],
        },
        source: { path: 'journeys/error.tsx', line: 9 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not report a parallel unconditional route or an unconditional detour through a cycle', () => {
    const states = [state('start'), errorState(), state('loop'), state('detour'), state('retry')];
    const previous = flow(states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'retry' },
    ]);
    const head = flow(states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'loop', conditional: true },
      { from: 'loop', to: 'loop' },
      { from: 'loop', to: 'retry' },
      { from: 'error', to: 'detour' },
      { from: 'detour', to: 'retry' },
    ]);
    expect(compare(previous, head).findings).toEqual([]);
  });

  it('does not report conditions that already existed or a removed destination declaration', () => {
    const states = [state('start'), errorState(), state('retry')];
    const priorConditional = flow(states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'retry', conditional: true },
    ]);
    const headConditional = flow(states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'retry', conditional: true },
    ]);
    expect(compare(priorConditional, headConditional).findings).toEqual([]);
    const removedDeclaration = flow(
      [state('start'), { ...state('error'), error: { destinations: [] } }, state('retry')],
      [
        { from: 'start', to: 'error' },
        { from: 'error', to: 'retry', conditional: true },
      ],
    );
    expect(
      compare(
        flow(states, [
          { from: 'start', to: 'error' },
          { from: 'error', to: 'retry' },
        ]),
        removedDeclaration,
      ).findings,
    ).toEqual([]);
  });

  it('ignores unreachable errors and incomplete or ambiguous inventories', () => {
    const states = [state('start'), errorState(), state('retry'), state('orphan')];
    const previous = flow(states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'retry' },
    ]);
    const conditionalHead = flow(states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'retry', conditional: true },
    ]);
    expect(compare(previous, { ...conditionalHead, status: 'incomplete' }).findings).toEqual([]);
    expect(compare(previous, { ...conditionalHead, status: 'ambiguous' }).findings).toEqual([]);
    expect(
      compare(
        previous,
        flow(states, [
          { from: 'start', to: 'orphan' },
          { from: 'error', to: 'retry', conditional: true },
        ]),
      ).findings,
    ).toEqual([]);
  });

  it('tracks return destinations independently and preserves terminal and excluded state graph behavior', () => {
    const states = [
      state('start'),
      errorState([{ kind: 'return', stateId: 'home' }]),
      state('checkpoint', 'success'),
      state('home', 'excluded'),
    ];
    const previous = flow(states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'checkpoint' },
      { from: 'checkpoint', to: 'home' },
    ]);
    const head = flow(states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'checkpoint', conditional: true },
      { from: 'checkpoint', to: 'home' },
    ]);
    expect(compare(previous, head).findings[0]).toMatchObject({
      destinationKind: 'return',
      destinationStateId: 'home',
      witness: { stateIds: ['error', 'checkpoint', 'home'] },
      evidenceLevel: 'model_inferred',
    });
  });
});
