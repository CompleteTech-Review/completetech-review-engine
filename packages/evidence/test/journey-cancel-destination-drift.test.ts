import { describe, expect, it } from 'vitest';
import {
  JOURNEY_CANCEL_DESTINATION_DRIFT_VERSION,
  compareJourneyCancelDestinationDrift,
  type JourneyCancelEdge,
  type JourneyCancelJourney,
  type JourneyCancelRevision,
  type JourneyCancelState,
} from '../src/journey-cancel-destination-drift.js';

const state = (
  id: string,
  extra: Partial<Omit<JourneyCancelState, 'id'>> = {},
): JourneyCancelState => ({
  id,
  source: { path: `journeys/${id}.tsx`, line: 10 },
  ...extra,
});

const edge = (
  from: string,
  to: string,
  actionId: string,
  extra: Partial<Omit<JourneyCancelEdge, 'from' | 'to' | 'actionId'>> = {},
): JourneyCancelEdge => ({
  from,
  to,
  actionId,
  cancel: true,
  ...extra,
});

const journey = (
  id: string,
  states: readonly JourneyCancelState[],
  edges: readonly JourneyCancelEdge[],
  status: JourneyCancelJourney['status'] = 'complete',
): JourneyCancelJourney => ({
  id,
  status,
  states,
  edges,
});

const compare = (previous: JourneyCancelJourney, head: JourneyCancelJourney) =>
  compareJourneyCancelDestinationDrift({
    previous: { journeys: [previous] },
    head: { journeys: [head] },
  });

