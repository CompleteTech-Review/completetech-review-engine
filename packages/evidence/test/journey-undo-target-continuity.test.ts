import { describe, expect, it } from 'vitest';
import {
  JOURNEY_UNDO_TARGET_CONTINUITY_LIMITS,
  JOURNEY_UNDO_TARGET_CONTINUITY_VERSION,
  checkJourneyUndoTargetContinuity,
  type JourneyUndoActionPair,
  type JourneyUndoFlow,
  type JourneyUndoSnapshot,
  type JourneyUndoState,
  type JourneyUndoTransitionEdge,
} from '../src/journey-undo-target-continuity.js';

const state = (id: string, extra: Partial<JourneyUndoState> = {}): JourneyUndoState => ({
  id,
  source: { path: `journeys/${id}.tsx`, line: 10 },
  ...extra,
});

const edge = (
  from: string,
  to: string,
  actionId: string,
  role: JourneyUndoTransitionEdge['role'],
  extra: Partial<JourneyUndoTransitionEdge> = {},
): JourneyUndoTransitionEdge => ({
  from,
  to,
  actionId,
  role,
  outcome: 'definite',
  source: { path: `journeys/${from}-${actionId}.tsx`, line: 20 },
  ...extra,
});

const pair = (
  sourceStateId: string,
  actionId: string,
  undoActionId: string,
  extra: Partial<JourneyUndoActionPair> = {},
): JourneyUndoActionPair => ({
  sourceStateId,
  actionId,
  undoActionId,
  source: { path: `journeys/${sourceStateId}-pairs.ts`, line: 5 },
  ...extra,
});

const flow = (
  id: string,
  states: readonly JourneyUndoState[],
  edges: readonly JourneyUndoTransitionEdge[],
  undoPairs: readonly JourneyUndoActionPair[],
  status: JourneyUndoFlow['status'] = 'complete',
): JourneyUndoFlow => ({
  id,
  status,
  states,
  edges,
  undoPairs,
});

const snapshot = (flows: readonly JourneyUndoFlow[], complete = true): JourneyUndoSnapshot => ({
  complete,
  flows,
});

const check = (before: JourneyUndoFlow, after: JourneyUndoFlow) =>
  checkJourneyUndoTargetContinuity({
    before: snapshot([before]),
    after: snapshot([after]),
  });

