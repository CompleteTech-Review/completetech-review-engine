import { describe, expect, it } from 'vitest';
import {
  JOURNEY_RECOVERY_DESTINATION_VERSION,
  compareJourneyRecoveryDestinations,
  type JourneyRecoveryDestinationFlow,
  type JourneyRecoveryDestinationRevision,
} from '../src/journey-recovery-destination.js';

const state = (
  id: string,
  extra: Partial<JourneyRecoveryDestinationFlow['states'][number]> = {},
) => ({
  id,
  source: { path: `journeys/${id}.tsx`, line: 12 },
  ...extra,
});

const errorState = (id: string, allowedDestinations: readonly string[], label?: string) =>
  state(id, {
    ...(label !== undefined ? { label } : {}),
    error: { allowedDestinations },
  });

const flow = (
  id: string,
  states: JourneyRecoveryDestinationFlow['states'],
  edges: JourneyRecoveryDestinationFlow['edges'],
  status: JourneyRecoveryDestinationFlow['status'] = 'complete',
  startStateId: string | undefined = 'start',
): JourneyRecoveryDestinationFlow => ({
  id,
  status,
  ...(startStateId !== undefined ? { startStateId } : {}),
  states,
  edges,
});

const compare = (previous: JourneyRecoveryDestinationFlow, head: JourneyRecoveryDestinationFlow) =>
  compareJourneyRecoveryDestinations({
    previous: { flows: [previous] },
    head: { flows: [head] },
  });

