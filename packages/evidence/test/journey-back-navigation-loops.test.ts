import { describe, expect, it } from 'vitest';
import {
  JOURNEY_BACK_NAVIGATION_LOOPS_VERSION,
  compareJourneyBackNavigationLoops,
  type JourneyBackNavigationFlow,
  type JourneyBackNavigationTransition,
} from '../src/journey-back-navigation-loops.js';

const flow = (
  id: string,
  states: readonly string[],
  transitions: readonly JourneyBackNavigationTransition[],
  overrides: Partial<JourneyBackNavigationFlow> = {},
): JourneyBackNavigationFlow => ({
  id,
  status: 'complete',
  ...(states[0] !== undefined ? { entryStateId: states[0] } : {}),
  states: states.map((stateId) => ({ id: stateId })),
  transitions,
  ...overrides,
});

const other = (from: string, to: string): JourneyBackNavigationTransition => ({
  from,
  to,
  action: 'other',
});

const back = (
  from: string,
  to?: string,
  options: Pick<JourneyBackNavigationTransition, 'resolution' | 'resolved'> = {},
): JourneyBackNavigationTransition => ({
  from,
  ...(to !== undefined ? { to } : {}),
  action: 'back',
  ...options,
});

describe('journey back navigation loops', () => {
  it('reports a newly cyclic deterministic Back chain with a closed witness', () => {
    const base = flow(
      'checkout',
      ['entry', 'shipping', 'payment'],
      [
        other('entry', 'shipping'),
        other('shipping', 'payment'),
        back('payment', 'shipping'),
        back('shipping', 'entry'),
      ],
    );
    const head = flow(
      'checkout',
      ['entry', 'shipping', 'payment'],
      [
        other('entry', 'shipping'),
        other('shipping', 'payment'),
        back('payment', 'shipping'),
        back('shipping', 'payment'),
      ],
    );

    const result = compareJourneyBackNavigationLoops({
      base: { flows: [base] },
      head: { flows: [head] },
    });

    expect(result).toEqual({
      version: JOURNEY_BACK_NAVIGATION_LOOPS_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      findings: [
        {
          flowId: 'checkout',
          startStateId: 'payment',
          cycleStateIds: ['payment', 'shipping'],
          cycleWitness: ['payment', 'shipping', 'payment'],
          pathToCycle: ['payment'],
          baseTerminalStateId: 'entry',
          evidenceLevel: 'model_inferred',
        },
        {
          flowId: 'checkout',
          startStateId: 'shipping',
          cycleStateIds: ['payment', 'shipping'],
          cycleWitness: ['shipping', 'payment', 'shipping'],
          pathToCycle: ['shipping'],
          baseTerminalStateId: 'entry',
          evidenceLevel: 'model_inferred',
        },
      ],
      diagnostics: [],
    });
  });

  it('reports a newly introduced Back self-loop', () => {
    const base = flow(
      'settings',
      ['entry', 'profile'],
      [other('entry', 'profile'), back('profile', 'entry')],
    );
    const head = flow(
      'settings',
      ['entry', 'profile'],
      [other('entry', 'profile'), back('profile', 'profile')],
    );

    const result = compareJourneyBackNavigationLoops({
      base: { flows: [base] },
      head: { flows: [head] },
    });

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([
      {
        flowId: 'settings',
        startStateId: 'profile',
        cycleStateIds: ['profile'],
        cycleWitness: ['profile', 'profile'],
        pathToCycle: ['profile'],
        baseTerminalStateId: 'entry',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not mask a Back loop when an ordinary forward exit exists', () => {
    const base = flow(
      'wizard',
      ['entry', 'step_a', 'step_b', 'done'],
      [
        other('entry', 'step_a'),
        other('step_a', 'step_b'),
        other('step_b', 'done'),
        back('step_b', 'step_a'),
        back('step_a', 'entry'),
      ],
    );
    const head = flow(
      'wizard',
      ['entry', 'step_a', 'step_b', 'done'],
      [
        other('entry', 'step_a'),
        other('step_a', 'step_b'),
        other('step_b', 'done'),
        back('step_b', 'step_a'),
        back('step_a', 'step_b'),
      ],
    );

    const result = compareJourneyBackNavigationLoops({
      base: { flows: [base] },
      head: { flows: [head] },
    });

    expect(result.status).toBe('complete');
    expect(result.findings.map((finding) => finding.startStateId)).toEqual(['step_a', 'step_b']);
    expect(result.findings.every((finding) => finding.evidenceLevel === 'model_inferred')).toBe(
      true,
    );
  });

  it('ignores disconnected states not reachable from the flow entry via ordinary transitions', () => {
    const base = flow(
      'checkout',
      ['entry', 'orphan_a', 'orphan_b'],
      [back('orphan_a', 'orphan_b')],
    );
    const head = flow(
      'checkout',
      ['entry', 'orphan_a', 'orphan_b'],
      [back('orphan_a', 'orphan_b'), back('orphan_b', 'orphan_a')],
    );

    const result = compareJourneyBackNavigationLoops({
      base: { flows: [base] },
      head: { flows: [head] },
    });

    expect(result).toEqual({
      version: JOURNEY_BACK_NAVIGATION_LOOPS_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      findings: [],
      diagnostics: [],
    });
  });

  it('isolates repeated state IDs across different flows', () => {
    const base = {
      flows: [
        flow('flow_a', ['start', 'step'], [other('start', 'step'), back('step', 'start')]),
        flow('flow_b', ['start', 'step'], [other('start', 'step'), back('step', 'start')]),
      ],
    };
    const head = {
      flows: [
        flow('flow_a', ['start', 'step'], [other('start', 'step'), back('step', 'start')]),
        flow('flow_b', ['start', 'step'], [other('start', 'step'), back('step', 'step')]),
      ],
    };

    const result = compareJourneyBackNavigationLoops({ base, head });

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([
      {
        flowId: 'flow_b',
        startStateId: 'step',
        cycleStateIds: ['step'],
        cycleWitness: ['step', 'step'],
        pathToCycle: ['step'],
        baseTerminalStateId: 'start',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports no finding when a previously cyclic Back chain is repaired', () => {
    const base = flow(
      'checkout',
      ['entry', 'step_a', 'step_b'],
      [
        other('entry', 'step_a'),
        other('step_a', 'step_b'),
        back('step_b', 'step_a'),
        back('step_a', 'step_b'),
      ],
    );
    const head = flow(
      'checkout',
      ['entry', 'step_a', 'step_b'],
      [
        other('entry', 'step_a'),
        other('step_a', 'step_b'),
        back('step_b', 'step_a'),
        back('step_a', 'entry'),
      ],
    );

    const result = compareJourneyBackNavigationLoops({
      base: { flows: [base] },
      head: { flows: [head] },
    });

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('suppresses pre-existing Back cycles that already looped in base', () => {
    const cyclic = flow(
      'checkout',
      ['entry', 'step_a', 'step_b'],
      [
        other('entry', 'step_a'),
        other('step_a', 'step_b'),
        back('step_b', 'step_a'),
        back('step_a', 'step_b'),
      ],
    );

    const result = compareJourneyBackNavigationLoops({
      base: { flows: [cyclic] },
      head: { flows: [cyclic] },
    });

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([]);
  });

  it('keeps unresolved conditional and history-dependent Back destinations inconclusive', () => {
    const base = flow(
      'checkout',
      ['entry', 'step'],
      [other('entry', 'step'), back('step', 'entry')],
    );
    const conditionalHead = flow(
      'checkout',
      ['entry', 'step'],
      [other('entry', 'step'), back('step', 'step', { resolution: 'conditional' })],
    );
    const historyHead = flow(
      'checkout',
      ['entry', 'step'],
      [other('entry', 'step'), back('step', undefined, { resolution: 'history_dependent' })],
    );

    for (const head of [conditionalHead, historyHead]) {
      const result = compareJourneyBackNavigationLoops({
        base: { flows: [base] },
        head: { flows: [head] },
      });
      expect(result.status).toBe('inconclusive');
      expect(result.findings).toEqual([]);
      expect(result.diagnostics).toEqual([
        {
          flowId: 'checkout',
          code: 'unresolved_back_destination',
          stateId: 'step',
          evidenceLevel: 'model_inferred',
        },
      ]);
    }
  });

  it('traces conditional and history-dependent Back destinations when resolved by inventory', () => {
    const base = flow(
      'checkout',
      ['entry', 'step'],
      [other('entry', 'step'), back('step', 'entry')],
    );
    const head = flow(
      'checkout',
      ['entry', 'step'],
      [other('entry', 'step'), back('step', 'step', { resolution: 'conditional', resolved: true })],
    );

    const result = compareJourneyBackNavigationLoops({
      base: { flows: [base] },
      head: { flows: [head] },
    });

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([
      {
        flowId: 'checkout',
        startStateId: 'step',
        cycleStateIds: ['step'],
        cycleWitness: ['step', 'step'],
        pathToCycle: ['step'],
        baseTerminalStateId: 'entry',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports incomplete, unmatched, missing-entry, and ambiguous Back graphs as inconclusive', () => {
    const complete = flow(
      'checkout',
      ['entry', 'step'],
      [other('entry', 'step'), back('step', 'entry')],
    );
    expect(
      compareJourneyBackNavigationLoops({
        base: { flows: [complete] },
        head: { flows: [{ ...complete, status: 'incomplete' }] },
      }),
    ).toMatchObject({
      status: 'inconclusive',
      findings: [],
      diagnostics: [{ flowId: 'checkout', code: 'incomplete_flow' }],
    });

    expect(
      compareJourneyBackNavigationLoops({
        base: { flows: [] },
        head: { flows: [complete] },
      }),
    ).toMatchObject({
      status: 'inconclusive',
      findings: [],
      diagnostics: [{ flowId: 'checkout', code: 'unmatched_flow' }],
    });

    const withoutEntry: JourneyBackNavigationFlow = {
      id: complete.id,
      status: complete.status,
      states: complete.states,
      transitions: complete.transitions,
    };
    expect(
      compareJourneyBackNavigationLoops({
        base: { flows: [withoutEntry] },
        head: { flows: [complete] },
      }),
    ).toMatchObject({
      status: 'inconclusive',
      findings: [],
      diagnostics: [{ flowId: 'checkout', code: 'missing_entry_state' }],
    });

    const ambiguous = flow(
      'checkout',
      ['entry', 'a', 'b'],
      [other('entry', 'a'), other('a', 'b'), back('b', 'a'), back('b', 'entry')],
    );
    expect(
      compareJourneyBackNavigationLoops({
        base: { flows: [ambiguous] },
        head: { flows: [ambiguous] },
      }),
    ).toMatchObject({
      status: 'inconclusive',
      findings: [],
      diagnostics: [{ flowId: 'checkout', code: 'ambiguous_back_destination', stateId: 'b' }],
    });
  });

  it('rejects malformed inputs and duplicate identifiers', () => {
    const valid = flow('checkout', ['entry', 'step'], [other('entry', 'step')]);
    const duplicateStates = flow('checkout', ['entry', 'entry'], []);
    expect(() =>
      compareJourneyBackNavigationLoops({
        base: { flows: [duplicateStates] },
        head: { flows: [valid] },
      }),
    ).toThrow('invalid normalized input');

    const missingDeterministicTarget = flow('checkout', ['entry'], [back('entry')]);
    expect(() =>
      compareJourneyBackNavigationLoops({
        base: { flows: [valid] },
        head: { flows: [missingDeterministicTarget] },
      }),
    ).toThrow('invalid normalized input');

    const duplicateFlows = { flows: [valid, valid] };
    expect(() =>
      compareJourneyBackNavigationLoops({
        base: duplicateFlows,
        head: { flows: [valid] },
      }),
    ).toThrow('invalid normalized input');
  });
});
