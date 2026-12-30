import { describe, expect, it } from 'vitest';
import {
  JOURNEY_RECOVERY_STEP_GROWTH_VERSION,
  compareJourneyRecoveryStepGrowth,
  type JourneyRecoveryGoal,
  type JourneyRecoveryStepGrowthEdge,
  type JourneyRecoveryStepGrowthFlow,
  type JourneyRecoveryStepGrowthState,
} from '../src/journey-recovery-step-growth.js';

const state = (id: string, terminal?: 'success' | 'excluded'): JourneyRecoveryStepGrowthState => ({
  id,
  ...(terminal ? { terminal } : {}),
  source: { path: `journeys/${id}.tsx`, line: 12 },
});

const errorState = (
  id = 'error',
  goals: readonly JourneyRecoveryGoal[] = [
    { id: 'retry-payment', kind: 'retry', targetStateIds: ['retry'] },
  ],
): JourneyRecoveryStepGrowthState => ({
  ...state(id),
  error: { goals },
});

const flow = (
  states: readonly JourneyRecoveryStepGrowthState[],
  edges: readonly JourneyRecoveryStepGrowthEdge[],
  overrides: Partial<JourneyRecoveryStepGrowthFlow> = {},
): JourneyRecoveryStepGrowthFlow => ({
  id: 'checkout',
  status: 'complete',
  startStateId: 'start',
  states,
  edges,
  ...overrides,
});

const compare = (previous: JourneyRecoveryStepGrowthFlow, head: JourneyRecoveryStepGrowthFlow) =>
  compareJourneyRecoveryStepGrowth({
    previous: { flows: [previous] },
    head: { flows: [head] },
  });