describe('journey recovery destinations', () => {
  it('distinguishes a surviving retry path to another form from loss of all recovery actions', () => {
    const states = [
      state('start'),
      errorState('error', ['billing_form']),
      state('billing_form', { destination: true }),
      state('shipping_form', { destination: true }),
    ];
    const previous = flow('checkout', states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'billing_form', recovery: true },
    ]);
    const wrongFormHead = flow('checkout', states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'shipping_form', recovery: true },
    ]);
    const lostAllHead = flow('checkout', states, [{ from: 'start', to: 'error' }]);

    const wrongResult = compare(previous, wrongFormHead);
    expect(wrongResult.version).toBe(JOURNEY_RECOVERY_DESTINATION_VERSION);
    expect(wrongResult.evidenceLevel).toBe('model_inferred');
    expect(wrongResult.findings).toEqual([
      {
        flowId: 'checkout',
        errorStateId: 'error',
        violation: 'wrong-destination',
        destinationStateId: 'shipping_form',
        reachability: 'definite',
        source: { path: 'journeys/error.tsx', line: 12 },
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(wrongResult.inconclusive).toEqual([]);

    const lostResult = compare(previous, lostAllHead);
    expect(lostResult.findings).toEqual([
      {
        flowId: 'checkout',
        errorStateId: 'error',
        violation: 'lost-recovery',
        reachability: 'definite',
        source: { path: 'journeys/error.tsx', line: 12 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('scopes traversal strictly to declared recovery edges', () => {
    const states = [
      state('start'),
      errorState('error', ['allowed_form']),
      state('allowed_form', { destination: true }),
      state('wrong_form', { destination: true }),
    ];
    const previous = flow('checkout', states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'allowed_form', recovery: true },
    ]);
    const head = flow('checkout', states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'allowed_form', recovery: true },
      // Non-recovery edges must not trigger a wrong-destination finding.
      { from: 'error', to: 'wrong_form' },
      { from: 'error', to: 'wrong_form', recovery: false },
    ]);

    expect(compare(previous, head).findings).toEqual([]);

    const droppedRecoveryFlag = flow('checkout', states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'allowed_form', recovery: false },
    ]);
    expect(compare(previous, droppedRecoveryFlag).findings).toEqual([
      expect.objectContaining({
        violation: 'lost-recovery',
        reachability: 'definite',
      }),
    ]);
  });

  it('stops traversal at the first destination reached on each path', () => {
    const states = [
      state('start'),
      errorState('error', ['allowed_form']),
      state('allowed_form', { destination: true }),
      state('later_wrong_form', { destination: true }),
      state('early_wrong_form', { destination: true }),
    ];
    const previous = flow('checkout', states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'allowed_form', recovery: true },
      { from: 'allowed_form', to: 'later_wrong_form', recovery: true },
    ]);
    const stillStopsAtAllowed = flow('checkout', states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'allowed_form', recovery: true },
      { from: 'allowed_form', to: 'later_wrong_form', recovery: true },
    ]);
    expect(compare(previous, stillStopsAtAllowed).findings).toEqual([]);

    const blockedByWrongFirst = flow('checkout', states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'early_wrong_form', recovery: true },
      { from: 'early_wrong_form', to: 'allowed_form', recovery: true },
    ]);
    expect(compare(previous, blockedByWrongFirst).findings).toEqual([
      expect.objectContaining({
        violation: 'wrong-destination',
        destinationStateId: 'early_wrong_form',
      }),
    ]);
  });

  it('handles self-loops and multi-node cycles without looping forever', () => {
    const states = [
      state('start'),
      errorState('error', ['allowed_form']),
      state('router'),
      state('bridge'),
      state('allowed_form', { destination: true }),
    ];
    const previous = flow('checkout', states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'error', recovery: true },
      { from: 'error', to: 'router', recovery: true },
      { from: 'router', to: 'bridge', recovery: true },
      { from: 'bridge', to: 'router', recovery: true },
      { from: 'bridge', to: 'allowed_form', recovery: true },
    ]);
    expect(compare(previous, previous).findings).toEqual([]);

    const trappedCycle = flow('checkout', states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'router', recovery: true },
      { from: 'router', to: 'bridge', recovery: true },
      { from: 'bridge', to: 'error', recovery: true },
    ]);
    expect(compare(previous, trappedCycle).findings).toEqual([
      expect.objectContaining({
        violation: 'lost-recovery',
        reachability: 'definite',
      }),
    ]);
  });

  it('does not infer intent from state labels or identifiers', () => {
    const states = [
      state('start', { label: 'Entry' }),
      errorState('step_x', ['step_b'], 'Fatal error - never retry'),
      state('step_a', { destination: true, label: 'Retry billing safely' }),
      state('step_b', { destination: true, label: 'Abandon checkout' }),
    ];
    const previous = flow('flow_1', states, [
      { from: 'start', to: 'step_x' },
      { from: 'step_x', to: 'step_b', recovery: true },
    ]);
    const head = flow('flow_1', states, [
      { from: 'start', to: 'step_x' },
      { from: 'step_x', to: 'step_a', recovery: true },
    ]);

    expect(compare(previous, head).findings).toEqual([
      expect.objectContaining({
        flowId: 'flow_1',
        errorStateId: 'step_x',
        violation: 'wrong-destination',
        destinationStateId: 'step_a',
      }),
    ]);
  });

  it('reports only new violations under comparable policies and marks conditional reachability', () => {
    const states = [
      state('start'),
      errorState('error', ['allowed']),
      state('allowed', { destination: true }),
      state('existing_wrong', { destination: true }),
      state('new_wrong', { destination: true }),
    ];
    const previous = flow('checkout', states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'allowed', recovery: true },
      { from: 'error', to: 'existing_wrong', recovery: true },
    ]);
    const head = flow('checkout', states, [
      { from: 'start', to: 'error' },
      { from: 'error', to: 'allowed', recovery: true },
      { from: 'error', to: 'existing_wrong', recovery: true },
      { from: 'error', to: 'new_wrong', recovery: true, conditional: true },
    ]);
    expect(compare(previous, head).findings).toEqual([
      {
        flowId: 'checkout',
        errorStateId: 'error',
        violation: 'wrong-destination',
        destinationStateId: 'new_wrong',
        reachability: 'possible',
        source: { path: 'journeys/error.tsx', line: 12 },
        evidenceLevel: 'model_inferred',
      },
    ]);

    const changedPolicyHead = flow(
      'checkout',
      [
        state('start'),
        errorState('error', ['new_wrong']),
        state('allowed', { destination: true }),
        state('existing_wrong', { destination: true }),
        state('new_wrong', { destination: true }),
      ],
      head.edges,
    );
    const policyResult = compare(previous, changedPolicyHead);
    expect(policyResult.findings).toEqual([]);
    expect(policyResult.inconclusive).toEqual([
      {
        flowId: 'checkout',
        errorStateId: 'error',
        reason: 'incomparable-policy',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('handles mixed valid and incomplete evidence independently across flows', () => {
    const validStates = [
      state('start'),
      errorState('err', ['ok_form']),
      state('ok_form', { destination: true }),
      state('other_form', { destination: true }),
    ];
    const previous: JourneyRecoveryDestinationRevision = {
      flows: [
        flow(
          'incomplete_flow',
          validStates,
          [
            { from: 'start', to: 'err' },
            { from: 'err', to: 'ok_form', recovery: true },
          ],
          'incomplete',
        ),
        flow(
          'ambiguous_flow',
          validStates,
          [
            { from: 'start', to: 'err' },
            { from: 'err', to: 'ok_form', recovery: true },
          ],
          'ambiguous',
        ),
        flow('missing_in_head', validStates, []),
        flow(
          'unreachable_flow',
          [
            state('start'),
            errorState('orphan_err', ['ok_form']),
            state('ok_form', { destination: true }),
          ],
          [],
        ),
        flow(
          'empty_policy_flow',
          [state('start'), errorState('err', [])],
          [{ from: 'start', to: 'err' }],
        ),
        flow('valid_flow', validStates, [
          { from: 'start', to: 'err' },
          { from: 'err', to: 'ok_form', recovery: true },
        ]),
      ],
    };
    const head: JourneyRecoveryDestinationRevision = {
      flows: [
        flow('incomplete_flow', validStates, [{ from: 'start', to: 'err' }], 'complete'),
        flow('ambiguous_flow', validStates, [{ from: 'start', to: 'err' }], 'complete'),
        flow(
          'unreachable_flow',
          [
            state('start'),
            errorState('orphan_err', ['ok_form']),
            state('ok_form', { destination: true }),
          ],
          [],
        ),
        flow(
          'empty_policy_flow',
          [state('start'), errorState('err', [])],
          [{ from: 'start', to: 'err' }],
        ),
        flow('valid_flow', validStates, [
          { from: 'start', to: 'err' },
          { from: 'err', to: 'other_form', recovery: true },
        ]),
      ],
    };

    const result = compareJourneyRecoveryDestinations({ previous, head });
    expect(result.findings).toEqual([
      {
        flowId: 'valid_flow',
        errorStateId: 'err',
        violation: 'wrong-destination',
        destinationStateId: 'other_form',
        reachability: 'definite',
        source: { path: 'journeys/err.tsx', line: 12 },
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.inconclusive).toEqual([
      { flowId: 'ambiguous_flow', reason: 'incomplete-flow', evidenceLevel: 'model_inferred' },
      {
        flowId: 'empty_policy_flow',
        errorStateId: 'err',
        reason: 'no-allowed-destinations',
        evidenceLevel: 'model_inferred',
      },
      { flowId: 'incomplete_flow', reason: 'incomplete-flow', evidenceLevel: 'model_inferred' },
      { flowId: 'missing_in_head', reason: 'missing-flow', evidenceLevel: 'model_inferred' },
      {
        flowId: 'unreachable_flow',
        errorStateId: 'orphan_err',
        reason: 'unreachable-error-state',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('produces deterministic ordering regardless of input order', () => {
    const statesA = [
      state('start'),
      errorState('err_b', ['ok']),
      errorState('err_a', ['ok']),
      state('ok', { destination: true }),
      state('wrong_2', { destination: true }),
      state('wrong_1', { destination: true }),
    ];
    const prevBase = flow('z_flow', statesA, [
      { from: 'start', to: 'err_a' },
      { from: 'start', to: 'err_b' },
      { from: 'err_a', to: 'ok', recovery: true },
      { from: 'err_b', to: 'ok', recovery: true },
    ]);
    const headBase = flow('z_flow', statesA, [
      { from: 'start', to: 'err_a' },
      { from: 'start', to: 'err_b' },
      { from: 'err_a', to: 'wrong_2', recovery: true },
      { from: 'err_a', to: 'wrong_1', recovery: true },
      { from: 'err_b', to: 'wrong_1', recovery: true },
    ]);

    const first = compareJourneyRecoveryDestinations({
      previous: { flows: [prevBase, { ...prevBase, id: 'a_flow' }] },
      head: { flows: [headBase, { ...headBase, id: 'a_flow' }] },
    });
    const second = compareJourneyRecoveryDestinations({
      previous: {
        flows: [
          {
            ...prevBase,
            id: 'a_flow',
            states: [...statesA].reverse(),
            edges: [...prevBase.edges].reverse(),
          },
          { ...prevBase, states: [...statesA].reverse(), edges: [...prevBase.edges].reverse() },
        ],
      },
      head: {
        flows: [
          {
            ...headBase,
            id: 'a_flow',
            states: [...statesA].reverse(),
            edges: [...headBase.edges].reverse(),
          },
          { ...headBase, states: [...statesA].reverse(), edges: [...headBase.edges].reverse() },
        ],
      },
    });

    expect(first).toEqual(second);
    expect(
      first.findings.map((f) => `${f.flowId}:${f.errorStateId}:${f.destinationStateId}`),
    ).toEqual([
      'a_flow:err_a:wrong_1',
      'a_flow:err_a:wrong_2',
      'a_flow:err_b:wrong_1',
      'z_flow:err_a:wrong_1',
      'z_flow:err_a:wrong_2',
      'z_flow:err_b:wrong_1',
    ]);
  });

  it('rejects malformed identities, unsafe source paths, duplicates, and malformed inputs', () => {
    const valid = flow(
      'checkout',
      [state('start'), errorState('err', ['ok']), state('ok', { destination: true })],
      [{ from: 'start', to: 'err' }],
    );

    // Invalid flow ID
    expect(() => compare({ ...valid, id: 'bad id' }, valid)).toThrow('invalid normalized input');
    expect(() => compare({ ...valid, id: '' }, valid)).toThrow('invalid normalized input');
    expect(() => compare({ ...valid, id: '../escape' }, valid)).toThrow('invalid normalized input');

    // Invalid state ID and control characters
    expect(() =>
      compare(flow('checkout', [state('start'), errorState('err\n1', ['ok'])], []), valid),
    ).toThrow('invalid normalized input');

    // Invalid allowed destination ID
    expect(() =>
      compare(flow('checkout', [state('start'), errorState('err', ['bad/dest'])], []), valid),
    ).toThrow('invalid normalized input');

    // Duplicate allowed destination
    expect(() =>
      compare(flow('checkout', [state('start'), errorState('err', ['ok', 'ok'])], []), valid),
    ).toThrow('invalid normalized input');

    // Duplicate state ID
    expect(() => compare(flow('checkout', [state('start'), state('start')], []), valid)).toThrow(
      'invalid normalized input',
    );

    // Duplicate flow ID
    expect(() =>
      compareJourneyRecoveryDestinations({
        previous: { flows: [valid, valid] },
        head: { flows: [valid] },
      }),
    ).toThrow('invalid normalized input');

    // Unsafe source path
    expect(() =>
      compare(
        flow('checkout', [{ id: 'start', source: { path: '../secret.ts', line: 1 } }], []),
        valid,
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare(
        flow('checkout', [{ id: 'start', source: { path: '/abs/path.ts', line: 1 } }], []),
        valid,
      ),
    ).toThrow('invalid normalized input');

    // Invalid edge flags
    expect(() =>
      compare(
        flow('checkout', valid.states, [
          { from: 'start', to: 'err', recovery: 'yes' as unknown as boolean },
        ]),
        valid,
      ),
    ).toThrow('invalid normalized input');
  });
});
