import { describe, expect, it } from 'vitest';
import {
  JOURNEY_ACTION_SEQUENCE_VERSION,
  compareJourneyActionSequences,
  type JourneyActionSequence,
} from '../src/journey-action-sequence.js';
import type { JourneyFlowGraph, JourneyTransition } from '../src/journey-transition-loss.js';

const edge = (
  flowId: string,
  sourceState: string,
  action: string,
  destinationState: string,
): JourneyTransition => ({
  flowId,
  sourceState,
  action,
  destinationState,
});

const graph = (...edges: JourneyTransition[]): JourneyFlowGraph => ({
  complete: true,
  edges,
});

const seq = (
  id: string,
  flowId: string,
  startState: string,
  actions: readonly string[],
  allowedOutcomes: readonly string[],
): JourneyActionSequence => ({
  id,
  flowId,
  startState,
  actions,
  allowedOutcomes,
});

describe('journey action sequence comparison', () => {
  it('reports the first unreachable step for a journey that succeeded before', () => {
    const before = graph(
      edge('checkout', 'start', 'open-cart', 'cart'),
      edge('checkout', 'cart', 'submit', 'review'),
      edge('checkout', 'review', 'confirm', 'done'),
    );
    const after = graph(
      edge('checkout', 'start', 'open-cart', 'cart'),
      edge('checkout', 'review', 'confirm', 'done'),
    );
    const result = compareJourneyActionSequences({
      before,
      after,
      sequences: [seq('buy', 'checkout', 'start', ['open-cart', 'submit', 'confirm'], ['done'])],
    });
    expect(result).toEqual({
      validatorVersion: JOURNEY_ACTION_SEQUENCE_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'unreachable-step',
          sequenceId: 'buy',
          flowId: 'checkout',
          stepIndex: 1,
          action: 'submit',
          fromStates: ['cart'],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('reports a changed final outcome when all steps are reachable but none match allowed outcomes', () => {
    const before = graph(
      edge('checkout', 'start', 'pay', 'review'),
      edge('checkout', 'review', 'confirm', 'success'),
    );
    const after = graph(
      edge('checkout', 'start', 'pay', 'review'),
      edge('checkout', 'review', 'confirm', 'declined'),
      edge('checkout', 'review', 'confirm', 'manual-check'),
    );
    const result = compareJourneyActionSequences({
      before,
      after,
      sequences: [seq('buy', 'checkout', 'start', ['pay', 'confirm'], ['success', 'receipt'])],
    });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'outcome-changed',
        sequenceId: 'buy',
        flowId: 'checkout',
        allowedOutcomes: ['receipt', 'success'],
        beforeOutcomes: ['success'],
        afterOutcomes: ['declined', 'manual-check'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('tracks every possible destination per step so an alternate valid path prevents a false loss', () => {
    const before = graph(
      edge('checkout', 'start', 'submit', 'fast-track'),
      edge('checkout', 'start', 'submit', 'verify'),
      edge('checkout', 'fast-track', 'confirm', 'done'),
      edge('checkout', 'verify', 'confirm', 'done'),
    );
    const after = graph(
      edge('checkout', 'start', 'submit', 'fast-track'),
      edge('checkout', 'start', 'submit', 'verify'),
      edge('checkout', 'start', 'submit', 'dead-end'),
      edge('checkout', 'verify', 'confirm', 'done'),
      edge('checkout', 'verify', 'confirm', 'retry'),
    );
    const result = compareJourneyActionSequences({
      before,
      after,
      sequences: [seq('buy', 'checkout', 'start', ['submit', 'confirm'], ['done'])],
    });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('handles a changed intermediate state with the same successful result as no loss', () => {
    const before = graph(
      edge('checkout', 'start', 'continue', 'old-step'),
      edge('checkout', 'old-step', 'finish', 'done'),
    );
    const after = graph(
      edge('checkout', 'start', 'continue', 'new-step'),
      edge('checkout', 'new-step', 'finish', 'done'),
    );
    const result = compareJourneyActionSequences({
      before,
      after,
      sequences: [seq('buy', 'checkout', 'start', ['continue', 'finish'], ['done'])],
    });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('supports repeated actions, branching and reconvergence, and cycles', () => {
    const before = graph(
      // Repeated actions with branching and reconvergence.
      edge('wizard', 'step-0', 'next', 'branch-a'),
      edge('wizard', 'step-0', 'next', 'branch-b'),
      edge('wizard', 'branch-a', 'next', 'merged'),
      edge('wizard', 'branch-b', 'next', 'merged'),
      edge('wizard', 'merged', 'next', 'done'),
      // Cycle traversed by repeated retry actions before finishing.
      edge('wizard', 'idle', 'retry', 'pending'),
      edge('wizard', 'pending', 'retry', 'idle'),
      edge('wizard', 'idle', 'submit', 'complete'),
    );
    const after = graph(
      edge('wizard', 'step-0', 'next', 'branch-b'),
      edge('wizard', 'branch-b', 'next', 'merged'),
      edge('wizard', 'merged', 'next', 'done'),
      edge('wizard', 'idle', 'retry', 'pending'),
      edge('wizard', 'pending', 'retry', 'idle'),
      edge('wizard', 'idle', 'submit', 'complete'),
    );
    const result = compareJourneyActionSequences({
      before,
      after,
      sequences: [
        seq('repeat-branch', 'wizard', 'step-0', ['next', 'next', 'next'], ['done']),
        seq('cycle-retry', 'wizard', 'idle', ['retry', 'retry', 'submit'], ['complete']),
      ],
    });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps shared state names isolated across distinct flows', () => {
    const before = graph(
      edge('checkout', 'start', 'continue', 'details'),
      edge('checkout', 'details', 'submit', 'done'),
      edge('signup', 'start', 'continue', 'details'),
      edge('signup', 'details', 'submit', 'done'),
    );
    const after = graph(
      edge('checkout', 'start', 'continue', 'details'),
      edge('checkout', 'details', 'submit', 'done'),
      edge('signup', 'start', 'continue', 'details'),
    );
    const result = compareJourneyActionSequences({
      before,
      after,
      sequences: [
        seq('checkout-ok', 'checkout', 'start', ['continue', 'submit'], ['done']),
        seq('signup-broken', 'signup', 'start', ['continue', 'submit'], ['done']),
      ],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'unreachable-step',
        sequenceId: 'signup-broken',
        flowId: 'signup',
        stepIndex: 1,
        action: 'submit',
        fromStates: ['details'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps preexisting failures separate and recognizes path repairs without false regressions', () => {
    const before = graph(
      edge('checkout', 'start', 'go', 'mid'),
      // broken-still has no second step in before or after
      // broken-repaired fails before and is fixed in after
      // alt-repair succeeds before via old route, replaced by new route in after
      edge('checkout', 'start', 'old', 'mid-old'),
      edge('checkout', 'mid-old', 'finish', 'done'),
    );
    const after = graph(
      edge('checkout', 'start', 'go', 'mid'),
      edge('checkout', 'mid', 'repair', 'done'),
      edge('checkout', 'start', 'old', 'mid-new'),
      edge('checkout', 'mid-new', 'finish', 'done'),
    );
    const result = compareJourneyActionSequences({
      before,
      after,
      sequences: [
        seq('still-broken', 'checkout', 'start', ['go', 'missing'], ['done']),
        seq('repaired', 'checkout', 'start', ['go', 'repair'], ['done']),
        seq('alt-repair', 'checkout', 'start', ['old', 'finish'], ['done']),
      ],
    });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'preexisting-failure',
        sequenceId: 'repaired',
        flowId: 'checkout',
        beforeStatus: 'unreachable-step',
        afterStatus: 'succeeded',
        repaired: true,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'preexisting-failure',
        sequenceId: 'still-broken',
        flowId: 'checkout',
        beforeStatus: 'unreachable-step',
        afterStatus: 'unreachable-step',
        repaired: false,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps unknown flow and unknown start state inputs separate from failures', () => {
    const before = graph(edge('checkout', 'start', 'go', 'done'));
    const after = graph(edge('checkout', 'start', 'go', 'done'));
    const result = compareJourneyActionSequences({
      before,
      after,
      sequences: [
        seq('missing-flow', 'billing', 'start', ['go'], ['done']),
        seq('missing-start', 'checkout', 'ghost', ['go'], ['done']),
      ],
    });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'unknown-input',
        sequenceId: 'missing-flow',
        flowId: 'billing',
        startState: 'start',
        reason: 'unknown-flow',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unknown-input',
        sequenceId: 'missing-start',
        flowId: 'checkout',
        startState: 'ghost',
        reason: 'unknown-start-state',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports step 0 unreachable when a flow that succeeded before is completely removed in after', () => {
    const before = graph(edge('checkout', 'start', 'go', 'done'));
    const after = graph();
    const result = compareJourneyActionSequences({
      before,
      after,
      sequences: [seq('buy', 'checkout', 'start', ['go'], ['done'])],
    });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'unreachable-step',
        sequenceId: 'buy',
        flowId: 'checkout',
        stepIndex: 0,
        action: 'go',
        fromStates: ['start'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('returns inconclusive for incomplete graphs without reporting losses', () => {
    const valid = graph(edge('checkout', 'start', 'go', 'done'));
    const sequences = [seq('buy', 'checkout', 'start', ['go'], ['done'])];
    expect(
      compareJourneyActionSequences({
        before: { complete: false, edges: valid.edges },
        after: valid,
        sequences,
      }),
    ).toEqual({
      validatorVersion: JOURNEY_ACTION_SEQUENCE_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });
    expect(
      compareJourneyActionSequences({
        before: valid,
        after: { complete: false, edges: [] },
        sequences,
      }),
    ).toEqual({
      validatorVersion: JOURNEY_ACTION_SEQUENCE_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });
  });

  it('rejects malformed, duplicate, and oversized inputs even when graphs are incomplete', () => {
    const valid = graph(edge('checkout', 'start', 'go', 'done'));
    const validSeq = [seq('buy', 'checkout', 'start', ['go'], ['done'])];

    // Malformed label still rejected when graph is incomplete.
    expect(() =>
      compareJourneyActionSequences({
        before: { complete: false, edges: [edge('checkout', ' start', 'go', 'done')] },
        after: valid,
        sequences: validSeq,
      }),
    ).toThrow();

    // Control characters and empty arrays rejected.
    expect(() =>
      compareJourneyActionSequences({
        before: valid,
        after: valid,
        sequences: [seq('buy', 'checkout', 'start', ['go\n'], ['done'])],
      }),
    ).toThrow();
    expect(() =>
      compareJourneyActionSequences({
        before: valid,
        after: valid,
        sequences: [seq('buy', 'checkout', 'start', [], ['done'])],
      }),
    ).toThrow();
    expect(() =>
      compareJourneyActionSequences({
        before: valid,
        after: valid,
        sequences: [seq('buy', 'checkout', 'start', ['go'], [])],
      }),
    ).toThrow();

    // Duplicate sequence ID rejected.
    expect(() =>
      compareJourneyActionSequences({
        before: valid,
        after: valid,
        sequences: [
          seq('dup', 'checkout', 'start', ['go'], ['done']),
          seq('dup', 'checkout', 'start', ['go'], ['done']),
        ],
      }),
    ).toThrow();

    // Oversized edge count rejected.
    expect(() =>
      compareJourneyActionSequences({
        before: {
          complete: true,
          edges: Array.from({ length: 5_001 }, () => edge('f', 's', 'go', 'd')),
        },
        after: valid,
        sequences: validSeq,
      }),
    ).toThrow('invalid or oversized input');

    // Oversized sequence count rejected.
    expect(() =>
      compareJourneyActionSequences({
        before: valid,
        after: valid,
        sequences: Array.from({ length: 251 }, (_, i) =>
          seq(`s-${i}`, 'checkout', 'start', ['go'], ['done']),
        ),
      }),
    ).toThrow('invalid or oversized input');

    // Oversized actions and outcomes rejected.
    expect(() =>
      compareJourneyActionSequences({
        before: valid,
        after: valid,
        sequences: [
          seq(
            'long-actions',
            'checkout',
            'start',
            Array.from({ length: 65 }, () => 'go'),
            ['done'],
          ),
        ],
      }),
    ).toThrow('invalid or oversized input');
    expect(() =>
      compareJourneyActionSequences({
        before: valid,
        after: valid,
        sequences: [
          seq(
            'long-outcomes',
            'checkout',
            'start',
            ['go'],
            Array.from({ length: 65 }, (_, i) => `done-${i}`),
          ),
        ],
      }),
    ).toThrow('invalid or oversized input');
  });

  it('produces deterministic output without mutating inputs and caps evidence at model_inferred', () => {
    const before = graph(
      edge('b', 'start', 'go', 'done'),
      edge('a', 'start', 'go', 'done'),
      edge('a', 'start', 'go', 'done'),
    );
    const after = graph(edge('b', 'start', 'go', 'wrong'));
    const sequences = [
      seq('z-seq', 'b', 'start', ['go'], ['done']),
      seq('a-seq', 'a', 'start', ['go'], ['done']),
    ];
    const snapshot = structuredClone({ before, after, sequences });
    const first = compareJourneyActionSequences({ before, after, sequences });
    const second = compareJourneyActionSequences({
      before: { complete: true, edges: [...before.edges].reverse() },
      after,
      sequences: [...sequences].reverse(),
    });
    expect(first).toEqual(second);
    expect({ before, after, sequences }).toEqual(snapshot);
    expect(first.evidenceLevel).toBe('model_inferred');
    expect(first.diagnostics.every((item) => item.evidenceLevel === 'model_inferred')).toBe(true);
  });
});
