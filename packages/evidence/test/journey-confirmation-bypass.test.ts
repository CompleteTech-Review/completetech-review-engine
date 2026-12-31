import { describe, expect, it } from 'vitest';
import { compareJourneyConfirmationBypass } from '../src/journey-confirmation-bypass.js';

const edge = (flowId: string, sourceState: string, action: string, destinationState: string) => ({
  flowId,
  sourceState,
  action,
  destinationState,
});
const graph = (
  edges: ReturnType<typeof edge>[],
  starts: string[],
  successes: string[],
  complete = true,
) => ({
  complete,
  starts: starts.map((state) => ({ flowId: 'f', state })),
  successStates: successes.map((state) => ({ flowId: 'f', state })),
  edges,
});
const compare = (before: unknown, after: unknown) =>
  compareJourneyConfirmationBypass({
    prerequisiteAction: 'confirm-details',
    dependentAction: 'submit-payment',
    before: before as never,
    after: after as never,
  });

describe('journey confirmation bypass', () => {
  it('reports a newly reachable reverse-order successful path with deterministic witness steps', () => {
    const safe = graph(
      [edge('f', 's', 'confirm-details', 'c'), edge('f', 'c', 'submit-payment', 'ok')],
      ['s'],
      ['ok'],
    );
    const bypass = graph(
      [
        edge('f', 's', 'submit-payment', 'p'),
        edge('f', 'p', 'confirm-details', 'c'),
        edge('f', 'c', 'finish', 'ok'),
      ],
      ['s'],
      ['ok'],
    );
    const result = compare(safe, bypass);
    expect(result.diagnostics).toEqual([
      {
        code: 'confirmation-order-bypass',
        flowId: 'f',
        witness: [
          edge('f', 's', 'submit-payment', 'p'),
          edge('f', 'p', 'confirm-details', 'c'),
          edge('f', 'c', 'finish', 'ok'),
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('flags an alternate bypass when a correct successful path also exists', () => {
    const before = graph(
      [edge('f', 's', 'confirm-details', 'c'), edge('f', 'c', 'submit-payment', 'ok')],
      ['s'],
      ['ok'],
    );
    const after = graph(
      [
        ...before.edges,
        edge('f', 's', 'submit-payment', 'p'),
        edge('f', 'p', 'confirm-details', 'd'),
        edge('f', 'd', 'finish', 'bad'),
      ],
      ['s'],
      ['ok', 'bad'],
    );
    expect(compare(before, after).diagnostics).toHaveLength(1);
  });

  it('reports a new bypass success state in a flow that already has a bypass', () => {
    const before = graph(
      [
        edge('f', 's', 'submit-payment', 'p'),
        edge('f', 'p', 'confirm-details', 'c'),
        edge('f', 'c', 'finish', 'ok'),
      ],
      ['s'],
      ['ok'],
    );
    const after = graph(
      [
        ...before.edges,
        edge('f', 's', 'submit-payment', 'p2'),
        edge('f', 'p2', 'confirm-details', 'c2'),
        edge('f', 'c2', 'finish', 'ok2'),
      ],
      ['s'],
      ['ok', 'ok2'],
    );

    expect(compare(before, after).diagnostics).toEqual([
      expect.objectContaining({
        code: 'confirmation-order-bypass',
        witness: [
          edge('f', 's', 'submit-payment', 'p2'),
          edge('f', 'p2', 'confirm-details', 'c2'),
          edge('f', 'c2', 'finish', 'ok2'),
        ],
      }),
    ]);
  });

  it('reports a new bypass from a start that already shares a bypassed flow', () => {
    const before = graph(
      [
        edge('f', 's1', 'submit-payment', 'p1'),
        edge('f', 'p1', 'confirm-details', 'c1'),
        edge('f', 'c1', 'finish', 'ok'),
      ],
      ['s1'],
      ['ok'],
    );
    const after = graph(
      [
        ...before.edges,
        edge('f', 's2', 'submit-payment', 'p2'),
        edge('f', 'p2', 'confirm-details', 'c2'),
        edge('f', 'c2', 'finish', 'ok'),
      ],
      ['s1', 's2'],
      ['ok'],
    );

    expect(compare(before, after).diagnostics).toEqual([
      expect.objectContaining({
        code: 'confirmation-order-bypass',
        witness: [
          edge('f', 's2', 'submit-payment', 'p2'),
          edge('f', 'p2', 'confirm-details', 'c2'),
          edge('f', 'c2', 'finish', 'ok'),
        ],
      }),
    ]);
  });

  it('distinguishes a skipped prerequisite from a reversed pair', () => {
    const before = graph([], ['s'], ['ok']);
    const after = graph([edge('f', 's', 'submit-payment', 'ok')], ['s'], ['ok']);
    expect(compare(before, after).diagnostics[0]).toMatchObject({ code: 'prerequisite-skipped' });
  });

  it('checks each start independently and ignores cancellation-only routes', () => {
    const before = graph([], ['s1', 's2'], ['ok']);
    const after = {
      ...graph(
        [
          edge('f', 's1', 'submit-payment', 'cancel'),
          edge('f', 'cancel', 'confirm-details', 'c'),
          edge('f', 's2', 'submit-payment', 'p'),
          edge('f', 'p', 'confirm-details', 'c'),
          edge('f', 'c', 'finish', 'ok'),
        ],
        ['s1', 's2'],
        ['ok'],
      ),
      cancellationStates: [{ flowId: 'f', state: 'cancel' }],
    };
    expect(compare(before, after).diagnostics).toEqual([
      expect.objectContaining({ code: 'confirmation-order-bypass' }),
    ]);
  });

  it('handles cycles and repeated actions without looping or losing first-satisfaction order', () => {
    const before = graph([], ['s'], ['ok']);
    const after = graph(
      [
        edge('f', 's', 'browse', 's'),
        edge('f', 's', 'submit-payment', 'p'),
        edge('f', 'p', 'submit-payment', 'p'),
        edge('f', 'p', 'confirm-details', 'c'),
        edge('f', 'c', 'finish', 'ok'),
      ],
      ['s'],
      ['ok'],
    );
    expect(compare(before, after).diagnostics[0]).toMatchObject({
      code: 'confirmation-order-bypass',
    });
  });

  it('returns inconclusive for incomplete transitions and validates both sides', () => {
    const partial = graph([], ['s'], ['ok'], false);
    expect(compare(graph([], ['s'], ['ok']), partial)).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
    expect(() =>
      compare(partial, {
        complete: true,
        starts: [],
        successStates: [],
        edges: [{ ...edge('f', 's', ' ', 'x') }],
      }),
    ).toThrow();
  });
});
