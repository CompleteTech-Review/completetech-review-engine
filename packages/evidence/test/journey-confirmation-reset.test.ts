import { describe, expect, it } from 'vitest';
import {
  compareJourneyConfirmationBypass,
  type JourneyConfirmationGraph,
  type JourneyConfirmationTransition,
} from '../src/journey-confirmation-bypass.js';
import { compareJourneyConfirmationReset } from '../src/journey-confirmation-reset.js';

const rule = {
  prerequisiteAction: 'confirm',
  dependentAction: 'pay',
  invalidatingActions: ['change-address', 'select-plan'],
};
const ref = (state: string, flowId = 'checkout') => ({ flowId, state });
const edge = (
  sourceState: string,
  action: string,
  destinationState: string,
  flowId = 'checkout',
) => ({ flowId, sourceState, action, destinationState });
const graph = (edges: readonly JourneyConfirmationTransition[]): JourneyConfirmationGraph => ({
  complete: true,
  starts: [ref('start')],
  successStates: [ref('done')],
  edges,
});
const compare = (before: JourneyConfirmationGraph, after: JourneyConfirmationGraph) =>
  compareJourneyConfirmationReset({ ...rule, before, after });

const confirm = edge('start', 'confirm', 'review');
const edit = edge('review', 'change-address', 'review');
const pay = edge('review', 'pay', 'done');
const safe = graph([confirm, pay]);
const stale = graph([confirm, edit, pay]);

