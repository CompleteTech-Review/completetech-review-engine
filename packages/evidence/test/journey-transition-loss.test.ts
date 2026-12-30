import { describe, expect, it } from 'vitest';
import { compareJourneyTransitionLoss } from '../src/journey-transition-loss.js';

const edge = (flowId: string, sourceState: string, action: string, destinationState: string) => ({
  flowId,
  sourceState,
  action,
  destinationState,
});
const graph = (...edges: ReturnType<typeof edge>[]) => ({ complete: true, edges });
const compare = (before: unknown, after: unknown) =>
  compareJourneyTransitionLoss({ before: before as never, after: after as never });

describe('journey transition loss', () => {
  it('compares by flow identity when flows share state labels', () => {
    const result = compare(
      graph(
        edge('checkout', 'start', 'continue', 'details'),
        edge('signup', 'start', 'continue', 'email'),
      ),
      graph(edge('checkout', 'start', 'continue', 'details')),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'removed-transition',
        ...edge('signup', 'start', 'continue', 'email'),
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports a removed direct action even when another route reaches its destination', () => {
    const result = compare(
      graph(
        edge('checkout', 'start', 'skip', 'payment'),
        edge('checkout', 'start', 'details', 'details'),
        edge('checkout', 'details', 'continue', 'payment'),
      ),
      graph(
        edge('checkout', 'start', 'details', 'details'),
        edge('checkout', 'details', 'continue', 'payment'),
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'removed-transition',
        ...edge('checkout', 'start', 'skip', 'payment'),
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('distinguishes a unique action destination change', () => {
    expect(
      compare(graph(edge('f', 's', 'open', 'old')), graph(edge('f', 's', 'open', 'new')))
        .diagnostics,
    ).toEqual([
      {
        code: 'changed-destination',
        flowId: 'f',
        sourceState: 's',
        action: 'open',
        beforeDestination: 'old',
        afterDestination: 'new',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps nondeterministic destination alternatives explicit', () => {
    const result = compare(
      graph(edge('f', 's', 'submit', 'ok'), edge('f', 's', 'submit', 'retry')),
      graph(edge('f', 's', 'submit', 'ok'), edge('f', 's', 'submit', 'review')),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'removed-alternative',
        ...edge('f', 's', 'submit', 'retry'),
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not guess that a renamed state is the same state, and ignores added actions', () => {
    const result = compare(
      graph(edge('f', 'old-state', 'continue', 'done')),
      graph(edge('f', 'new-state', 'continue', 'done'), edge('f', 'old-state', 'help', 'help')),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'removed-transition',
        ...edge('f', 'old-state', 'continue', 'done'),
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores edge ordering and duplicate records', () => {
    const a = edge('f', 's', 'go', 'd');
    expect(compare(graph(a, a), graph(a)).diagnostics).toEqual([]);
    expect(
      compare(graph(a, edge('f', 'x', 'go', 'y')), graph(edge('f', 'x', 'go', 'y'), a)).diagnostics,
    ).toEqual([]);
  });

  it('marks partial graphs inconclusive without reporting losses', () => {
    expect(compare(graph(edge('f', 's', 'go', 'd')), { complete: false, edges: [] })).toMatchObject(
      {
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
        evidenceLevel: 'model_inferred',
      },
    );
  });

  it('rejects malformed, duplicate-free over-limit, and oversized inputs with bounded errors', () => {
    const valid = graph(edge('f', 's', 'go', 'd'));
    expect(() =>
      compare(
        valid,
        graph(edge('f', 's', 'go', 'd'), { ...edge('f', 's', 'go', 'd'), action: ' ' }),
      ),
    ).toThrow();
    expect(() =>
      compare(valid, {
        complete: true,
        edges: Array.from({ length: 5001 }, () => edge('f', 's', 'go', 'd')),
      }),
    ).toThrow('invalid or oversized input');
  });

  it('is deterministic, does not mutate inputs, and caps all evidence at model_inferred', () => {
    const before = graph(edge('z', 's', 'go', 'gone'), edge('a', 's', 'go', 'lost'));
    const after = graph(edge('z', 's', 'go', 'stay'));
    const snapshot = structuredClone({ before, after });
    const result = compare(before, after);
    expect(result).toEqual(compare(before, after));
    expect({ before, after }).toEqual(snapshot);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.diagnostics.every((item) => item.evidenceLevel === 'model_inferred')).toBe(true);
  });
});
