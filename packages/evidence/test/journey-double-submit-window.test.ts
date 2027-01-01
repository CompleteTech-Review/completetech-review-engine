import { describe, expect, it } from 'vitest';
import {
  JOURNEY_DOUBLE_SUBMIT_WINDOW_VERSION,
  compareJourneyDoubleSubmitWindows,
  type JourneyDoubleSubmitGraph,
  type JourneyDoubleSubmitStateRef,
  type JourneyDoubleSubmitTransition,
} from '../src/journey-double-submit-window.js';

const start = (flowId: string, state: string): JourneyDoubleSubmitStateRef => ({
  flowId,
  state,
});

const edge = (
  flowId: string,
  sourceState: string,
  destinationState: string,
  edgeId: string,
  kind: JourneyDoubleSubmitTransition['kind'],
  overrides: Partial<JourneyDoubleSubmitTransition> = {},
): JourneyDoubleSubmitTransition => ({
  flowId,
  sourceState,
  destinationState,
  edgeId,
  kind,
  ...overrides,
});

const graph = (
  starts: readonly JourneyDoubleSubmitStateRef[],
  edges: readonly JourneyDoubleSubmitTransition[],
  complete = true,
): JourneyDoubleSubmitGraph => ({
  complete,
  starts,
  edges,
});

