import { describe, expect, it } from 'vitest';
import {
  compareJourneyAmbiguousActions,
  type JourneyActionFlow,
} from '../src/journey-ambiguous-actions.js';

const state = (id: string, line: number) => ({
  id,
  source: { path: `journeys/${id}.tsx`, line, column: 1 },
});
const transition = (from: string, to: string, actionId: string, unconditional = true) => ({
  from,
  to,
  actionId,
  unconditional,
});
const flow = (
  states: JourneyActionFlow['states'],
  transitions: JourneyActionFlow['transitions'],
  id = 'checkout',
  complete = true,
): JourneyActionFlow => ({ id, complete, states, transitions });
const compare = (previous: JourneyActionFlow, head: JourneyActionFlow) =>
  compareJourneyAmbiguousActions({ previous: { flows: [previous] }, head: { flows: [head] } });

describe('JourneyWise ambiguous actions', () => {
  it('reports a deterministic unconditional action that now reaches multiple states with head references', () => {
    const states = [state('form', 4), state('review', 12), state('error', 20)];
    const before = flow(states, [transition('form', 'review', 'submit')]);
    const after = flow(states, [
      transition('form', 'review', 'submit'),
      transition('form', 'error', 'submit'),
    ]);
    expect(compare(before, after)).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      findings: [
        {
          code: 'action-became-ambiguous',
          flowId: 'checkout',
          sourceStateId: 'form',
          actionId: 'submit',
          destinationStateIds: ['error', 'review'],
          source: { path: 'journeys/form.tsx', line: 4, column: 1 },
          destinationSources: [
            { stateId: 'error', source: { path: 'journeys/error.tsx', line: 20, column: 1 } },
            { stateId: 'review', source: { path: 'journeys/review.tsx', line: 12, column: 1 } },
          ],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('uses distinct destinations per action and does not combine other actions or flows', () => {
    const before = flow(
      [state('form', 4), state('review', 12)],
      [transition('form', 'review', 'submit')],
    );
    const after = flow(
      [state('form', 4), state('review', 12), state('error', 20), state('other', 30)],
      [
        transition('form', 'review', 'submit'),
        transition('form', 'review', 'submit'),
        transition('form', 'error', 'cancel'),
        transition('form', 'other', 'submit', false),
      ],
    );
    expect(compare(before, after).findings).toEqual([]);
    const unrelated = flow(after.states, after.transitions, 'account');
    expect(
      compareJourneyAmbiguousActions({
        previous: { flows: [before] },
        head: { flows: [unrelated] },
      }).findings,
    ).toEqual([]);
  });

  it('is stable when flow, state and transition declarations are reordered', () => {
    const states = [state('form', 4), state('review', 12), state('error', 20)];
    const previous = flow(states, [transition('form', 'review', 'submit')]);
    const head = flow(states, [
      transition('form', 'error', 'submit'),
      transition('form', 'review', 'submit'),
    ]);
    const result = compareJourneyAmbiguousActions({
      previous: { flows: [previous] },
      head: { flows: [head] },
    });
    expect(
      compareJourneyAmbiguousActions({
        previous: { flows: [flow([...states].reverse(), [...previous.transitions].reverse())] },
        head: { flows: [flow([...states].reverse(), [...head.transitions].reverse())] },
      }),
    ).toEqual(result);
  });

  it('keeps incomplete graphs and unknown destinations inconclusive', () => {
    const states = [state('form', 4), state('review', 12), state('error', 20)];
    const previous = flow(states, [transition('form', 'review', 'submit')]);
    expect(
      compare(previous, flow(states, [transition('form', 'error', 'submit')], 'checkout', false)),
    ).toMatchObject({
      status: 'inconclusive',
      findings: [],
      diagnostics: [{ code: 'inconclusive' }],
    });
    expect(
      compare(
        previous,
        flow(states, [
          transition('form', 'review', 'submit'),
          transition('form', 'missing', 'submit'),
        ]),
      ).status,
    ).toBe('inconclusive');
  });

  it('ignores guarded alternatives while preserving their model supplied classification', () => {
    const states = [state('form', 4), state('review', 12), state('error', 20)];
    const previous = flow(states, [transition('form', 'review', 'submit')]);
    const head = flow(states, [
      transition('form', 'review', 'submit'),
      transition('form', 'error', 'submit', false),
    ]);
    expect(compare(previous, head)).toMatchObject({ status: 'complete', findings: [] });
  });
});