describe('journey undo target continuity', () => {
  it('detects a redirect to a different valid originating state with short edge witnesses', () => {
    const states = [state('cart'), state('saved_items'), state('confirm_delete')];
    const pairs = [pair('cart', 'delete_item', 'undo_delete')];
    const before = flow(
      'checkout',
      states,
      [
        edge('cart', 'confirm_delete', 'delete_item', 'forward'),
        edge('confirm_delete', 'cart', 'undo_delete', 'undo'),
      ],
      pairs,
    );
    const after = flow(
      'checkout',
      states,
      [
        edge('cart', 'confirm_delete', 'delete_item', 'forward'),
        edge('confirm_delete', 'saved_items', 'undo_delete', 'undo'),
      ],
      pairs,
    );

    const result = check(before, after);
    expect(result.version).toBe(JOURNEY_UNDO_TARGET_CONTINUITY_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.findingsTruncated).toBe(false);
    expect(result.inconclusiveTruncated).toBe(false);
    expect(result.inconclusive).toEqual([]);
    expect(result.findings).toEqual([
      {
        code: 'wrong-undo-target',
        flowId: 'checkout',
        actionId: 'delete_item',
        undoActionId: 'undo_delete',
        sourceStateId: 'cart',
        expectedStateId: 'cart',
        beforeTargetStateId: 'cart',
        afterTargetStateId: 'saved_items',
        before: {
          forward: {
            from: 'cart',
            to: 'confirm_delete',
            actionId: 'delete_item',
            role: 'forward',
            outcome: 'definite',
            source: { path: 'journeys/cart-delete_item.tsx', line: 20 },
          },
          undo: {
            from: 'confirm_delete',
            to: 'cart',
            actionId: 'undo_delete',
            role: 'undo',
            outcome: 'definite',
            source: { path: 'journeys/confirm_delete-undo_delete.tsx', line: 20 },
          },
        },
        after: {
          forward: {
            from: 'cart',
            to: 'confirm_delete',
            actionId: 'delete_item',
            role: 'forward',
            outcome: 'definite',
            source: { path: 'journeys/cart-delete_item.tsx', line: 20 },
          },
          undo: {
            from: 'confirm_delete',
            to: 'saved_items',
            actionId: 'undo_delete',
            role: 'undo',
            outcome: 'definite',
            source: { path: 'journeys/confirm_delete-undo_delete.tsx', line: 20 },
          },
        },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('distinguishes missing undo from ambiguous undo outcomes and redirect', () => {
    const states = [state('origin'), state('other'), state('confirm')];
    const pairs = [pair('origin', 'archive', 'undo_archive')];
    const before = flow(
      'docs',
      states,
      [
        edge('origin', 'confirm', 'archive', 'forward'),
        edge('confirm', 'origin', 'undo_archive', 'undo'),
      ],
      pairs,
    );

    const missingUndo = check(
      before,
      flow('docs', states, [edge('origin', 'confirm', 'archive', 'forward')], pairs),
    );
    expect(missingUndo.findings).toEqual([
      expect.objectContaining({
        code: 'missing-undo',
        flowId: 'docs',
        actionId: 'archive',
        undoActionId: 'undo_archive',
        sourceStateId: 'origin',
        beforeTargetStateId: 'origin',
        evidenceLevel: 'model_inferred',
      }),
    ]);
    expect(missingUndo.findings[0]?.after.undo).toBeUndefined();
    expect(missingUndo.inconclusive).toEqual([]);

    const ambiguousMultipleUndo = check(
      before,
      flow(
        'docs',
        states,
        [
          edge('origin', 'confirm', 'archive', 'forward'),
          edge('confirm', 'origin', 'undo_archive', 'undo'),
          edge('confirm', 'other', 'undo_archive', 'undo'),
        ],
        pairs,
      ),
    );
    expect(ambiguousMultipleUndo.findings).toEqual([]);
    expect(ambiguousMultipleUndo.inconclusive).toEqual([
      expect.objectContaining({
        reason: 'ambiguous-outcome',
        flowId: 'docs',
        actionId: 'archive',
        undoActionId: 'undo_archive',
        sourceStateId: 'origin',
        evidenceLevel: 'model_inferred',
      }),
    ]);
    expect(ambiguousMultipleUndo.inconclusive[0]?.after?.undoCandidates).toHaveLength(2);

    const ambiguousFlaggedUndo = check(
      before,
      flow(
        'docs',
        states,
        [
          edge('origin', 'confirm', 'archive', 'forward'),
          edge('confirm', 'other', 'undo_archive', 'undo', { outcome: 'conditional' }),
        ],
        pairs,
      ),
    );
    expect(ambiguousFlaggedUndo.findings).toEqual([]);
    expect(ambiguousFlaggedUndo.inconclusive).toEqual([
      expect.objectContaining({
        reason: 'ambiguous-outcome',
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('handles two origins sharing a confirmation page with distinct and shared undo actions', () => {
    const states = [state('cart'), state('wishlist'), state('confirm_remove')];

    const distinctPairs = [
      pair('cart', 'remove', 'undo_cart_remove'),
      pair('wishlist', 'remove', 'undo_wishlist_remove'),
    ];
    const distinctBefore = flow(
      'shop',
      states,
      [
        edge('cart', 'confirm_remove', 'remove', 'forward'),
        edge('wishlist', 'confirm_remove', 'remove', 'forward'),
        edge('confirm_remove', 'cart', 'undo_cart_remove', 'undo'),
        edge('confirm_remove', 'wishlist', 'undo_wishlist_remove', 'undo'),
      ],
      distinctPairs,
    );
    const distinctAfter = flow(
      'shop',
      states,
      [
        edge('cart', 'confirm_remove', 'remove', 'forward'),
        edge('wishlist', 'confirm_remove', 'remove', 'forward'),
        // Cart undo now redirects to wishlist; wishlist undo still returns to wishlist.
        edge('confirm_remove', 'wishlist', 'undo_cart_remove', 'undo'),
        edge('confirm_remove', 'wishlist', 'undo_wishlist_remove', 'undo'),
      ],
      distinctPairs,
    );

    const distinctResult = check(distinctBefore, distinctAfter);
    expect(distinctResult.inconclusive).toEqual([]);
    expect(distinctResult.findings).toEqual([
      expect.objectContaining({
        code: 'wrong-undo-target',
        sourceStateId: 'cart',
        afterTargetStateId: 'wishlist',
      }),
    ]);

    // When both origins share the same undo action ID and confirmation page has two targets,
    // static graph analysis must report ambiguous-outcome instead of assuming browser history.
    const sharedPairs = [
      pair('cart', 'remove', 'undo_remove'),
      pair('wishlist', 'remove', 'undo_remove'),
    ];
    const sharedFlow = flow(
      'shop',
      states,
      [
        edge('cart', 'confirm_remove', 'remove', 'forward'),
        edge('wishlist', 'confirm_remove', 'remove', 'forward'),
        edge('confirm_remove', 'cart', 'undo_remove', 'undo'),
        edge('confirm_remove', 'wishlist', 'undo_remove', 'undo'),
      ],
      sharedPairs,
    );
    const sharedResult = check(sharedFlow, sharedFlow);
    expect(sharedResult.findings).toEqual([]);
    expect(sharedResult.inconclusive).toHaveLength(2);
    expect(sharedResult.inconclusive.map((entry) => entry.sourceStateId)).toEqual([
      'cart',
      'wishlist',
    ]);
  });

  it('isolates two flows that reuse identical state and action names', () => {
    const sharedStates = [state('list'), state('detail'), state('confirm')];
    const sharedPairs = [pair('list', 'delete', 'undo_delete')];

    const billingBefore = flow(
      'billing',
      sharedStates,
      [
        edge('list', 'confirm', 'delete', 'forward'),
        edge('confirm', 'list', 'undo_delete', 'undo'),
      ],
      sharedPairs,
    );
    const billingAfter = flow(
      'billing',
      sharedStates,
      [
        edge('list', 'confirm', 'delete', 'forward'),
        edge('confirm', 'detail', 'undo_delete', 'undo'),
      ],
      sharedPairs,
    );
    const teamClean = flow(
      'team',
      sharedStates,
      [
        edge('list', 'confirm', 'delete', 'forward'),
        edge('confirm', 'list', 'undo_delete', 'undo'),
      ],
      sharedPairs,
    );

    const result = checkJourneyUndoTargetContinuity({
      before: snapshot([teamClean, billingBefore]),
      after: snapshot([billingAfter, teamClean]),
    });
    expect(result.inconclusive).toEqual([]);
    expect(result.findings).toEqual([
      expect.objectContaining({
        code: 'wrong-undo-target',
        flowId: 'billing',
        sourceStateId: 'list',
        afterTargetStateId: 'detail',
      }),
    ]);
  });

  it('allows a changed intermediate state when undo still returns to the originating state', () => {
    const pairs = [pair('draft', 'publish', 'undo_publish')];
    const before = flow(
      'editor',
      [state('draft'), state('confirm_v1')],
      [
        edge('draft', 'confirm_v1', 'publish', 'forward'),
        edge('confirm_v1', 'draft', 'undo_publish', 'undo'),
      ],
      pairs,
    );
    const after = flow(
      'editor',
      [state('draft'), state('confirm_v2')],
      [
        edge('draft', 'confirm_v2', 'publish', 'forward'),
        edge('confirm_v2', 'draft', 'undo_publish', 'undo'),
      ],
      pairs,
    );

    const result = check(before, after);
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('ignores removed actions and unpaired transitions including browser back', () => {
    const states = [state('list'), state('confirm'), state('other')];
    const before = flow(
      'projects',
      states,
      [
        edge('list', 'confirm', 'archive', 'forward'),
        edge('confirm', 'list', 'undo_archive', 'undo'),
        // Unpaired browser-back-like transition must never be analyzed as undo.
        edge('list', 'confirm', 'delete', 'forward'),
        edge('confirm', 'list', 'browser_back', 'other'),
      ],
      [pair('list', 'archive', 'undo_archive')],
    );
    const after = flow(
      'projects',
      states,
      [
        // Paired 'archive' action was removed from the graph and pair declaration.
        edge('list', 'confirm', 'delete', 'forward'),
        edge('confirm', 'other', 'browser_back', 'other'),
      ],
      [],
    );

    const result = check(before, after);
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('reports incomplete snapshots, incomplete flows, missing flows, and incomplete transitions', () => {
    const states = [state('start'), state('confirm')];
    const pairs = [pair('start', 'save', 'undo_save')];
    const completeFlow = flow(
      'profile',
      states,
      [edge('start', 'confirm', 'save', 'forward'), edge('confirm', 'start', 'undo_save', 'undo')],
      pairs,
    );

    const incompleteSnap = checkJourneyUndoTargetContinuity({
      before: snapshot([completeFlow], false),
      after: snapshot([completeFlow], true),
    });
    expect(incompleteSnap.findings).toEqual([]);
    expect(incompleteSnap.inconclusive).toEqual([
      {
        reason: 'incomplete-snapshot',
        evidenceLevel: 'model_inferred',
      },
    ]);

    const incompleteFlow = check(completeFlow, flow('profile', states, [], pairs, 'incomplete'));
    expect(incompleteFlow.findings).toEqual([]);
    expect(incompleteFlow.inconclusive).toEqual([
      {
        reason: 'incomplete-flow',
        flowId: 'profile',
        evidenceLevel: 'model_inferred',
      },
    ]);

    const missingFlow = checkJourneyUndoTargetContinuity({
      before: snapshot([completeFlow]),
      after: snapshot([]),
    });
    expect(missingFlow.findings).toEqual([]);
    expect(missingFlow.inconclusive).toEqual([
      {
        reason: 'missing-flow',
        flowId: 'profile',
        evidenceLevel: 'model_inferred',
      },
    ]);

    const danglingTransition = check(
      completeFlow,
      flow(
        'profile',
        states,
        [
          edge('start', 'confirm', 'save', 'forward'),
          edge('confirm', 'deleted_state', 'undo_save', 'undo'),
        ],
        pairs,
      ),
    );
    expect(danglingTransition.findings).toEqual([]);
    expect(danglingTransition.inconclusive).toEqual([
      expect.objectContaining({
        reason: 'incomplete-transition',
        flowId: 'profile',
        actionId: 'save',
        sourceStateId: 'start',
      }),
    ]);

    const changedUndoPair = check(
      completeFlow,
      flow(
        'profile',
        states,
        [
          edge('start', 'confirm', 'save', 'forward'),
          edge('confirm', 'start', 'undo_save_v2', 'undo'),
        ],
        [pair('start', 'save', 'undo_save_v2')],
      ),
    );
    expect(changedUndoPair.findings).toEqual([]);
    expect(changedUndoPair.inconclusive).toEqual([
      expect.objectContaining({
        reason: 'incomparable-undo-pair',
        flowId: 'profile',
        actionId: 'save',
        sourceStateId: 'start',
      }),
    ]);
  });

  it('sorts output deterministically regardless of input ordering', () => {
    const states = [state('s1'), state('s2'), state('other'), state('c1'), state('c2')];
    const pairs = [pair('s2', 'act_b', 'undo_b'), pair('s1', 'act_a', 'undo_a')];
    const beforeEdges = [
      edge('s2', 'c2', 'act_b', 'forward'),
      edge('c2', 's2', 'undo_b', 'undo'),
      edge('s1', 'c1', 'act_a', 'forward'),
      edge('c1', 's1', 'undo_a', 'undo'),
    ];
    const afterEdges = [
      edge('s2', 'c2', 'act_b', 'forward'),
      edge('c2', 'other', 'undo_b', 'undo'),
      edge('s1', 'c1', 'act_a', 'forward'),
      edge('c1', 'other', 'undo_a', 'undo'),
    ];

    const first = checkJourneyUndoTargetContinuity({
      before: snapshot([
        flow('z_flow', states, beforeEdges, pairs),
        flow('a_flow', states, beforeEdges, pairs),
      ]),
      after: snapshot([
        flow('z_flow', states, afterEdges, pairs),
        flow('a_flow', states, afterEdges, pairs),
      ]),
    });

    const second = checkJourneyUndoTargetContinuity({
      before: snapshot([
        flow('a_flow', [...states].reverse(), [...beforeEdges].reverse(), [...pairs].reverse()),
        flow('z_flow', [...states].reverse(), [...beforeEdges].reverse(), [...pairs].reverse()),
      ]),
      after: snapshot([
        flow('a_flow', [...states].reverse(), [...afterEdges].reverse(), [...pairs].reverse()),
        flow('z_flow', [...states].reverse(), [...afterEdges].reverse(), [...pairs].reverse()),
      ]),
    });

    expect(first).toEqual(second);
    expect(first.findings.map((f) => `${f.flowId}:${f.actionId}:${f.sourceStateId}`)).toEqual([
      'a_flow:act_a:s1',
      'a_flow:act_b:s2',
      'z_flow:act_a:s1',
      'z_flow:act_b:s2',
    ]);
  });

  it('rejects ambiguous identities, unsafe paths, malformed inputs, and oversized inputs', () => {
    const valid = flow(
      'checkout',
      [state('cart'), state('confirm')],
      [
        edge('cart', 'confirm', 'delete', 'forward'),
        edge('confirm', 'cart', 'undo_delete', 'undo'),
      ],
      [pair('cart', 'delete', 'undo_delete')],
    );

    // Duplicate flow IDs
    expect(() =>
      checkJourneyUndoTargetContinuity({
        before: snapshot([valid, valid]),
        after: snapshot([valid]),
      }),
    ).toThrow('invalid normalized input');

    // Duplicate state IDs
    expect(() => check(flow('checkout', [state('cart'), state('cart')], [], []), valid)).toThrow(
      'invalid normalized input',
    );

    // Duplicate undo pair identity for same (flow, action, source)
    expect(() =>
      check(
        flow('checkout', valid.states, valid.edges, [
          pair('cart', 'delete', 'undo_1'),
          pair('cart', 'delete', 'undo_2'),
        ]),
        valid,
      ),
    ).toThrow('invalid normalized input');

    // Duplicate identical transition edge
    expect(() =>
      check(
        flow(
          'checkout',
          valid.states,
          [
            edge('cart', 'confirm', 'delete', 'forward'),
            edge('cart', 'confirm', 'delete', 'forward'),
          ],
          valid.undoPairs,
        ),
        valid,
      ),
    ).toThrow('invalid normalized input');

    // Invalid IDs and unsafe source paths
    expect(() => check({ ...valid, id: 'bad flow id' }, valid)).toThrow('invalid normalized input');
    expect(() =>
      check(
        flow('checkout', [{ id: 'cart', source: { path: '../secrets.ts', line: 1 } }], [], []),
        valid,
      ),
    ).toThrow('invalid normalized input');

    // Validation runs even on incomplete snapshots
    expect(() =>
      checkJourneyUndoTargetContinuity({
        before: snapshot([{ ...valid, id: '../escape' }], false),
        after: snapshot([valid], true),
      }),
    ).toThrow('invalid normalized input');

    // Oversized flow count rejected
    const tooManyFlows = Array.from(
      { length: JOURNEY_UNDO_TARGET_CONTINUITY_LIMITS.maxFlows + 1 },
      (_, idx) => flow(`f_${idx}`, [], [], []),
    );
    expect(() =>
      checkJourneyUndoTargetContinuity({
        before: snapshot(tooManyFlows),
        after: snapshot([]),
      }),
    ).toThrow('invalid normalized input');
  });

  it('bounds output deterministically when findings exceed maxFindings', () => {
    const count = JOURNEY_UNDO_TARGET_CONTINUITY_LIMITS.maxFindings + 5;
    const states: JourneyUndoState[] = [state('other')];
    const pairs: JourneyUndoActionPair[] = [];
    const beforeEdges: JourneyUndoTransitionEdge[] = [];
    const afterEdges: JourneyUndoTransitionEdge[] = [];

    for (let i = count - 1; i >= 0; i--) {
      const id = `s_${String(i).padStart(4, '0')}`;
      const confirmId = `c_${String(i).padStart(4, '0')}`;
      states.push(state(id), state(confirmId));
      pairs.push(pair(id, 'act', 'undo_act'));
      beforeEdges.push(
        edge(id, confirmId, 'act', 'forward'),
        edge(confirmId, id, 'undo_act', 'undo'),
      );
      afterEdges.push(
        edge(id, confirmId, 'act', 'forward'),
        edge(confirmId, 'other', 'undo_act', 'undo'),
      );
    }

    const result = check(
      flow('bulk', states, beforeEdges, pairs),
      flow('bulk', states, afterEdges, pairs),
    );
    expect(result.findings).toHaveLength(JOURNEY_UNDO_TARGET_CONTINUITY_LIMITS.maxFindings);
    expect(result.findingsTruncated).toBe(true);
    expect(result.findings[0]?.sourceStateId).toBe('s_0000');
    expect(result.findings.at(-1)?.sourceStateId).toBe(
      `s_${String(JOURNEY_UNDO_TARGET_CONTINUITY_LIMITS.maxFindings - 1).padStart(4, '0')}`,
    );
  });

  it('does not inspect state labels to infer intent or claim data restoration', () => {
    const states = [
      state('a', { label: 'Restored original cart data' }),
      state('b', { label: 'Lost all data completely' }),
      state('m', { label: 'Confirmation modal' }),
    ];
    const pairs = [pair('a', 'act', 'undo_act')];
    const before = flow(
      'flow_1',
      states,
      [edge('a', 'm', 'act', 'forward'), edge('m', 'a', 'undo_act', 'undo')],
      pairs,
    );
    const after = flow(
      'flow_1',
      states,
      [edge('a', 'm', 'act', 'forward'), edge('m', 'b', 'undo_act', 'undo')],
      pairs,
    );

    const result = check(before, after);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.findings).toEqual([
      expect.objectContaining({
        code: 'wrong-undo-target',
        sourceStateId: 'a',
        afterTargetStateId: 'b',
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });
});