describe('journey confirmation reset', () => {
  it('retains distinct histories on a self-loop even when a fresh path also succeeds', () => {
    expect(compare(safe, stale)).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'stale-confirmation',
          flowId: 'checkout',
          witness: [confirm, edit, pay],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('keeps repeated invalidations stale and follows the dependent action to success', () => {
    const path = [
      confirm,
      edge('review', 'select-plan', 'changed'),
      edge('changed', 'change-address', 'ready'),
      edge('ready', 'pay', 'pending'),
      edge('pending', 'finish', 'done'),
    ];
    expect(compare(safe, graph(path)).diagnostics).toMatchObject([{ witness: path }]);
    expect(compare(graph(path), stale).diagnostics).toEqual([]);
    expect(compare(stale, safe).diagnostics).toEqual([]);
  });

  it('requires stale use before completion and keeps it even if confirmation comes too late', () => {
    const changed = [confirm, edge('review', 'change-address', 'changed')];
    const finish = edge('changed', 'finish', 'done');
    const before = graph([...changed, finish, edge('done', 'pay', 'done')]);
    expect(compare(safe, before).diagnostics).toEqual([]);
    const path = [
      ...changed,
      edge('changed', 'pay', 'pending'),
      edge('pending', 'confirm', 'done'),
    ];
    expect(compare(before, graph(path)).diagnostics).toMatchObject([{ witness: path }]);
  });

  it('refreshes a stale confirmation until the next declared invalidation', () => {
    const refreshed = [
      confirm,
      edge('review', 'select-plan', 'changed'),
      edge('changed', 'confirm', 'ready'),
    ];
    const submit = edge('ready', 'pay', 'done');
    const before = graph([...refreshed, submit]);
    expect(compare(safe, before).diagnostics).toEqual([]);
    const path = [...refreshed, edge('ready', 'change-address', 'ready'), submit];
    expect(compare(before, graph(path)).diagnostics).toMatchObject([{ witness: path }]);
  });

  it('uses only the exact caller-supplied actions and keeps flows separate', () => {
    const unrelated = graph([
      confirm,
      edge('review', 'change-address-note', 'ready'),
      edge('ready', 'pay', 'done'),
      edge('review', 'change-address', 'ready', 'profile'),
    ]);
    expect(compare(safe, unrelated).diagnostics).toEqual([]);
    expect(
      compareJourneyConfirmationReset({
        ...rule,
        invalidatingActions: ['change-address-note'],
        before: safe,
        after: unrelated,
      }).diagnostics,
    ).toHaveLength(1);
  });

  it('leaves never-confirmed journeys to the bypass comparator', () => {
    const after = graph([edge('start', 'select-plan', 'review'), pay]);
    expect(compare(safe, after).diagnostics).toEqual([]);
    expect(
      compareJourneyConfirmationBypass({ ...rule, before: safe, after }).diagnostics,
    ).toMatchObject([{ code: 'prerequisite-skipped' }]);
  });

  it('stops at cancellation even when marked successful or linked to success', () => {
    const after = {
      ...graph([confirm, edit, edge('review', 'pay', 'cancel'), edge('cancel', 'finish', 'done')]),
      successStates: [ref('cancel'), ref('done')],
      cancellationStates: [ref('cancel')],
    };
    expect(compare(safe, after).diagnostics).toEqual([]);
  });

  it('chooses a shortest witness with stable ties, ignoring duplicates and extra fields', () => {
    const edges = [
      confirm,
      pay,
      edit,
      edit,
      edge('review', 'select-plan', 'review'),
      edge('review', 'change-address', 'a'),
      edge('a', 'continue', 'review'),
    ].map((step) => ({ ...step, detail: 'ignored' }));
    const expected = compare(safe, stale);
    expect(compare(safe, graph(Object.freeze(edges)))).toEqual(expected);
    expect(compare(safe, graph(edges.toReversed()))).toEqual(expected);
  });

  it('compares each flow, start and success independently in stable order', () => {
    const other = stale.edges.map((step) => ({ ...step, flowId: 'other' }));
    const retry = edge('retry', 'confirm', 'review');
    const finish = edge('review', 'pay', 'receipt');
    const after = {
      ...graph([...other, retry, finish, ...stale.edges]),
      starts: [ref('start', 'other'), ref('start'), ref('retry')],
      successStates: [ref('receipt'), ref('done', 'other'), ref('done')],
    };
    expect(compare(stale, after).diagnostics).toMatchObject([
      { flowId: 'checkout', witness: [retry, edit, pay] },
      { flowId: 'checkout', witness: [retry, edit, finish] },
      { flowId: 'checkout', witness: [confirm, edit, finish] },
      { flowId: 'other', witness: other },
    ]);
  });

  it.each(['before', 'after'] as const)(
    'returns one inconclusive result for incomplete %s',
    (side) => {
      const input = { ...rule, before: safe, after: stale };
      expect(
        compareJourneyConfirmationReset({
          ...input,
          [side]: { ...input[side], complete: false },
        }),
      ).toMatchObject({
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
    },
  );

  it('rejects ambiguous rules, invalid labels and oversized inputs even with partial data', () => {
    const input = { ...rule, before: { ...safe, complete: false }, after: stale };
    for (const overrides of [
      { dependentAction: 'confirm' },
      { invalidatingActions: [] },
      { invalidatingActions: ['pay'] },
      { invalidatingActions: ['confirm'] },
      { invalidatingActions: [' change'] },
      { invalidatingActions: Array.from({ length: 65 }, (_, i) => String(i)) },
      { after: graph([edge('a', 'x\ny', 'b')]) },
      { after: graph(Array(5_001).fill(edit)) },
      { after: { ...safe, starts: [ref('start'), ref('start')] } },
      { after: { ...safe, successStates: [ref('x'.repeat(129))] } },
    ]) {
      expect(() => compareJourneyConfirmationReset({ ...input, ...overrides })).toThrow();
    }
  });

  it('discards partial findings if traversal exceeds its budget', () => {
    const starts = Array.from({ length: 500 }, (_, i) => ref(String(i)));
    const after = {
      ...graph([
        ...starts.map(({ state }) => edge(state, 'confirm', 'review')),
        edit,
        pay,
        ...starts.map(({ state }) => edge('review', 'back', state)),
      ]),
      starts,
    };
    expect(compare(safe, after)).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });
  });
});