describe('journey double-submit window comparator', () => {
  it('flags a newly reachable second submission while the first remains pending', () => {
    const before = graph(
      [start('checkout', 'review')],
      [
        edge('checkout', 'review', 'submitting', 'e1', 'submission', {
          operationId: 'charge-order',
          controlAvailability: 'enabled',
        }),
        edge('checkout', 'submitting', 'submitting', 'e2', 'submission', {
          operationId: 'charge-order',
          controlAvailability: 'disabled',
        }),
        edge('checkout', 'submitting', 'receipt', 'e3', 'completion', {
          operationId: 'charge-order',
          outcome: 'success',
        }),
      ],
    );
    const after = graph(
      [start('checkout', 'review')],
      [
        edge('checkout', 'review', 'submitting', 'e1', 'submission', {
          operationId: 'charge-order',
          controlAvailability: 'enabled',
        }),
        edge('checkout', 'submitting', 'submitting', 'e2', 'submission', {
          operationId: 'charge-order',
          controlAvailability: 'enabled',
        }),
        edge('checkout', 'submitting', 'receipt', 'e3', 'completion', {
          operationId: 'charge-order',
          outcome: 'success',
        }),
      ],
    );

    const result = compareJourneyDoubleSubmitWindows({
      operationIds: ['charge-order'],
      before,
      after,
    });

    expect(result).toEqual({
      validatorVersion: JOURNEY_DOUBLE_SUBMIT_WINDOW_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'double-submit-window',
          flowId: 'checkout',
          operationId: 'charge-order',
          witness: [
            edge('checkout', 'review', 'submitting', 'e1', 'submission', {
              operationId: 'charge-order',
              controlAvailability: 'enabled',
            }),
            edge('checkout', 'submitting', 'submitting', 'e2', 'submission', {
              operationId: 'charge-order',
              controlAvailability: 'enabled',
            }),
          ],
          duplicateTransactionConfirmed: false,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('does not flag when the repeat submit control is disabled', () => {
    const before = graph([start('checkout', 'review')], []);
    const after = graph(
      [start('checkout', 'review')],
      [
        edge('checkout', 'review', 'pending', 'e1', 'submission', {
          operationId: 'pay',
          controlAvailability: 'enabled',
        }),
        edge('checkout', 'pending', 'pending', 'e2', 'submission', {
          operationId: 'pay',
          controlAvailability: 'disabled',
        }),
        edge('checkout', 'pending', 'done', 'e3', 'completion', {
          operationId: 'pay',
          outcome: 'success',
        }),
      ],
    );

    const result = compareJourneyDoubleSubmitWindows({
      operationIds: ['pay'],
      before,
      after,
    });

    expect(result).toEqual({
      validatorVersion: JOURNEY_DOUBLE_SUBMIT_WINDOW_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('does not confuse an unrelated simultaneous operation with a double submit', () => {
    const before = graph([start('checkout', 'review')], []);
    const after = graph(
      [start('checkout', 'review')],
      [
        edge('checkout', 'review', 'pending-pay', 'e1', 'submission', {
          operationId: 'pay',
          controlAvailability: 'enabled',
        }),
        edge('checkout', 'pending-pay', 'pending-both', 'e2', 'submission', {
          operationId: 'apply-coupon',
          controlAvailability: 'enabled',
        }),
        edge('checkout', 'pending-both', 'coupon-done', 'e3', 'completion', {
          operationId: 'apply-coupon',
          outcome: 'success',
        }),
        edge('checkout', 'coupon-done', 'pay-done', 'e4', 'completion', {
          operationId: 'pay',
          outcome: 'success',
        }),
      ],
    );

    const result = compareJourneyDoubleSubmitWindows({
      operationIds: ['pay', 'apply-coupon'],
      before,
      after,
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('allows retry after a completed failure without flagging a double-submit window', () => {
    const before = graph([start('checkout', 'form')], []);
    const after = graph(
      [start('checkout', 'form')],
      [
        edge('checkout', 'form', 'pending', 'e1', 'submission', {
          operationId: 'submit-order',
          controlAvailability: 'enabled',
        }),
        edge('checkout', 'pending', 'error', 'e2', 'completion', {
          operationId: 'submit-order',
          outcome: 'failure',
        }),
        edge('checkout', 'error', 'pending', 'e3', 'submission', {
          operationId: 'submit-order',
          controlAvailability: 'enabled',
        }),
        edge('checkout', 'pending', 'receipt', 'e4', 'completion', {
          operationId: 'submit-order',
          outcome: 'success',
        }),
      ],
    );

    const result = compareJourneyDoubleSubmitWindows({
      operationIds: ['submit-order'],
      before,
      after,
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('detects a second submission reachable through back navigation while pending', () => {
    const before = graph(
      [start('checkout', 'review')],
      [
        edge('checkout', 'review', 'pending', 'e1', 'submission', {
          operationId: 'place-order',
          controlAvailability: 'enabled',
        }),
        edge('checkout', 'pending', 'receipt', 'e2', 'completion', {
          operationId: 'place-order',
          outcome: 'success',
        }),
      ],
    );
    const after = graph(
      [start('checkout', 'review')],
      [
        edge('checkout', 'review', 'pending', 'e1', 'submission', {
          operationId: 'place-order',
          controlAvailability: 'enabled',
        }),
        edge('checkout', 'pending', 'review', 'e-back', 'navigation'),
        edge('checkout', 'pending', 'receipt', 'e2', 'completion', {
          operationId: 'place-order',
          outcome: 'success',
        }),
      ],
    );

    const result = compareJourneyDoubleSubmitWindows({
      operationIds: ['place-order'],
      before,
      after,
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'double-submit-window',
        flowId: 'checkout',
        operationId: 'place-order',
        witness: [
          edge('checkout', 'review', 'pending', 'e1', 'submission', {
            operationId: 'place-order',
            controlAvailability: 'enabled',
          }),
          edge('checkout', 'pending', 'review', 'e-back', 'navigation'),
          edge('checkout', 'review', 'pending', 'e1', 'submission', {
            operationId: 'place-order',
            controlAvailability: 'enabled',
          }),
        ],
        duplicateTransactionConfirmed: false,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('terminates on loops without emitting false positives when no repeat submission exists', () => {
    const before = graph([start('wizard', 'step-1')], []);
    const after = graph(
      [start('wizard', 'step-1')],
      [
        edge('wizard', 'step-1', 'step-2', 'nav-forward', 'navigation'),
        edge('wizard', 'step-2', 'step-1', 'nav-back', 'navigation'),
        edge('wizard', 'step-2', 'pending', 'submit-once', 'submission', {
          operationId: 'save-wizard',
          controlAvailability: 'enabled',
        }),
        edge('wizard', 'pending', 'pending-alt', 'poll-a', 'navigation'),
        edge('wizard', 'pending-alt', 'pending', 'poll-b', 'navigation'),
        edge('wizard', 'pending-alt', 'saved', 'done', 'completion', {
          operationId: 'save-wizard',
          outcome: 'success',
        }),
      ],
    );

    const result = compareJourneyDoubleSubmitWindows({
      operationIds: ['save-wizard'],
      before,
      after,
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('breaks tied shortest paths deterministically regardless of input order', () => {
    const edges = [
      edge('checkout', 'start', 'branch-b', 'e-b', 'submission', {
        operationId: 'pay',
        controlAvailability: 'enabled',
      }),
      edge('checkout', 'start', 'branch-a', 'e-a', 'submission', {
        operationId: 'pay',
        controlAvailability: 'enabled',
      }),
      edge('checkout', 'branch-b', 'done-b', 'f-b', 'submission', {
        operationId: 'pay',
        controlAvailability: 'enabled',
      }),
      edge('checkout', 'branch-a', 'done-a', 'f-a', 'submission', {
        operationId: 'pay',
        controlAvailability: 'enabled',
      }),
    ];
    const before = graph([start('checkout', 'start')], []);

    const first = compareJourneyDoubleSubmitWindows({
      operationIds: ['pay'],
      before,
      after: graph([start('checkout', 'start')], edges),
    });
    const second = compareJourneyDoubleSubmitWindows({
      operationIds: ['pay'],
      before,
      after: graph([start('checkout', 'start')], [...edges].reverse()),
    });

    expect(first).toEqual(second);
    expect(first.diagnostics[0]).toMatchObject({
      code: 'double-submit-window',
      witness: [
        edge('checkout', 'start', 'branch-a', 'e-a', 'submission', {
          operationId: 'pay',
          controlAvailability: 'enabled',
        }),
        edge('checkout', 'branch-a', 'done-a', 'f-a', 'submission', {
          operationId: 'pay',
          controlAvailability: 'enabled',
        }),
      ],
    });
  });

  it('does not follow edges with unknown control availability or unknown pending status', () => {
    const before = graph([start('checkout', 'review')], []);
    const unknownControl = graph(
      [start('checkout', 'review')],
      [
        edge('checkout', 'review', 'pending', 'e1', 'submission', {
          operationId: 'pay',
          controlAvailability: 'enabled',
        }),
        edge('checkout', 'pending', 'pending', 'e2', 'submission', {
          operationId: 'pay',
          controlAvailability: 'unknown',
        }),
      ],
    );
    const unknownPending = graph(
      [start('checkout', 'review')],
      [
        edge('checkout', 'review', 'pending', 'e1', 'submission', {
          operationId: 'pay',
          controlAvailability: 'enabled',
        }),
        edge('checkout', 'pending', 'mystery', 'e2', 'navigation', {
          pendingStatus: 'unknown',
        }),
        edge('checkout', 'mystery', 'mystery', 'e3', 'submission', {
          operationId: 'pay',
          controlAvailability: 'enabled',
        }),
      ],
    );

    expect(
      compareJourneyDoubleSubmitWindows({ operationIds: ['pay'], before, after: unknownControl })
        .diagnostics,
    ).toEqual([]);
    expect(
      compareJourneyDoubleSubmitWindows({ operationIds: ['pay'], before, after: unknownPending })
        .diagnostics,
    ).toEqual([]);
  });

  it('does not infer submission state or operations from button labels or edge IDs', () => {
    const before = graph([start('checkout', 'Submit Payment')], []);
    const after = graph(
      [start('checkout', 'Submit Payment')],
      [
        edge('checkout', 'Submit Payment', 'Confirm Charge', 'Submit Payment Now', 'navigation'),
        edge('checkout', 'Confirm Charge', 'Retry Payment', 'Click Confirm Again', 'navigation'),
      ],
    );

    const result = compareJourneyDoubleSubmitWindows({
      operationIds: ['pay'],
      before,
      after,
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('returns inconclusive for incomplete graphs without emitting findings', () => {
    const completeGraph = graph(
      [start('checkout', 'review')],
      [
        edge('checkout', 'review', 'pending', 'e1', 'submission', {
          operationId: 'pay',
          controlAvailability: 'enabled',
        }),
        edge('checkout', 'pending', 'pending', 'e2', 'submission', {
          operationId: 'pay',
          controlAvailability: 'enabled',
        }),
      ],
      true,
    );
    const incompleteGraph = graph(completeGraph.starts, completeGraph.edges, false);

    expect(
      compareJourneyDoubleSubmitWindows({
        operationIds: ['pay'],
        before: incompleteGraph,
        after: completeGraph,
      }),
    ).toEqual({
      validatorVersion: JOURNEY_DOUBLE_SUBMIT_WINDOW_VERSION,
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

    expect(
      compareJourneyDoubleSubmitWindows({
        operationIds: ['pay'],
        before: completeGraph,
        after: incompleteGraph,
      }),
    ).toEqual({
      validatorVersion: JOURNEY_DOUBLE_SUBMIT_WINDOW_VERSION,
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
  });

  it('does not re-report a double-submit window that already existed in before', () => {
    const shared = graph(
      [start('checkout', 'review')],
      [
        edge('checkout', 'review', 'pending', 'e1', 'submission', {
          operationId: 'pay',
          controlAvailability: 'enabled',
        }),
        edge('checkout', 'pending', 'pending', 'e2', 'submission', {
          operationId: 'pay',
          controlAvailability: 'enabled',
        }),
      ],
    );

    const result = compareJourneyDoubleSubmitWindows({
      operationIds: ['pay'],
      before: shared,
      after: shared,
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('bounds graph traversal and returns inconclusive when the limit is exceeded', () => {
    const chain = Array.from({ length: 10 }, (_, index) =>
      edge('checkout', `s-${index}`, `s-${index + 1}`, `e-${index}`, 'navigation'),
    );
    const result = compareJourneyDoubleSubmitWindows({
      operationIds: ['pay'],
      before: graph([start('checkout', 's-0')], []),
      after: graph([start('checkout', 's-0')], chain),
      maxWalkStates: 3,
    });

    expect(result).toEqual({
      validatorVersion: JOURNEY_DOUBLE_SUBMIT_WINDOW_VERSION,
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

  it('validates malformed inputs consistently even when graphs are incomplete', () => {
    const emptyIncomplete = graph([], [], false);
    expect(() =>
      compareJourneyDoubleSubmitWindows({
        operationIds: ['pay', 'pay'],
        before: emptyIncomplete,
        after: emptyIncomplete,
      }),
    ).toThrow('duplicate journey double-submit operation');

    expect(() =>
      compareJourneyDoubleSubmitWindows({
        operationIds: ['pay'],
        before: emptyIncomplete,
        after: graph(
          [start('checkout', 'review')],
          [edge('checkout', 'review', 'pending', 'e1', 'submission', { operationId: 'pay' })],
          false,
        ),
      }),
    ).toThrow('invalid journey double-submit transition');

    expect(() =>
      compareJourneyDoubleSubmitWindows({
        operationIds: ['pay'],
        before: emptyIncomplete,
        after: graph(
          [start('checkout', 'review')],
          [
            edge('checkout', 'review', 'pending', 'e1', 'submission', {
              controlAvailability: 'enabled',
            }),
          ],
          false,
        ),
      }),
    ).toThrow('invalid journey double-submit transition');

    expect(() =>
      compareJourneyDoubleSubmitWindows({
        operationIds: ['pay'],
        before: graph([start('checkout', 'a'), start('checkout', 'a')], []),
        after: emptyIncomplete,
      }),
    ).toThrow('duplicate journey double-submit start state');

    expect(() =>
      compareJourneyDoubleSubmitWindows({
        operationIds: ['pay'],
        before: graph([], []),
        after: graph([], []),
        maxWalkStates: 0,
      }),
    ).toThrow('invalid traversal limit');
  });

  it('does not mutate inputs and keeps all findings classified as model_inferred', () => {
    const input = {
      operationIds: ['pay'],
      before: graph([start('checkout', 'review')], []),
      after: graph(
        [start('checkout', 'review')],
        [
          edge('checkout', 'review', 'pending', 'e1', 'submission', {
            operationId: 'pay',
            controlAvailability: 'enabled',
          }),
          edge('checkout', 'pending', 'pending', 'e2', 'submission', {
            operationId: 'pay',
            controlAvailability: 'enabled',
          }),
        ],
      ),
    };
    const snapshot = structuredClone(input);

    const result = compareJourneyDoubleSubmitWindows(input);

    expect(input).toEqual(snapshot);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.diagnostics.every((d) => d.evidenceLevel === 'model_inferred')).toBe(true);
    expect(
      result.diagnostics.every(
        (d) => d.code !== 'double-submit-window' || d.duplicateTransactionConfirmed === false,
      ),
    ).toBe(true);
  });
});
