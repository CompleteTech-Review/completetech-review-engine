import { describe, expect, it } from 'vitest';
import {
  JOURNEY_PENDING_EXIT_COVERAGE_VERSION,
  compareJourneyPendingExitCoverage,
  type JourneyPendingState,
  type JourneyPendingStateGraph,
  type JourneyPendingStateKind,
  type JourneyPendingTransition,
  type JourneyPendingTransitionKind,
  type JourneyStateReference,
} from '../src/journey-pending-exit-coverage.js';

const location = (path: string, line: number, column = 1) => ({ path, line, column });

const state = (
  flowId: string,
  id: string,
  kind: JourneyPendingStateKind,
  line: number,
): JourneyPendingState => ({
  flowId,
  id,
  kind,
  source: location(`${flowId}.tsx`, line),
});

const transition = (
  flowId: string,
  from: string,
  to: string,
  action: string,
  kind: JourneyPendingTransitionKind = 'transition',
  line?: number,
): JourneyPendingTransition => ({
  flowId,
  from,
  to,
  action,
  kind,
  ...(line !== undefined ? { source: location(`${flowId}.tsx`, line, 3) } : {}),
});

const graph = (
  states: readonly JourneyPendingState[],
  transitions: readonly JourneyPendingTransition[],
  complete = true,
): JourneyPendingStateGraph => ({
  complete,
  states,
  transitions,
});

const compare = (
  before: JourneyPendingStateGraph,
  after: JourneyPendingStateGraph,
  entries: readonly JourneyStateReference[],
  maxTraversalSteps?: number,
) =>
  compareJourneyPendingExitCoverage({
    before,
    after,
    entries,
    ...(maxTraversalSteps !== undefined ? { maxTraversalSteps } : {}),
  });