describe('journey cancel destination drift', () => {
  it('detects a dialog that now cancels back to a different step and keeps before/after locations', () => {
    const states = [state('overview'), state('details'), state('confirm_dialog')];
    const previous = journey('subscription_change', states, [
      edge('confirm_dialog', 'details', 'cancel_dialog', {
        id: 'cancel_edge_v1',
        label: 'Cancel',
        source: { path: 'dialogs/confirm.tsx', line: 42 },
      }),
    ]);
    const head = journey('subscription_change', states, [
      edge('confirm_dialog', 'overview', 'cancel_dialog', {
        id: 'cancel_edge_v2',
        label: 'Cancel',
        source: { path: 'dialogs/confirm.tsx', line: 58 },
      }),
    ]);

    const result = compare(previous, head);
    expect(result.version).toBe(JOURNEY_CANCEL_DESTINATION_DRIFT_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.findings).toEqual([
      {
        journeyId: 'subscription_change',
        sourceStateId: 'confirm_dialog',
        actionId: 'cancel_dialog',
        kind: 'destination-changed',
        reachability: 'definite',
        beforeTargetStateId: 'details',
        afterTargetStateId: 'overview',
        beforeSources: [{ path: 'dialogs/confirm.tsx', line: 42 }],
        afterSources: [{ path: 'dialogs/confirm.tsx', line: 58 }],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.inconclusive).toEqual([]);
  });

  it('ignores translated labels and never infers cancellation intent from button text', () => {
    const states = [state('step_a'), state('step_b'), state('dialog')];
    const previous = journey('checkout', states, [
      edge('dialog', 'step_a', 'dismiss', {
        label: 'Cancel',
      }),
      edge('dialog', 'step_b', 'primary_action', {
        cancel: false,
        label: 'Cancel',
      }),
    ]);
    const head = journey('checkout', states, [
      edge('dialog', 'step_a', 'dismiss', {
        label: 'Annuler',
      }),
      // Unmarked edge with a cancel-like label must be ignored even if target changes.
      edge('dialog', 'step_a', 'primary_action', {
        cancel: false,
        label: 'Abbrechen',
      }),
      // Edge omitting cancel altogether must also be ignored.
      {
        from: 'dialog',
        to: 'step_b',
        actionId: 'secondary_link',
        label: 'Cancel',
      },
    ]);

    expect(compare(previous, head)).toEqual({
      version: JOURNEY_CANCEL_DESTINATION_DRIFT_VERSION,
      evidenceLevel: 'model_inferred',
      findings: [],
      inconclusive: [],
    });
  });

  it('reports no drift for an unchanged target reached by a renamed edge', () => {
    const states = [state('step_a'), state('dialog')];
    const previous = journey('billing', states, [
      edge('dialog', 'step_a', 'cancel_edit', { id: 'edge_old_name' }),
    ]);
    const head = journey('billing', states, [
      edge('dialog', 'step_a', 'cancel_edit', { id: 'edge_new_name' }),
    ]);

    const result = compare(previous, head);
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('separates removed cancel actions from destination changes and ignores newly added actions', () => {
    const states = [state('step_a'), state('step_b'), state('dialog')];
    const previous = journey('profile', states, [
      edge('dialog', 'step_a', 'cancel_edit', {
        source: { path: 'profile/dialog.tsx', line: 20 },
      }),
    ]);
    const head = journey('profile', states, [
      edge('dialog', 'step_b', 'cancel_alt', {
        source: { path: 'profile/dialog.tsx', line: 30 },
      }),
    ]);

    const result = compare(previous, head);
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([
      {
        journeyId: 'profile',
        sourceStateId: 'dialog',
        actionId: 'cancel_edit',
        reason: 'removed-action',
        beforeTargetStateIds: ['step_a'],
        beforeSources: [{ path: 'profile/dialog.tsx', line: 20 }],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('isolates same-named states across sibling journeys', () => {
    const states = [state('start'), state('confirm_dialog'), state('fallback')];
    const previous: JourneyCancelRevision = {
      journeys: [
        journey('journey_a', states, [edge('confirm_dialog', 'start', 'cancel_action')]),
        journey('journey_b', states, [edge('confirm_dialog', 'start', 'cancel_action')]),
      ],
    };
    const head: JourneyCancelRevision = {
      journeys: [
        journey('journey_a', states, [edge('confirm_dialog', 'start', 'cancel_action')]),
        journey('journey_b', states, [edge('confirm_dialog', 'fallback', 'cancel_action')]),
      ],
    };

    const result = compareJourneyCancelDestinationDrift({ previous, head });
    expect(result.findings).toEqual([
      {
        journeyId: 'journey_b',
        sourceStateId: 'confirm_dialog',
        actionId: 'cancel_action',
        kind: 'destination-changed',
        reachability: 'definite',
        beforeTargetStateId: 'start',
        afterTargetStateId: 'fallback',
        beforeSources: [{ path: 'journeys/confirm_dialog.tsx', line: 10 }],
        afterSources: [{ path: 'journeys/confirm_dialog.tsx', line: 10 }],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.inconclusive).toEqual([]);
  });

  it('separates ambiguous conditional targets from definite changes', () => {
    const states = [state('step_a'), state('step_b'), state('dialog')];
    const previous = journey('checkout', states, [
      edge('dialog', 'step_a', 'cancel_checkout', {
        source: { path: 'checkout/dialog.tsx', line: 12 },
      }),
    ]);
    const head = journey('checkout', states, [
      edge('dialog', 'step_a', 'cancel_checkout', {
        id: 'cond_a',
        conditional: true,
        source: { path: 'checkout/dialog.tsx', line: 15 },
      }),
      edge('dialog', 'step_b', 'cancel_checkout', {
        id: 'cond_b',
        conditional: true,
        source: { path: 'checkout/dialog.tsx', line: 18 },
      }),
    ]);

    const result = compare(previous, head);
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([
      {
        journeyId: 'checkout',
        sourceStateId: 'dialog',
        actionId: 'cancel_checkout',
        reason: 'ambiguous-target',
        beforeTargetStateIds: ['step_a'],
        afterTargetStateIds: ['step_a', 'step_b'],
        beforeSources: [{ path: 'checkout/dialog.tsx', line: 12 }],
        afterSources: [
          { path: 'checkout/dialog.tsx', line: 15 },
          { path: 'checkout/dialog.tsx', line: 18 },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('separates unresolved source or target states from definite changes', () => {
    const previous = journey(
      'onboarding',
      [state('dialog'), state('welcome')],
      [edge('dialog', 'welcome', 'cancel_step')],
    );
    const head = journey(
      'onboarding',
      [state('dialog')],
      [
        edge('dialog', 'missing_step', 'cancel_step', {
          source: { path: 'onboarding/dialog.tsx', line: 7 },
        }),
      ],
    );

    const result = compare(previous, head);
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([
      {
        journeyId: 'onboarding',
        sourceStateId: 'dialog',
        actionId: 'cancel_step',
        reason: 'unresolved-state',
        beforeTargetStateIds: ['welcome'],
        afterTargetStateIds: ['missing_step'],
        beforeSources: [{ path: 'journeys/dialog.tsx', line: 10 }],
        afterSources: [{ path: 'onboarding/dialog.tsx', line: 7 }],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('marks missing, incomplete and ambiguous journeys as inconclusive without findings', () => {
    const states = [state('step_a'), state('step_b'), state('dialog')];
    const previous: JourneyCancelRevision = {
      journeys: [
        journey('removed_journey', states, [edge('dialog', 'step_a', 'cancel')]),
        journey('incomplete_journey', states, [edge('dialog', 'step_a', 'cancel')], 'incomplete'),
        journey('ambiguous_journey', states, [edge('dialog', 'step_a', 'cancel')], 'ambiguous'),
      ],
    };
    const head: JourneyCancelRevision = {
      journeys: [
        journey('added_journey', states, [edge('dialog', 'step_b', 'cancel')]),
        journey('incomplete_journey', states, [edge('dialog', 'step_b', 'cancel')], 'complete'),
        journey('ambiguous_journey', states, [edge('dialog', 'step_b', 'cancel')], 'complete'),
      ],
    };

    const result = compareJourneyCancelDestinationDrift({ previous, head });
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([
      { journeyId: 'added_journey', reason: 'missing-journey', evidenceLevel: 'model_inferred' },
      {
        journeyId: 'ambiguous_journey',
        reason: 'incomplete-journey',
        evidenceLevel: 'model_inferred',
      },
      {
        journeyId: 'incomplete_journey',
        reason: 'incomplete-journey',
        evidenceLevel: 'model_inferred',
      },
      {
        journeyId: 'removed_journey',
        reason: 'missing-journey',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('produces identical deterministic output regardless of input ordering', () => {
    const statesA = [state('s1'), state('s2'), state('d1'), state('d2')];
    const statesB = [...statesA].reverse();

    const ordered = compareJourneyCancelDestinationDrift({
      previous: {
        journeys: [
          journey('alpha', statesA, [edge('d1', 's1', 'cancel_1'), edge('d2', 's1', 'cancel_2')]),
          journey('beta', statesA, [edge('d1', 's1', 'cancel_1')]),
        ],
      },
      head: {
        journeys: [
          journey('alpha', statesA, [edge('d1', 's2', 'cancel_1'), edge('d2', 's2', 'cancel_2')]),
          journey('beta', statesA, [edge('d1', 's2', 'cancel_1')]),
        ],
      },
    });

    const reversed = compareJourneyCancelDestinationDrift({
      previous: {
        journeys: [
          journey('beta', statesB, [edge('d1', 's1', 'cancel_1')]),
          journey('alpha', statesB, [edge('d2', 's1', 'cancel_2'), edge('d1', 's1', 'cancel_1')]),
        ],
      },
      head: {
        journeys: [
          journey('beta', statesB, [edge('d1', 's2', 'cancel_1')]),
          journey('alpha', statesB, [edge('d2', 's2', 'cancel_2'), edge('d1', 's2', 'cancel_1')]),
        ],
      },
    });

    expect(reversed).toEqual(ordered);
  });

  it('falls back to source state location when edge source is omitted', () => {
    const previous = journey(
      'settings',
      [
        state('dialog', { source: { path: 'settings/dialog.tsx', line: 5 } }),
        state('a'),
        state('b'),
      ],
      [edge('dialog', 'a', 'cancel')],
    );
    const head = journey(
      'settings',
      [
        state('dialog', { source: { path: 'settings/dialog.tsx', line: 8 } }),
        state('a'),
        state('b'),
      ],
      [edge('dialog', 'b', 'cancel')],
    );

    const result = compare(previous, head);
    expect(result.findings).toEqual([
      expect.objectContaining({
        beforeSources: [{ path: 'settings/dialog.tsx', line: 5 }],
        afterSources: [{ path: 'settings/dialog.tsx', line: 8 }],
      }),
    ]);
  });

  it('rejects invalid inputs, unsafe source paths, duplicate IDs and exceeded bounds', () => {
    const valid = journey('j', [state('a'), state('b')], [edge('a', 'b', 'cancel')]);

    expect(() =>
      compareJourneyCancelDestinationDrift(
        null as unknown as { previous: JourneyCancelRevision; head: JourneyCancelRevision },
      ),
    ).toThrow('invalid normalized input');

    // Duplicate journey IDs
    expect(() =>
      compareJourneyCancelDestinationDrift({
        previous: { journeys: [valid, valid] },
        head: { journeys: [valid] },
      }),
    ).toThrow('invalid normalized input');

    // Duplicate state IDs
    expect(() => compare(journey('j', [state('a'), state('a')], []), valid)).toThrow(
      'invalid normalized input',
    );

    // Duplicate edge IDs
    expect(() =>
      compare(
        journey(
          'j',
          [state('a'), state('b')],
          [edge('a', 'b', 'c1', { id: 'dup' }), edge('a', 'b', 'c2', { id: 'dup' })],
        ),
        valid,
      ),
    ).toThrow('invalid normalized input');

    // Unsafe source paths
    expect(() =>
      compare(
        journey('j', [state('a', { source: { path: '../escape.tsx', line: 1 } }), state('b')], []),
        valid,
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      compare(
        journey('j', [state('a', { source: { path: '/abs/path.tsx', line: 1 } }), state('b')], []),
        valid,
      ),
    ).toThrow('invalid normalized input');

    // Non-positive line
    expect(() =>
      compare(
        journey('j', [state('a', { source: { path: 'a.tsx', line: 0 } }), state('b')], []),
        valid,
      ),
    ).toThrow('invalid normalized input');

    // Invalid status
    expect(() =>
      compare(
        {
          id: 'j',
          status: 'unknown' as JourneyCancelJourney['status'],
          states: [],
          edges: [],
        },
        valid,
      ),
    ).toThrow('invalid normalized input');

    // Invalid cancel flag type
    expect(() =>
      compare(
        journey(
          'j',
          [state('a'), state('b')],
          [{ from: 'a', to: 'b', actionId: 'cancel', cancel: 'yes' as unknown as boolean }],
        ),
        valid,
      ),
    ).toThrow('invalid normalized input');

    // Validation runs even on incomplete journeys
    expect(() =>
      compare(journey('j', [state('invalid id with spaces')], [], 'incomplete'), valid),
    ).toThrow('invalid normalized input');

    // Exceeded journey bound
    const tooManyJourneys = Array.from({ length: 1_001 }, (_, i) => journey(`j_${i}`, [], []));
    expect(() =>
      compareJourneyCancelDestinationDrift({
        previous: { journeys: tooManyJourneys },
        head: { journeys: [] },
      }),
    ).toThrow('invalid normalized input');
  });
});
