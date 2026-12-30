import { describe, expect, it } from 'vitest';
import {
  compareJourneyAutomaticCycles,
  type JourneyAutomaticCycleFlow,
  type JourneyAutomaticCycleTransition,
} from '../src/journey-automatic-cycles.js';

const state = (id: string, line = 10) => ({
  id,
  source: { path: `journeys/${id}.ts`, line },
});

const auto = (from: string, to: string): JourneyAutomaticCycleTransition => ({
  from,
  to,
  kind: 'automatic',
  guard: 'unconditional',
});

const user = (from: string, to: string): JourneyAutomaticCycleTransition => ({
  from,
  to,
  kind: 'user',
  guard: 'unconditional',
});

const flow = (
  id: string,
  states: JourneyAutomaticCycleFlow['states'],
  transitions: JourneyAutomaticCycleFlow['transitions'],
  status: JourneyAutomaticCycleFlow['status'] = 'complete',
  startStateId: string | undefined = 'start',
): JourneyAutomaticCycleFlow => ({
  id,
  status,
  startStateId,
  states,
  transitions,
});

describe('journey automatic cycles', () => {
  it('detects a newly introduced automatic self-loop', () => {
    const states = [state('start'), state('loading', 22), state('done', 30)];
    const previous = flow('checkout', states, [user('start', 'loading'), auto('loading', 'done')]);
    const head = flow('checkout', states, [user('start', 'loading'), auto('loading', 'loading')]);

    const result = compareJourneyAutomaticCycles({
      previous: { flows: [previous] },
      head: { flows: [head] },
    });

    expect(result.status).toBe('complete');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.uncertainties).toEqual([]);
    expect(result.findings).toEqual([
      {
        code: 'new-automatic-cycle',
        flowId: 'checkout',
        cycle: ['loading', 'loading'],
        source: { path: 'journeys/loading.ts', line: 22 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('detects a multi-state automatic redirect loop with a deterministic witness', () => {
    const states = [
      state('start'),
      state('redirect-c', 13),
      state('redirect-a', 11),
      state('redirect-b', 12),
    ];
    const previous = flow('auth', states, [
      user('start', 'redirect-c'),
      auto('redirect-c', 'redirect-a'),
    ]);
    const head = flow('auth', states, [
      auto('redirect-c', 'redirect-a'),
      auto('redirect-b', 'redirect-c'),
      user('start', 'redirect-c'),
      auto('redirect-a', 'redirect-b'),
    ]);

    const result = compareJourneyAutomaticCycles({
      previous: { flows: [previous] },
      head: { flows: [head] },
    });

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([
      {
        code: 'new-automatic-cycle',
        flowId: 'auth',
        cycle: ['redirect-a', 'redirect-b', 'redirect-c', 'redirect-a'],
        source: { path: 'journeys/redirect-a.ts', line: 11 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not report a user-driven retry loop', () => {
    const states = [state('start'), state('error'), state('retry'), state('done')];
    const previous = flow('payment', states, [auto('start', 'error'), user('error', 'done')]);
    const head = flow('payment', states, [
      auto('start', 'error'),
      user('error', 'retry'),
      auto('retry', 'error'),
    ]);

    const result = compareJourneyAutomaticCycles({
      previous: { flows: [previous] },
      head: { flows: [head] },
    });

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([]);
    expect(result.uncertainties).toEqual([]);
  });

  it('ignores unreachable automatic cycles', () => {
    const states = [state('start'), state('done'), state('orphan-a'), state('orphan-b')];
    const previous = flow('settings', states, [user('start', 'done')]);
    const head = flow('settings', states, [
      user('start', 'done'),
      auto('orphan-a', 'orphan-b'),
      auto('orphan-b', 'orphan-a'),
    ]);

    const result = compareJourneyAutomaticCycles({
      previous: { flows: [previous] },
      head: { flows: [head] },
    });

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([]);
    expect(result.uncertainties).toEqual([]);
  });

  it('does not report an automatic cycle that already existed in previous', () => {
    const states = [state('start'), state('spin-a'), state('spin-b')];
    const shared = [user('start', 'spin-a'), auto('spin-a', 'spin-b'), auto('spin-b', 'spin-a')];

    const result = compareJourneyAutomaticCycles({
      previous: { flows: [flow('onboarding', states, shared)] },
      head: { flows: [flow('onboarding', states, [...shared].reverse())] },
    });

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([]);
    expect(result.uncertainties).toEqual([]);
  });

  it('keeps identical state names isolated per flow ID', () => {
    const states = [state('start'), state('loading', 15), state('done')];
    const previousA = flow('flow-a', states, [user('start', 'loading'), auto('loading', 'done')]);
    const headA = flow('flow-a', states, [user('start', 'loading'), auto('loading', 'loading')]);
    const previousB = flow('flow-b', states, [
      user('start', 'loading'),
      auto('loading', 'loading'),
    ]);
    const headB = flow('flow-b', states, [user('start', 'loading'), auto('loading', 'loading')]);

    const result = compareJourneyAutomaticCycles({
      previous: { flows: [previousB, previousA] },
      head: { flows: [headB, headA] },
    });

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([
      {
        code: 'new-automatic-cycle',
        flowId: 'flow-a',
        cycle: ['loading', 'loading'],
        source: { path: 'journeys/loading.ts', line: 15 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('treats ambiguous guards, unknown transitions, multiple successors, and incomplete flows as uncertain', () => {
    const states = [state('start'), state('a'), state('b')];
    const base = flow('checkout', states, [user('start', 'a'), auto('a', 'b')]);

    const ambiguousGuard = compareJourneyAutomaticCycles({
      previous: { flows: [base] },
      head: {
        flows: [
          flow('checkout', states, [
            user('start', 'a'),
            { from: 'a', to: 'a', kind: 'automatic', guard: 'ambiguous' },
          ]),
        ],
      },
    });
    expect(ambiguousGuard.status).toBe('uncertain');
    expect(ambiguousGuard.findings).toEqual([]);
    expect(ambiguousGuard.uncertainties).toEqual([
      {
        flowId: 'checkout',
        reason: 'ambiguous-guard',
        stateId: 'a',
        evidenceLevel: 'model_inferred',
      },
    ]);

    const unknownKind = compareJourneyAutomaticCycles({
      previous: { flows: [base] },
      head: {
        flows: [
          flow('checkout', states, [
            user('start', 'a'),
            { from: 'a', to: 'a', kind: 'unknown', guard: 'unconditional' },
          ]),
        ],
      },
    });
    expect(unknownKind.status).toBe('uncertain');
    expect(unknownKind.findings).toEqual([]);
    expect(unknownKind.uncertainties).toEqual([
      {
        flowId: 'checkout',
        reason: 'unknown-transition-kind',
        stateId: 'a',
        evidenceLevel: 'model_inferred',
      },
    ]);

    const multiAuto = compareJourneyAutomaticCycles({
      previous: { flows: [base] },
      head: {
        flows: [flow('checkout', states, [user('start', 'a'), auto('a', 'a'), auto('a', 'b')])],
      },
    });
    expect(multiAuto.status).toBe('uncertain');
    expect(multiAuto.findings).toEqual([]);
    expect(multiAuto.uncertainties).toEqual([
      {
        flowId: 'checkout',
        reason: 'multiple-automatic-successors',
        stateId: 'a',
        evidenceLevel: 'model_inferred',
      },
    ]);

    const incompleteFlow = compareJourneyAutomaticCycles({
      previous: { flows: [base] },
      head: {
        flows: [flow('checkout', states, [user('start', 'a'), auto('a', 'a')], 'incomplete')],
      },
    });
    expect(incompleteFlow.status).toBe('uncertain');
    expect(incompleteFlow.findings).toEqual([]);
    expect(incompleteFlow.uncertainties).toEqual([
      { flowId: 'checkout', reason: 'flow-incomplete', evidenceLevel: 'model_inferred' },
    ]);

    const unmatchedFlow = compareJourneyAutomaticCycles({
      previous: { flows: [] },
      head: { flows: [flow('new-flow', states, [user('start', 'a'), auto('a', 'a')])] },
    });
    expect(unmatchedFlow.status).toBe('uncertain');
    expect(unmatchedFlow.findings).toEqual([]);
    expect(unmatchedFlow.uncertainties).toEqual([
      { flowId: 'new-flow', reason: 'unmatched-flow', evidenceLevel: 'model_inferred' },
    ]);
  });

  it('rejects malformed normalized input', () => {
    expect(() =>
      compareJourneyAutomaticCycles({
        previous: { flows: [{ ...flow('bad id', [], []) }] },
        head: { flows: [] },
      }),
    ).toThrow('invalid normalized input');
  });
});