describe('journey pending exit coverage', () => {
  it('detects a reachable pending state that loses its completion exit while retaining a cancel action', () => {
    const before = graph(
      [
        state('checkout', 'start', 'other', 1),
        state('checkout', 'submitting', 'pending', 10),
        state('checkout', 'completed', 'completion', 20),
        state('checkout', 'cancelled', 'cancelled', 30),
      ],
      [
        transition('checkout', 'start', 'submitting', 'submit', 'transition', 11),
        transition('checkout', 'submitting', 'completed', 'resolve', 'transition', 14),
        transition('checkout', 'submitting', 'cancelled', 'cancel_order', 'cancel', 16),
      ],
    );
    const after = graph(
      [
        state('checkout', 'start', 'other', 1),
        state('checkout', 'submitting', 'pending', 12),
        state('checkout', 'completed', 'completion', 22),
        state('checkout', 'cancelled', 'cancelled', 32),
      ],
      [
        transition('checkout', 'start', 'submitting', 'submit', 'transition', 13),
        transition('checkout', 'submitting', 'cancelled', 'cancel_order', 'cancel', 18),
      ],
    );

    const result = compare(before, after, [{ flowId: 'checkout', stateId: 'start' }]);

    expect(result).toEqual({
      validatorVersion: JOURNEY_PENDING_EXIT_COVERAGE_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'pending-exit-lost-cancel-only',
          flowId: 'checkout',
          pendingStateId: 'submitting',
          beforeStateSource: location('checkout.tsx', 10),
          afterStateSource: location('checkout.tsx', 12),
          formerExitPath: {
            exitStateId: 'completed',
            exitKind: 'completion',
            exitSource: location('checkout.tsx', 20),
            stateIds: ['submitting', 'completed'],
            transitions: [
              {
                from: 'submitting',
                to: 'completed',
                action: 'resolve',
                source: location('checkout.tsx', 14, 3),
              },
            ],
          },
          remainingCancelOption: {
            from: 'submitting',
            to: 'cancelled',
            action: 'cancel_order',
            destinationKind: 'cancelled',
            destinationSource: location('checkout.tsx', 32),
            source: location('checkout.tsx', 18, 3),
          },
          runtimeBehaviorObserved: false,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('handles self-loops with a remaining completion route and flags them when the completion exit is lost', () => {
    const states = [
      state('upload', 'start', 'other', 1),
      state('upload', 'polling', 'pending', 5),
      state('upload', 'done', 'completion', 15),
      state('upload', 'cancelled', 'cancelled', 20),
    ];
    const before = graph(states, [
      transition('upload', 'start', 'polling', 'begin'),
      transition('upload', 'polling', 'polling', 'poll_again'),
      transition('upload', 'polling', 'done', 'finish'),
      transition('upload', 'polling', 'cancelled', 'abort', 'cancel'),
    ]);
    const stillValidAfter = graph(states, [
      transition('upload', 'start', 'polling', 'begin'),
      transition('upload', 'polling', 'polling', 'poll_again'),
      transition('upload', 'polling', 'done', 'finish'),
      transition('upload', 'polling', 'cancelled', 'abort', 'cancel'),
    ]);
    const trappedAfter = graph(states, [
      transition('upload', 'start', 'polling', 'begin'),
      transition('upload', 'polling', 'polling', 'poll_again'),
      transition('upload', 'polling', 'cancelled', 'abort', 'cancel'),
    ]);

    expect(compare(before, stillValidAfter, [{ flowId: 'upload', stateId: 'start' }])).toEqual({
      validatorVersion: JOURNEY_PENDING_EXIT_COVERAGE_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });

    expect(compare(before, trappedAfter, [{ flowId: 'upload', stateId: 'start' }])).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'pending-exit-lost-cancel-only',
          flowId: 'upload',
          pendingStateId: 'polling',
          formerExitPath: {
            exitStateId: 'done',
            exitKind: 'completion',
            stateIds: ['polling', 'done'],
            transitions: [{ from: 'polling', to: 'done', action: 'finish' }],
          },
          remainingCancelOption: {
            from: 'polling',
            to: 'cancelled',
            action: 'abort',
            destinationKind: 'cancelled',
          },
          runtimeBehaviorObserved: false,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('searches through pending intermediates and allows pending cycles with a valid completion route', () => {
    const states = [
      state('sync', 'start', 'other', 1),
      state('sync', 'queued', 'pending', 5),
      state('sync', 'verifying', 'pending', 10),
      state('sync', 'synced', 'completion', 20),
      state('sync', 'cancelled', 'cancelled', 25),
    ];
    const before = graph(states, [
      transition('sync', 'start', 'queued', 'start_sync'),
      transition('sync', 'queued', 'verifying', 'check'),
      transition('sync', 'verifying', 'queued', 'requeue'),
      transition('sync', 'verifying', 'synced', 'confirm'),
      transition('sync', 'queued', 'cancelled', 'cancel_sync', 'cancel'),
    ]);
    const stillValidAfter = graph(states, [...before.transitions]);
    const directExitRemovedButCycleRouteRemainsBefore = graph(states, [
      ...before.transitions,
      transition('sync', 'queued', 'synced', 'fast_confirm'),
    ]);
    const brokenCycleAfter = graph(
      states,
      before.transitions.filter((item) => item.action !== 'confirm'),
    );

    expect(
      compare(before, stillValidAfter, [{ flowId: 'sync', stateId: 'start' }]).diagnostics,
    ).toEqual([]);
    expect(
      compare(directExitRemovedButCycleRouteRemainsBefore, stillValidAfter, [
        { flowId: 'sync', stateId: 'start' },
      ]).diagnostics,
    ).toEqual([]);

    expect(
      compare(before, brokenCycleAfter, [{ flowId: 'sync', stateId: 'start' }]).diagnostics,
    ).toMatchObject([
      {
        code: 'pending-exit-lost-cancel-only',
        flowId: 'sync',
        pendingStateId: 'queued',
        formerExitPath: {
          exitStateId: 'synced',
          exitKind: 'completion',
          stateIds: ['queued', 'verifying', 'synced'],
          transitions: [
            { from: 'queued', to: 'verifying', action: 'check' },
            { from: 'verifying', to: 'synced', action: 'confirm' },
          ],
        },
        remainingCancelOption: {
          from: 'queued',
          to: 'cancelled',
          action: 'cancel_sync',
        },
        runtimeBehaviorObserved: false,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('recognizes an indirect failure exit through pending intermediates and flags when it is lost', () => {
    const states = [
      state('payment', 'start', 'other', 1),
      state('payment', 'submitting', 'pending', 5),
      state('payment', 'retrying', 'pending', 10),
      state('payment', 'paid', 'completion', 15),
      state('payment', 'failed', 'failure', 20),
      state('payment', 'cancelled', 'cancelled', 25),
    ];
    const beforeWithBoth = graph(states, [
      transition('payment', 'start', 'submitting', 'pay'),
      transition('payment', 'submitting', 'paid', 'succeed'),
      transition('payment', 'submitting', 'retrying', 'retry_later'),
      transition('payment', 'retrying', 'failed', 'exhaust_retries'),
      transition('payment', 'submitting', 'cancelled', 'cancel_payment', 'cancel'),
    ]);
    // Direct completion exit is removed, but indirect failure exit through retrying remains.
    const afterRetainsIndirectFailure = graph(
      states,
      beforeWithBoth.transitions.filter((item) => item.action !== 'succeed'),
    );

    expect(
      compare(beforeWithBoth, afterRetainsIndirectFailure, [
        { flowId: 'payment', stateId: 'start' },
      ]).diagnostics,
    ).toEqual([]);

    // Now start from a graph that only has the indirect failure exit, and remove it.
    const afterLosesIndirectFailure = graph(
      states,
      afterRetainsIndirectFailure.transitions.filter((item) => item.action !== 'exhaust_retries'),
    );

    expect(
      compare(afterRetainsIndirectFailure, afterLosesIndirectFailure, [
        { flowId: 'payment', stateId: 'start' },
      ]).diagnostics,
    ).toMatchObject([
      {
        code: 'pending-exit-lost-cancel-only',
        flowId: 'payment',
        pendingStateId: 'submitting',
        formerExitPath: {
          exitStateId: 'failed',
          exitKind: 'failure',
          exitSource: location('payment.tsx', 20),
          stateIds: ['submitting', 'retrying', 'failed'],
          transitions: [
            { from: 'submitting', to: 'retrying', action: 'retry_later' },
            { from: 'retrying', to: 'failed', action: 'exhaust_retries' },
          ],
        },
        remainingCancelOption: {
          from: 'submitting',
          to: 'cancelled',
          action: 'cancel_payment',
        },
        runtimeBehaviorObserved: false,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not treat a route only through cancellation and restart as a valid pending exit', () => {
    const states = [
      state('import', 'start', 'other', 1),
      state('import', 'processing', 'pending', 8),
      state('import', 'alt_processing', 'pending', 12),
      state('import', 'done', 'completion', 20),
      state('import', 'cancelled', 'cancelled', 25),
    ];
    const before = graph(states, [
      transition('import', 'start', 'processing', 'run_primary'),
      transition('import', 'start', 'alt_processing', 'run_fallback'),
      transition('import', 'processing', 'done', 'finish_primary'),
      transition('import', 'alt_processing', 'done', 'finish_fallback'),
      transition('import', 'processing', 'cancelled', 'cancel_import', 'cancel'),
      transition('import', 'cancelled', 'start', 'restart_flow'),
    ]);
    // Primary completion is removed; the only graph path from processing to done
    // goes processing --(cancel)--> cancelled --(restart)--> start --> alt_processing --> done,
    // plus a non-cancel return to non-pending start must not count as a pending exit.
    const after = graph(states, [
      ...before.transitions.filter((item) => item.action !== 'finish_primary'),
      transition('import', 'processing', 'start', 'return_home', 'transition'),
    ]);

    expect(compare(before, after, [{ flowId: 'import', stateId: 'start' }]).diagnostics).toEqual([
      {
        code: 'pending-exit-lost-cancel-only',
        flowId: 'import',
        pendingStateId: 'processing',
        beforeStateSource: location('import.tsx', 8),
        afterStateSource: location('import.tsx', 8),
        formerExitPath: {
          exitStateId: 'done',
          exitKind: 'completion',
          exitSource: location('import.tsx', 20),
          stateIds: ['processing', 'done'],
          transitions: [{ from: 'processing', to: 'done', action: 'finish_primary' }],
        },
        remainingCancelOption: {
          from: 'processing',
          to: 'cancelled',
          action: 'cancel_import',
          destinationKind: 'cancelled',
          destinationSource: location('import.tsx', 25),
        },
        runtimeBehaviorObserved: false,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('tracks reachability across multiple initial branches', () => {
    const states = [
      state('checkout', 'card_entry', 'other', 1),
      state('checkout', 'wallet_entry', 'other', 2),
      state('checkout', 'authorizing', 'pending', 10),
      state('checkout', 'wallet_confirm', 'pending', 15),
      state('checkout', 'confirmed', 'completion', 25),
      state('checkout', 'cancelled', 'cancelled', 30),
    ];
    const before = graph(states, [
      transition('checkout', 'card_entry', 'authorizing', 'submit_card'),
      transition('checkout', 'wallet_entry', 'authorizing', 'submit_wallet_shared'),
      transition('checkout', 'wallet_entry', 'wallet_confirm', 'submit_wallet_direct'),
      transition('checkout', 'authorizing', 'confirmed', 'authorize_ok'),
      transition('checkout', 'authorizing', 'cancelled', 'cancel_auth', 'cancel'),
      transition('checkout', 'wallet_confirm', 'confirmed', 'wallet_ok'),
      transition('checkout', 'wallet_confirm', 'cancelled', 'cancel_wallet', 'cancel'),
    ]);
    // Card branch to authorizing is removed, but wallet_entry still reaches authorizing.
    // Authorizing loses its completion exit; wallet_confirm retains its completion exit.
    const after = graph(
      states,
      before.transitions.filter(
        (item) => item.action !== 'submit_card' && item.action !== 'authorize_ok',
      ),
    );

    const result = compare(before, after, [
      { flowId: 'checkout', stateId: 'card_entry' },
      { flowId: 'checkout', stateId: 'wallet_entry' },
    ]);

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toMatchObject([
      {
        code: 'pending-exit-lost-cancel-only',
        flowId: 'checkout',
        pendingStateId: 'authorizing',
        formerExitPath: {
          exitStateId: 'confirmed',
          exitKind: 'completion',
          stateIds: ['authorizing', 'confirmed'],
        },
        remainingCancelOption: {
          from: 'authorizing',
          to: 'cancelled',
          action: 'cancel_auth',
        },
      },
    ]);
  });

  it('ignores unreachable pending states and states that become unreachable', () => {
    const states = [
      state('flow', 'start', 'other', 1),
      state('flow', 'active_pending', 'pending', 5),
      state('flow', 'orphan_pending', 'pending', 10),
      state('flow', 'dropped_pending', 'pending', 15),
      state('flow', 'done', 'completion', 20),
      state('flow', 'cancelled', 'cancelled', 25),
    ];
    const before = graph(states, [
      transition('flow', 'start', 'active_pending', 'go_active'),
      transition('flow', 'start', 'dropped_pending', 'go_dropped'),
      transition('flow', 'active_pending', 'done', 'finish_active'),
      transition('flow', 'active_pending', 'cancelled', 'cancel_active', 'cancel'),
      transition('flow', 'orphan_pending', 'done', 'finish_orphan'),
      transition('flow', 'orphan_pending', 'cancelled', 'cancel_orphan', 'cancel'),
      transition('flow', 'dropped_pending', 'done', 'finish_dropped'),
      transition('flow', 'dropped_pending', 'cancelled', 'cancel_dropped', 'cancel'),
    ]);
    // orphan_pending was never reachable; dropped_pending loses entry edge and exit;
    // active_pending keeps its completion exit.
    const after = graph(states, [
      transition('flow', 'start', 'active_pending', 'go_active'),
      transition('flow', 'active_pending', 'done', 'finish_active'),
      transition('flow', 'active_pending', 'cancelled', 'cancel_active', 'cancel'),
      transition('flow', 'orphan_pending', 'cancelled', 'cancel_orphan', 'cancel'),
      transition('flow', 'dropped_pending', 'cancelled', 'cancel_dropped', 'cancel'),
    ]);

    expect(compare(before, after, [{ flowId: 'flow', stateId: 'start' }])).toEqual({
      validatorVersion: JOURNEY_PENDING_EXIT_COVERAGE_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('returns inconclusive when transition targets or sources are unresolved', () => {
    const base = graph(
      [
        state('flow', 'start', 'other', 1),
        state('flow', 'pending', 'pending', 5),
        state('flow', 'done', 'completion', 10),
        state('flow', 'cancelled', 'cancelled', 15),
      ],
      [
        transition('flow', 'start', 'pending', 'go'),
        transition('flow', 'pending', 'done', 'finish'),
        transition('flow', 'pending', 'cancelled', 'cancel', 'cancel'),
      ],
    );
    const unresolvedTargetAfter = graph(base.states, [
      transition('flow', 'start', 'pending', 'go'),
      transition('flow', 'pending', 'missing_target', 'finish'),
      transition('flow', 'pending', 'cancelled', 'cancel', 'cancel'),
    ]);
    const unresolvedSourceBefore = graph(base.states, [
      ...base.transitions,
      transition('flow', 'missing_source', 'done', 'mystery'),
    ]);

    expect(compare(base, unresolvedTargetAfter, [{ flowId: 'flow', stateId: 'start' }])).toEqual({
      validatorVersion: JOURNEY_PENDING_EXIT_COVERAGE_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'unresolved-transition',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
    expect(compare(unresolvedSourceBefore, base, [{ flowId: 'flow', stateId: 'start' }])).toEqual({
      validatorVersion: JOURNEY_PENDING_EXIT_COVERAGE_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'unresolved-transition',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('returns inconclusive for incomplete graphs, unknown entries, and exceeded traversal limits', () => {
    const valid = graph(
      [
        state('flow', 'start', 'other', 1),
        state('flow', 'p1', 'pending', 2),
        state('flow', 'p2', 'pending', 3),
        state('flow', 'done', 'completion', 4),
        state('flow', 'cancelled', 'cancelled', 5),
      ],
      [
        transition('flow', 'start', 'p1', 'go'),
        transition('flow', 'p1', 'p2', 'next'),
        transition('flow', 'p2', 'done', 'finish'),
        transition('flow', 'p1', 'cancelled', 'cancel', 'cancel'),
      ],
    );
    const partialAfter = graph(valid.states, valid.transitions, false);

    expect(compare(valid, partialAfter, [{ flowId: 'flow', stateId: 'start' }])).toEqual({
      validatorVersion: JOURNEY_PENDING_EXIT_COVERAGE_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'incomplete-graph',
          evidenceLevel: 'model_inferred',
        },
      ],
    });

    expect(compare(valid, valid, [{ flowId: 'flow', stateId: 'missing' }])).toEqual({
      validatorVersion: JOURNEY_PENDING_EXIT_COVERAGE_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'unknown-entry-state',
          evidenceLevel: 'model_inferred',
        },
      ],
    });

    // Hits traversal limit during reachability (2 steps) and during pending exit search (16 steps).
    expect(compare(valid, valid, [{ flowId: 'flow', stateId: 'start' }], 2)).toEqual({
      validatorVersion: JOURNEY_PENDING_EXIT_COVERAGE_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'traversal-limit-exceeded',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
    expect(compare(valid, valid, [{ flowId: 'flow', stateId: 'start' }], 16)).toEqual({
      validatorVersion: JOURNEY_PENDING_EXIT_COVERAGE_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'traversal-limit-exceeded',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('compares only retained states that formerly had an exit and still allow cancel, isolating flows', () => {
    const before = graph(
      [
        state('one', 'start', 'other', 1),
        state('one', 'already_stuck', 'pending', 2),
        state('one', 'no_cancel', 'pending', 3),
        state('one', 'done', 'completion', 4),
        state('one', 'cancelled', 'cancelled', 5),
        state('two', 'start', 'other', 6),
        state('two', 'done', 'completion', 7),
      ],
      [
        transition('one', 'start', 'already_stuck', 'go_stuck'),
        transition('one', 'already_stuck', 'cancelled', 'cancel_stuck', 'cancel'),
        transition('one', 'start', 'no_cancel', 'go_no_cancel'),
        transition('one', 'no_cancel', 'done', 'finish_no_cancel'),
        transition('two', 'start', 'done', 'finish_two'),
      ],
    );
    const after = graph(
      [...before.states, state('one', 'added_pending', 'pending', 8)],
      [
        transition('one', 'start', 'already_stuck', 'go_stuck'),
        transition('one', 'already_stuck', 'cancelled', 'cancel_stuck', 'cancel'),
        transition('one', 'start', 'no_cancel', 'go_no_cancel'),
        transition('one', 'start', 'added_pending', 'go_added'),
        transition('one', 'added_pending', 'cancelled', 'cancel_added', 'cancel'),
        transition('two', 'start', 'done', 'finish_two'),
      ],
    );

    expect(
      compare(before, after, [
        { flowId: 'one', stateId: 'start' },
        { flowId: 'two', stateId: 'start' },
      ]).diagnostics,
    ).toEqual([]);
  });

  it('produces deterministic former exit paths, cancel options, and ordering without mutating inputs', () => {
    const before = graph(
      [
        state('z_flow', 'start', 'other', 1),
        state('z_flow', 'wait', 'pending', 2),
        state('z_flow', 'z_done', 'completion', 3),
        state('z_flow', 'a_failed', 'failure', 4),
        state('z_flow', 'cancel_b', 'cancelled', 5),
        state('z_flow', 'cancel_a', 'cancelled', 6),
        state('a_flow', 'start', 'other', 7),
        state('a_flow', 'wait', 'pending', 8),
        state('a_flow', 'done', 'completion', 9),
        state('a_flow', 'cancelled', 'cancelled', 10),
      ],
      [
        transition('z_flow', 'start', 'wait', 'go'),
        transition('z_flow', 'wait', 'z_done', 'resolve_z'),
        transition('z_flow', 'wait', 'a_failed', 'fail_a'),
        transition('z_flow', 'wait', 'cancel_b', 'z_cancel', 'cancel'),
        transition('z_flow', 'wait', 'cancel_a', 'a_cancel', 'cancel'),
        transition('a_flow', 'start', 'wait', 'go'),
        transition('a_flow', 'wait', 'done', 'resolve'),
        transition('a_flow', 'wait', 'cancelled', 'cancel', 'cancel'),
      ],
    );
    const after = graph(
      before.states,
      before.transitions.filter(
        (item) => !['resolve_z', 'fail_a', 'resolve'].includes(item.action),
      ),
    );
    const entries: JourneyStateReference[] = [
      { flowId: 'z_flow', stateId: 'start' },
      { flowId: 'a_flow', stateId: 'start' },
    ];

    const snapshot = structuredClone({ before, after, entries });
    const first = compare(before, after, entries);
    const reversed = compare(
      graph(before.states.slice().reverse(), before.transitions.slice().reverse()),
      graph(after.states.slice().reverse(), after.transitions.slice().reverse()),
      entries.slice().reverse(),
    );

    expect(first).toEqual(reversed);
    expect({ before, after, entries }).toEqual(snapshot);
    expect(first.diagnostics).toMatchObject([
      {
        code: 'pending-exit-lost-cancel-only',
        flowId: 'a_flow',
        pendingStateId: 'wait',
        formerExitPath: { exitStateId: 'done', exitKind: 'completion' },
        remainingCancelOption: { action: 'cancel', to: 'cancelled' },
      },
      {
        code: 'pending-exit-lost-cancel-only',
        flowId: 'z_flow',
        pendingStateId: 'wait',
        formerExitPath: { exitStateId: 'a_failed', exitKind: 'failure' },
        remainingCancelOption: { action: 'a_cancel', to: 'cancel_a' },
      },
    ]);
  });

  it('rejects malformed, duplicate, path-traversal, and invalid-limit inputs', () => {
    const validState = state('flow', 'start', 'other', 1);
    const validGraph = graph([validState], []);

    expect(() =>
      compare(graph([validState, state('flow', 'start', 'other', 2)], []), validGraph, []),
    ).toThrow('duplicate journey pending state identity');

    expect(() =>
      compare(
        graph(
          [validState],
          [
            transition('flow', 'start', 'start', 'loop'),
            transition('flow', 'start', 'start', 'loop', 'cancel'),
          ],
        ),
        validGraph,
        [],
      ),
    ).toThrow('duplicate journey pending transition');

    expect(() =>
      compare(validGraph, validGraph, [
        { flowId: 'flow', stateId: 'start' },
        { flowId: 'flow', stateId: 'start' },
      ]),
    ).toThrow('duplicate journey state reference');

    expect(() =>
      compare(
        graph(
          [
            {
              flowId: 'flow',
              id: 'start',
              kind: 'invalid' as JourneyPendingStateKind,
              source: location('flow.tsx', 1),
            },
          ],
          [],
          false,
        ),
        validGraph,
        [],
      ),
    ).toThrow('invalid journey pending state');

    expect(() =>
      compare(
        graph(
          [
            {
              flowId: 'flow',
              id: 'start',
              kind: 'other',
              source: location('../escape.tsx', 1),
            },
          ],
          [],
        ),
        validGraph,
        [],
      ),
    ).toThrow('invalid journey pending state');

    expect(() =>
      compare(
        graph(
          [validState],
          [
            {
              flowId: 'flow',
              from: 'start',
              to: 'start',
              action: 'loop',
              kind: 'invalid' as JourneyPendingTransitionKind,
            },
          ],
        ),
        validGraph,
        [],
      ),
    ).toThrow('invalid journey pending transition');

    for (const badLimit of [0, -1, 1.5, Number.NaN, 100_001]) {
      expect(() => compare(validGraph, validGraph, [], badLimit)).toThrow(
        'invalid traversal limit',
      );
    }

    const oversizedStates = Array.from({ length: 5_001 }, (_, index) =>
      state('flow', `s_${index}`, 'other', index + 1),
    );
    expect(() => compare(graph(oversizedStates, []), validGraph, [])).toThrow(
      'invalid or oversized journey pending state graph',
    );

    const oversizedEntries = Array.from({ length: 5_001 }, (_, index) => ({
      flowId: 'flow',
      stateId: `s_${index}`,
    }));
    expect(() => compare(validGraph, validGraph, oversizedEntries)).toThrow(
      'invalid or oversized journey state references',
    );
  });
});
