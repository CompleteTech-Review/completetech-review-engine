import { describe, expect, it } from 'vitest';
import {
  compareJourneyErrorRetryLoops,
  type JourneyErrorRetryFlow,
} from '../src/journey-error-retry-loop.js';

const flow = (
  states: JourneyErrorRetryFlow['states'],
  transitions: JourneyErrorRetryFlow['transitions'],
): JourneyErrorRetryFlow => ({
  id: 'checkout',
  status: 'complete',
  startStateId: 'start',
  states,
  transitions,
});
const compare = (previous: JourneyErrorRetryFlow, head: JourneyErrorRetryFlow) =>
  compareJourneyErrorRetryLoops({ previous: { flows: [previous] }, head: { flows: [head] } });
const state = (id: string, classification?: 'error' | 'success' | 'safe_exit') => ({
  id,
  ...(classification ? { classification } : {}),
});
const user = (from: string, to: string, action: 'retry' | 'other') => ({
  from,
  to,
  trigger: 'user' as const,
  action,
});

describe('journey error retry loops', () => {
  it('reports a user retry self-loop that lost a previously reachable safe destination', () => {
    const states = [state('start'), state('error', 'error'), state('done', 'safe_exit')];
    const previous = flow(states, [
      user('start', 'error', 'other'),
      user('error', 'done', 'other'),
    ]);
    const head = flow(states, [user('start', 'error', 'other'), user('error', 'error', 'retry')]);
    expect(compare(previous, head).findings).toEqual([
      {
        flowId: 'checkout',
        errorStateId: 'error',
        cycleStateIds: ['error'],
        cycleWitness: ['error', 'error'],
        lostDestinations: [{ stateId: 'done', classification: 'safe_exit' }],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('finds alternating retry screens and retains deterministic witnesses', () => {
    const states = [
      state('start'),
      state('error', 'error'),
      state('retry'),
      state('done', 'success'),
    ];
    const previous = flow(states, [
      user('start', 'error', 'other'),
      user('error', 'done', 'other'),
    ]);
    const head = flow(states, [
      user('start', 'error', 'other'),
      user('error', 'retry', 'retry'),
      user('retry', 'error', 'retry'),
    ]);
    expect(compare(previous, head).findings[0]).toMatchObject({
      cycleStateIds: ['error', 'retry'],
      cycleWitness: ['error', 'retry', 'error'],
      lostDestinations: [{ stateId: 'done', classification: 'success' }],
    });
  });

  it('suppresses a cycle when another user action escapes through multiple steps', () => {
    const states = [
      state('start'),
      state('error', 'error'),
      state('retry'),
      state('help'),
      state('done', 'safe_exit'),
    ];
    const previous = flow(states, [
      user('start', 'error', 'other'),
      user('error', 'done', 'other'),
    ]);
    const head = flow(states, [
      user('start', 'error', 'other'),
      user('error', 'retry', 'retry'),
      user('retry', 'error', 'retry'),
      user('error', 'help', 'other'),
      user('help', 'done', 'other'),
    ]);
    expect(compare(previous, head).findings).toEqual([]);
  });

  it('ignores automatic cycles, unreachable errors, and states without outgoing transitions', () => {
    const states = [
      state('start'),
      state('error', 'error'),
      state('retry'),
      state('done', 'success'),
    ];
    const previous = flow(states, [
      user('start', 'error', 'other'),
      user('error', 'done', 'other'),
    ]);
    const automatic = flow(states, [
      user('start', 'error', 'other'),
      { from: 'error', to: 'error', trigger: 'automatic', action: 'retry' },
    ]);
    expect(compare(previous, automatic).findings).toEqual([]);
    const unreachable = flow(states, [user('error', 'error', 'retry')]);
    expect(compare(previous, unreachable).findings).toEqual([]);
    const deadEnd = flow(states, [user('start', 'error', 'other')]);
    expect(compare(previous, deadEnd).findings).toEqual([]);
  });

  it('ignores missing targets and incomplete matched flows', () => {
    const states = [state('start'), state('error', 'error'), state('done', 'success')];
    const previous = flow(states, [
      user('start', 'error', 'other'),
      user('error', 'done', 'other'),
    ]);
    const head = flow(states, [
      user('start', 'error', 'other'),
      user('error', 'error', 'retry'),
      user('error', 'missing', 'other'),
    ]);
    expect(compare(previous, head).findings[0]?.lostDestinations).toEqual([
      { stateId: 'done', classification: 'success' },
    ]);
    expect(compare(previous, { ...head, status: 'incomplete' }).findings).toEqual([]);
  });
});
