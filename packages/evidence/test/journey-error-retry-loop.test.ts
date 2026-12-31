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
  it('checks every error in a cycle, even when earlier errors were not eligible', () => {
    const headStates = [
      state('start'),
      state('err_a', 'error'),
      state('err_b', 'error'),
      state('done', 'safe_exit'),
    ];
    const head = flow(headStates, [
      user('start', 'err_b', 'other'),
      user('err_b', 'err_a', 'retry'),
      user('err_a', 'err_b', 'retry'),
    ]);
    for (const earlierStates of [
      [state('start'), state('err_b', 'error'), state('done', 'safe_exit')],
      [
        state('start'),
        state('err_a', 'error'),
        state('err_b', 'error'),
        state('done', 'safe_exit'),
      ],
      [state('start'), state('err_a'), state('err_b', 'error'), state('done', 'safe_exit')],
    ]) {
      const previous = flow(earlierStates, [
        user('start', 'err_b', 'other'),
        user('err_b', 'done', 'other'),
      ]);
      expect(compare(previous, head).findings.map((finding) => finding.errorStateId)).toEqual([
        'err_b',
      ]);
    }
    const noExitForFirst = flow(headStates, [
      user('start', 'err_a', 'other'),
      user('start', 'err_b', 'other'),
      user('err_b', 'done', 'other'),
    ]);
    expect(compare(noExitForFirst, head).findings.map((finding) => finding.errorStateId)).toEqual([
      'err_b',
    ]);
    const bothEligible = flow(headStates, [
      user('start', 'err_a', 'other'),
      user('start', 'err_b', 'other'),
      user('err_a', 'done', 'other'),
      user('err_b', 'done', 'other'),
    ]);
    expect(compare(bothEligible, head).findings.map((finding) => finding.errorStateId)).toEqual([
      'err_a',
      'err_b',
    ]);
  });

  it('reports a new self-loop inside an old retry cycle when its exit is lost', () => {
    const states = [
      state('start'),
      state('error', 'error'),
      state('retry'),
      state('done', 'safe_exit'),
    ];
    const previous = flow(states, [
      user('start', 'error', 'other'),
      user('error', 'retry', 'retry'),
      user('retry', 'error', 'retry'),
      user('retry', 'done', 'other'),
    ]);
    const head = flow(states, [user('start', 'error', 'other'), user('error', 'error', 'retry')]);
    expect(compare(previous, head).findings[0]).toMatchObject({
      cycleStateIds: ['error'],
      cycleWitness: ['error', 'error'],
      lostDestinations: [{ stateId: 'done', classification: 'safe_exit' }],
    });
  });

  it('only treats witness transitions as old when they were user retries', () => {
    const states = [state('start'), state('error', 'error'), state('done', 'success')];
    const head = flow(states, [user('start', 'error', 'other'), user('error', 'error', 'retry')]);
    for (const transition of [
      user('error', 'error', 'retry'),
      user('error', 'error', 'other'),
      { from: 'error', to: 'error', trigger: 'automatic' as const, action: 'retry' as const },
    ]) {
      const previous = flow(states, [
        user('start', 'error', 'other'),
        transition,
        user('error', 'done', 'other'),
      ]);
      expect(compare(previous, head).findings).toHaveLength(
        transition.trigger === 'user' && transition.action === 'retry' ? 0 : 1,
      );
    }
  });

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
