import { describe, expect, it } from 'vitest';
import {
  compareI18nextExpansionBudget as compare,
  type I18nextExpansionEdge,
  type I18nextExpansionKey,
} from '../src/i18next-expansion-budget.js';

const key = (path: string, locale = 'en', namespace = 'common'): I18nextExpansionKey => ({
  locale,
  namespace,
  keyPath: [path],
});
const edge = (from: I18nextExpansionKey, to: I18nextExpansionKey): I18nextExpansionEdge => ({
  from,
  to,
});
const revision = (
  keys: I18nextExpansionKey[],
  edges: I18nextExpansionEdge[],
  requested: I18nextExpansionKey[] = [keys[0]!],
) => ({ keys, edges, requested });
const evaluate = (base: ReturnType<typeof revision>, head = base, budget = 10) =>
  compare({ base, head, budget });

describe('i18next nested expansion budget', () => {
  it('counts both sides of a diamond and repeated references as separate occurrences', () => {
    const a = key('a'),
      b = key('b'),
      c = key('c'),
      d = key('d');
    const result = evaluate(
      revision([a, b, c, d], [edge(a, b), edge(a, c), edge(b, d), edge(c, d)]),
    );
    expect(result.head[0]?.total).toBe(4);
    const repeated = evaluate(revision([a, b], [edge(a, b), edge(a, b)]));
    expect(repeated.head[0]?.total).toBe(2);
  });

  it('handles a wide shallow graph and retains locale and namespace identity', () => {
    const root = key('root', 'en', 'screen');
    const leaves = Array.from({ length: 150 }, (_, i) =>
      key(`leaf-${i}`, i % 2 ? 'fr' : 'en', 'copy'),
    );
    const result = evaluate(
      revision(
        [root, ...leaves],
        leaves.map((leaf) => edge(root, leaf)),
      ),
      undefined,
      149,
    );
    expect(result.head[0]?.total).toBe(150);
    expect(result.head[0]?.status).toBe('estimated');
  });

  it('handles a deep valid chain in both estimation and crossing path reporting', () => {
    const chain = Array.from({ length: 4_000 }, (_, i) => key(`deep-${i}`));
    const result = compare({
      base: revision(chain, []),
      head: revision(
        chain,
        chain.slice(1).map((item, i) => edge(chain[i]!, item)),
      ),
      budget: 3_000,
    });
    expect(result.base[0]?.total).toBe(0);
    expect(result.head[0]?.total).toBe(3_001);
    expect(result.newlyExceeded[0]?.path).toHaveLength(4_000);
  });

  it('does not cross an exact threshold, and reports a deterministic path on a new crossing', () => {
    const a = key('a'),
      b = key('b'),
      c = key('c');
    const base = revision([a, b, c], [edge(a, b)]);
    const head = revision([a, b, c], [edge(a, b), edge(a, c)]);
    expect(evaluate(base, base, 1).head[0]?.total).toBe(1);
    const result = evaluate(base, head, 1);
    expect(result.newlyExceeded).toEqual([{ key: a, before: 1, after: 2, path: [a, c] }]);
  });

  it('saturates totals above budget and reports cycles as uncertain', () => {
    const a = key('a'),
      b = key('b');
    const result = evaluate(revision([a, b], [edge(a, b), edge(b, a)]), undefined, 2);
    expect(result.head[0]).toMatchObject({
      status: 'uncertain',
      total: null,
      uncertainty: ['cycle'],
    });
    const chain = [a, b, key('c'), key('d')];
    expect(
      evaluate(
        revision(
          chain,
          chain.slice(1).map((item, i) => edge(chain[i]!, item)),
        ),
        undefined,
        1,
      ).head[0]?.total,
    ).toBe(2);
  });

  it('marks dynamic references and unresolved targets uncertain for reachable roots', () => {
    const a = key('a'),
      b = key('b'),
      absent = key('missing');
    const dynamic = revision([a], [{ from: a, kind: 'dynamic' }]);
    expect(evaluate(dynamic).head[0]?.uncertainty).toEqual(['dynamic-reference']);
    expect(evaluate(revision([a, b], [edge(a, absent)])).head[0]?.uncertainty).toEqual([
      'unresolved-target',
    ]);
  });

  it('rejects duplicate requested keys and invalid budgets', () => {
    const a = key('a');
    expect(() => evaluate({ keys: [a], edges: [], requested: [a, a] })).toThrow('invalid input');
    expect(() => compare({ base: revision([a], []), head: revision([a], []), budget: -1 })).toThrow(
      'invalid input',
    );
  });
});