describe('journey recovery step growth', () => {
  it('detects an added confirmation step and emits a deterministic witness', () => {
    const previous = flow(
      [state('start'), errorState(), state('retry')],
      [
        { from: 'start', to: 'error', kind: 'automatic' },
        { from: 'error', to: 'retry', kind: 'user' },
      ],
    );
    const head = flow(
      [state('start'), errorState(), state('confirm'), state('retry')],
      [
        { from: 'start', to: 'error', kind: 'automatic' },
        { from: 'error', to: 'confirm', kind: 'user' },
        { from: 'confirm', to: 'retry', kind: 'user' },
      ],
    );

    const result = compare(previous, head);
    expect(result.version).toBe(JOURNEY_RECOVERY_STEP_GROWTH_VERSION);
    expect(result.losses).toEqual([]);
    expect(result.findings).toEqual([
      {
        flowId: 'checkout',
        errorStateId: 'error',
        goalId: 'retry-payment',
        goalKind: 'retry',
        previousMinUserActions: 1,
        headMinUserActions: 2,
        deltaUserActions: 1,
        witness: [
          { from: 'error', to: 'confirm', kind: 'user' },
          { from: 'confirm', to: 'retry', kind: 'user' },
        ],
        source: { path: 'journeys/error.tsx', line: 12 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores longer paths when a short alternate route remains', () => {
    const previous = flow(
      [state('start'), errorState(), state('retry')],
      [
        { from: 'start', to: 'error', kind: 'automatic' },
        { from: 'error', to: 'retry', kind: 'user' },
      ],
    );
    const head = flow(
      [state('start'), errorState(), state('confirm'), state('retry')],
      [
        { from: 'start', to: 'error', kind: 'automatic' },
        { from: 'error', to: 'confirm', kind: 'user' },
        { from: 'confirm', to: 'retry', kind: 'user' },
        { from: 'error', to: 'retry', kind: 'user' },
      ],
    );

    expect(compare(previous, head)).toEqual({
      version: JOURNEY_RECOVERY_STEP_GROWTH_VERSION,
      findings: [],
      losses: [],
    });
  });

  it('treats automatic redirects as zero cost and terminates on automatic cycles', () => {
    const previous = flow(
      [state('start'), errorState(), state('redirect-a'), state('redirect-b'), state('retry')],
      [
        { from: 'start', to: 'error', kind: 'automatic' },
        { from: 'error', to: 'redirect-a', kind: 'automatic' },
        { from: 'redirect-a', to: 'redirect-b', kind: 'automatic' },
        { from: 'redirect-b', to: 'redirect-a', kind: 'automatic' },
        { from: 'redirect-b', to: 'retry', kind: 'user' },
      ],
    );
    const head = flow(
      [
        state('start'),
        errorState(),
        state('redirect-a'),
        state('redirect-b'),
        state('redirect-c'),
        state('retry'),
      ],
      [
        { from: 'start', to: 'error', kind: 'automatic' },
        { from: 'error', to: 'redirect-a', kind: 'automatic' },
        { from: 'redirect-a', to: 'redirect-b', kind: 'automatic' },
        { from: 'redirect-b', to: 'redirect-a', kind: 'automatic' },
        { from: 'redirect-b', to: 'redirect-c', kind: 'automatic' },
        { from: 'redirect-c', to: 'redirect-a', kind: 'automatic' },
        { from: 'redirect-c', to: 'retry', kind: 'user' },
      ],
    );

    expect(compare(previous, head)).toEqual({
      version: JOURNEY_RECOVERY_STEP_GROWTH_VERSION,
      findings: [],
      losses: [],
    });

    const autoLoopUnreachable = flow(
      [state('start'), errorState(), state('loop-a'), state('loop-b'), state('retry')],
      [
        { from: 'start', to: 'error', kind: 'automatic' },
        { from: 'error', to: 'loop-a', kind: 'automatic' },
        { from: 'loop-a', to: 'loop-b', kind: 'automatic' },
        { from: 'loop-b', to: 'loop-a', kind: 'automatic' },
      ],
    );

    const lossResult = compare(previous, autoLoopUnreachable);
    expect(lossResult.findings).toEqual([]);
    expect(lossResult.losses).toEqual([
      {
        flowId: 'checkout',
        errorStateId: 'error',
        goalId: 'retry-payment',
        goalKind: 'retry',
        previousMinUserActions: 1,
        reason: 'unreachable_goal',
        source: { path: 'journeys/error.tsx', line: 12 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('prefers an automatic route over a user route when both reach the same goal', () => {
    const previous = flow(
      [state('start'), errorState(), state('retry')],
      [
        { from: 'start', to: 'error', kind: 'automatic' },
        { from: 'error', to: 'retry', kind: 'automatic' },
      ],
    );
    const head = flow(
      [state('start'), errorState(), state('auto-hop'), state('retry')],
      [
        { from: 'start', to: 'error', kind: 'automatic' },
        { from: 'error', to: 'auto-hop', kind: 'automatic' },
        { from: 'auto-hop', to: 'retry', kind: 'automatic' },
        { from: 'error', to: 'retry', kind: 'user' },
      ],
    );

    expect(compare(previous, head)).toEqual({
      version: JOURNEY_RECOVERY_STEP_GROWTH_VERSION,
      findings: [],
      losses: [],
    });
  });

  it('keeps total loss of recovery separate from finite increases', () => {
    const goals: readonly JourneyRecoveryGoal[] = [
      { id: 'retry-payment', kind: 'retry', targetStateIds: ['retry'] },
      { id: 'return-home', kind: 'return', targetStateIds: ['home'] },
    ];
    const previous = flow(
      [state('start'), errorState('error', goals), state('retry'), state('home')],
      [
        { from: 'start', to: 'error', kind: 'automatic' },
        { from: 'error', to: 'retry', kind: 'user' },
        { from: 'error', to: 'home', kind: 'user' },
      ],
    );
    const head = flow(
      [state('start'), errorState('error', goals), state('confirm'), state('retry'), state('home')],
      [
        { from: 'start', to: 'error', kind: 'automatic' },
        { from: 'error', to: 'confirm', kind: 'user' },
        { from: 'confirm', to: 'retry', kind: 'user' },
      ],
    );

    const result = compare(previous, head);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      goalId: 'retry-payment',
      previousMinUserActions: 1,
      headMinUserActions: 2,
      deltaUserActions: 1,
    });
    expect(result.losses).toHaveLength(1);
    expect(result.losses[0]).toMatchObject({
      goalId: 'return-home',
      goalKind: 'return',
      previousMinUserActions: 1,
      reason: 'unreachable_goal',
    });
  });

  it('treats incompatible goal definitions as inconclusive', () => {
    const previous = flow(
      [
        state('start'),
        errorState('error', [{ id: 'recover', kind: 'retry', targetStateIds: ['retry'] }]),
        state('retry'),
        state('home'),
      ],
      [
        { from: 'start', to: 'error', kind: 'automatic' },
        { from: 'error', to: 'retry', kind: 'user' },
      ],
    );
    const kindChanged = flow(
      [
        state('start'),
        errorState('error', [{ id: 'recover', kind: 'return', targetStateIds: ['retry'] }]),
        state('confirm'),
        state('retry'),
      ],
      [
        { from: 'start', to: 'error', kind: 'automatic' },
        { from: 'error', to: 'confirm', kind: 'user' },
        { from: 'confirm', to: 'retry', kind: 'user' },
      ],
    );
    const targetsChanged = flow(
      [
        state('start'),
        errorState('error', [{ id: 'recover', kind: 'retry', targetStateIds: ['home'] }]),
        state('confirm'),
        state('home'),
      ],
      [
        { from: 'start', to: 'error', kind: 'automatic' },
        { from: 'error', to: 'confirm', kind: 'user' },
        { from: 'confirm', to: 'home', kind: 'user' },
      ],
    );

    expect(compare(previous, kindChanged)).toEqual({
      version: JOURNEY_RECOVERY_STEP_GROWTH_VERSION,
      findings: [],
      losses: [],
    });
    expect(compare(previous, targetsChanged)).toEqual({
      version: JOURNEY_RECOVERY_STEP_GROWTH_VERSION,
      findings: [],
      losses: [],
    });
  });

  it('produces identical output and witness when flows, states, edges, goals, and targets are reordered', () => {
    const goalA: JourneyRecoveryGoal = {
      id: 'retry-payment',
      kind: 'retry',
      targetStateIds: ['retry-a', 'retry-b'],
    };
    const goalB: JourneyRecoveryGoal = {
      id: 'return-home',
      kind: 'return',
      targetStateIds: ['home'],
    };

    const previousFlow1 = flow(
      [
        state('start'),
        errorState('error', [goalA, goalB]),
        state('retry-a'),
        state('retry-b'),
        state('home'),
      ],
      [
        { from: 'start', to: 'error', kind: 'automatic' },
        { from: 'error', to: 'retry-a', kind: 'user' },
        { from: 'error', to: 'home', kind: 'user' },
      ],
      { id: 'flow-a' },
    );
    const previousFlow2 = flow(
      [state('start'), errorState('error', [goalB]), state('home')],
      [
        { from: 'start', to: 'error', kind: 'automatic' },
        { from: 'error', to: 'home', kind: 'user' },
      ],
      { id: 'flow-b' },
    );

    const headFlow1 = flow(
      [
        state('start'),
        errorState('error', [goalA, goalB]),
        state('gate-b'),
        state('gate-a'),
        state('retry-a'),
        state('retry-b'),
        state('home'),
      ],
      [
        { from: 'start', to: 'error', kind: 'automatic' },
        { from: 'error', to: 'gate-b', kind: 'user' },
        { from: 'gate-b', to: 'retry-b', kind: 'user' },
        { from: 'error', to: 'gate-a', kind: 'user' },
        { from: 'gate-a', to: 'retry-a', kind: 'user' },
      ],
      { id: 'flow-a' },
    );
    const headFlow2 = flow(
      [state('start'), errorState('error', [goalB]), state('confirm'), state('home')],
      [
        { from: 'start', to: 'error', kind: 'automatic' },
        { from: 'error', to: 'confirm', kind: 'user' },
        { from: 'confirm', to: 'home', kind: 'user' },
      ],
      { id: 'flow-b' },
    );

    const ordered = compareJourneyRecoveryStepGrowth({
      previous: { flows: [previousFlow1, previousFlow2] },
      head: { flows: [headFlow1, headFlow2] },
    });

    const reordered = compareJourneyRecoveryStepGrowth({
      previous: {
        flows: [
          {
            ...previousFlow2,
            states: [...previousFlow2.states].reverse(),
            edges: [...previousFlow2.edges].reverse(),
          },
          {
            ...previousFlow1,
            states: [
              ...previousFlow1.states.filter((s) => s.id !== 'error'),
              errorState('error', [goalB, { ...goalA, targetStateIds: ['retry-b', 'retry-a'] }]),
            ].reverse(),
            edges: [...previousFlow1.edges].reverse(),
          },
        ],
      },
      head: {
        flows: [
          {
            ...headFlow2,
            states: [...headFlow2.states].reverse(),
            edges: [...headFlow2.edges].reverse(),
          },
          {
            ...headFlow1,
            states: [
              ...headFlow1.states.filter((s) => s.id !== 'error'),
              errorState('error', [goalB, { ...goalA, targetStateIds: ['retry-b', 'retry-a'] }]),
            ].reverse(),
            edges: [...headFlow1.edges].reverse(),
          },
        ],
      },
    });

    expect(reordered).toEqual(ordered);
    expect(ordered.findings[0]?.witness).toEqual([
      { from: 'error', to: 'gate-a', kind: 'user' },
      { from: 'gate-a', to: 'retry-a', kind: 'user' },
    ]);
  });

  it('rejects ambiguous identity and leaves incomplete or ambiguous flow snapshots inconclusive', () => {
    const valid = flow(
      [state('start'), errorState(), state('retry')],
      [
        { from: 'start', to: 'error', kind: 'automatic' },
        { from: 'error', to: 'retry', kind: 'user' },
      ],
    );
    const grown = flow(
      [state('start'), errorState(), state('confirm'), state('retry')],
      [
        { from: 'start', to: 'error', kind: 'automatic' },
        { from: 'error', to: 'confirm', kind: 'user' },
        { from: 'confirm', to: 'retry', kind: 'user' },
      ],
    );

    expect(compare(valid, { ...grown, status: 'incomplete' })).toEqual({
      version: JOURNEY_RECOVERY_STEP_GROWTH_VERSION,
      findings: [],
      losses: [],
    });
    expect(compare(valid, { ...grown, status: 'ambiguous' })).toEqual({
      version: JOURNEY_RECOVERY_STEP_GROWTH_VERSION,
      findings: [],
      losses: [],
    });

    expect(() =>
      compareJourneyRecoveryStepGrowth({
        previous: { flows: [valid, valid] },
        head: { flows: [grown] },
      }),
    ).toThrow('invalid normalized input');

    expect(() => compare({ ...valid, states: [...valid.states, state('retry')] }, grown)).toThrow(
      'invalid normalized input',
    );

    expect(() =>
      compare(
        {
          ...valid,
          states: [
            state('start'),
            errorState('error', [
              { id: 'dup', kind: 'retry', targetStateIds: ['retry'] },
              { id: 'dup', kind: 'return', targetStateIds: ['retry'] },
            ]),
            state('retry'),
          ],
        },
        grown,
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      compare(
        {
          ...valid,
          states: [
            state('start'),
            errorState('error', [
              { id: 'dup-target', kind: 'retry', targetStateIds: ['retry', 'retry'] },
            ]),
            state('retry'),
          ],
        },
        grown,
      ),
    ).toThrow('invalid normalized input');
  });

  it('ignores unreachable error states, dangling edges, and handles zero-action goals', () => {
    const previous = flow(
      [state('start'), errorState(), state('orphan'), state('retry')],
      [
        { from: 'start', to: 'retry', kind: 'user' },
        { from: 'error', to: 'retry', kind: 'user' },
        { from: 'error', to: 'missing', kind: 'automatic' },
      ],
    );
    const head = flow(
      [state('start'), errorState(), state('confirm'), state('retry')],
      [
        { from: 'start', to: 'retry', kind: 'user' },
        { from: 'error', to: 'confirm', kind: 'user' },
        { from: 'confirm', to: 'retry', kind: 'user' },
      ],
    );
    expect(compare(previous, head).findings).toEqual([]);
    expect(compare(previous, head).losses).toEqual([]);

    const selfGoalPrev = flow(
      [
        state('start'),
        errorState('error', [{ id: 'stay', kind: 'retry', targetStateIds: ['error'] }]),
      ],
      [{ from: 'start', to: 'error', kind: 'automatic' }],
    );
    expect(compare(selfGoalPrev, selfGoalPrev)).toEqual({
      version: JOURNEY_RECOVERY_STEP_GROWTH_VERSION,
      findings: [],
      losses: [],
    });
  });

  it('enforces input size limits matching journey-recovery-paths', () => {
    const emptyFlow = (id: string): JourneyRecoveryStepGrowthFlow => ({
      id,
      status: 'complete',
      states: [],
      edges: [],
    });

    const tooManyFlows = Array.from({ length: 1_001 }, (_, index) => emptyFlow(`f-${index}`));
    expect(() =>
      compareJourneyRecoveryStepGrowth({
        previous: { flows: tooManyFlows },
        head: { flows: [] },
      }),
    ).toThrow('invalid normalized input');

    const tooManyStates = Array.from({ length: 10_001 }, (_, index) => ({ id: `s-${index}` }));
    expect(() =>
      compareJourneyRecoveryStepGrowth({
        previous: { flows: [{ id: 'f', status: 'complete', states: tooManyStates, edges: [] }] },
        head: { flows: [] },
      }),
    ).toThrow('invalid normalized input');

    const tooManyEdges = Array.from({ length: 20_001 }, (_, index) => ({
      from: 'a',
      to: `b-${index}`,
      kind: 'user' as const,
    }));
    expect(() =>
      compareJourneyRecoveryStepGrowth({
        previous: {
          flows: [{ id: 'f', status: 'complete', states: [{ id: 'a' }], edges: tooManyEdges }],
        },
        head: { flows: [] },
      }),
    ).toThrow('invalid normalized input');

    const tooManyGoals = Array.from({ length: 10_001 }, (_, index) => ({
      id: `g-${index}`,
      kind: 'retry' as const,
      targetStateIds: ['retry'],
    }));
    expect(() =>
      compareJourneyRecoveryStepGrowth({
        previous: {
          flows: [
            {
              id: 'f',
              status: 'complete',
              states: [{ id: 'error', error: { goals: tooManyGoals } }],
              edges: [],
            },
          ],
        },
        head: { flows: [] },
      }),
    ).toThrow('invalid normalized input');
  });
});
