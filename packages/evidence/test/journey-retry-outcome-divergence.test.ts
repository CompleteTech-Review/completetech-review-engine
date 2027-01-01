import { describe, expect, it } from 'vitest';
import {
  compareJourneyRetryOutcomeDivergence,
  type JourneyRetryFlow,
} from '../src/journey-retry-outcome-divergence.js';
import type { JourneyTransition } from '../src/journey-transition-loss.js';

const edge = (
  sourceState: string,
  action: string,
  destinationState: string,
  flowId = 'checkout',
): JourneyTransition => ({ flowId, sourceState, action, destinationState });
const scenario = (overrides: Partial<JourneyRetryFlow> = {}): JourneyRetryFlow => ({
  id: 'retry-checkout',
  flowId: 'checkout',
  startState: 'start',
  action: 'submit',
  retryAction: 'retry',
  maxRetries: 2,
  continuationActions: ['finish'],
  terminalStateIds: ['paid', 'declined'],
  ...overrides,
});
const compare = (edges: JourneyTransition[], flows = [scenario()], complete = true) =>
  compareJourneyRetryOutcomeDivergence({ graph: { complete, edges }, flows });

describe('journey retry outcome divergence', () => {
  it('reports newly reachable outcomes with deterministic witnesses across multiple retry destinations', () => {
    const result = compare([
      edge('start', 'submit', 'pending'),
      edge('pending', 'finish', 'paid'),
      edge('pending', 'retry', 'retry-a'),
      edge('pending', 'retry', 'retry-b'),
      edge('retry-a', 'finish', 'paid'),
      edge('retry-b', 'finish', 'declined'),
    ]);
    expect(result.findings).toEqual([
      {
        flowId: 'checkout',
        scenarioId: 'retry-checkout',
        outcomeStateId: 'declined',
        witness: {
          actions: ['submit', 'retry', 'finish'],
          states: ['start', 'pending', 'retry-b', 'declined'],
        },
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(
      compare([
        edge('start', 'submit', 'pending'),
        edge('pending', 'finish', 'paid'),
        edge('pending', 'retry', 'retry-b'),
        edge('pending', 'retry', 'retry-a'),
        edge('retry-b', 'finish', 'declined'),
        edge('retry-a', 'finish', 'paid'),
      ]),
    ).toEqual(result);
  });

  it('does not report a terminal outcome already reachable after the original attempt', () => {
    expect(
      compare([
        edge('start', 'submit', 'pending'),
        edge('pending', 'finish', 'paid'),
        edge('pending', 'finish', 'declined'),
        edge('pending', 'retry', 'again'),
        edge('again', 'finish', 'declined'),
      ]).findings,
    ).toEqual([]);
  });

  it('keeps identical state names isolated by flow identity', () => {
    const flows = [
      scenario(),
      scenario({ id: 'other-flow', flowId: 'other', terminalStateIds: ['declined'] }),
    ];
    expect(
      compare(
        [
          edge('start', 'submit', 'pending'),
          edge('pending', 'finish', 'paid'),
          edge('pending', 'retry', 'again'),
          edge('again', 'finish', 'declined'),
          edge('start', 'submit', 'pending', 'other'),
          edge('pending', 'finish', 'declined', 'other'),
        ],
        flows,
      ).findings.map(({ flowId, scenarioId }) => [flowId, scenarioId]),
    ).toEqual([['checkout', 'retry-checkout']]);
  });

  it('handles cycles and harmless intermediate state changes without claiming divergence', () => {
    expect(
      compare([
        edge('start', 'submit', 'pending'),
        edge('pending', 'finish', 'paid'),
        edge('pending', 'retry', 'loop-a'),
        edge('loop-a', 'retry', 'loop-b'),
        edge('loop-b', 'retry', 'loop-a'),
        edge('loop-a', 'finish', 'paid'),
        edge('loop-b', 'finish', 'paid'),
      ]).findings,
    ).toEqual([]);
  });

  it('leaves incomplete graphs inconclusive', () => {
    expect(compare([edge('start', 'submit', 'pending')], [scenario()], false)).toMatchObject({
      status: 'inconclusive',
      findings: [],
    });
  });
});
