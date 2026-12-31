import { describe, expect, it } from 'vitest';
import { analyzeI18nextNestingDepth } from '../src/i18next-nesting-depth.js';

const key = (locale: string, namespace: string, path: string[]) => ({
  locale,
  namespace,
  keyPath: path,
});
const edge = (from: ReturnType<typeof key>, to: ReturnType<typeof key>) => ({ from, to });
const snapshot = (
  keys: ReturnType<typeof key>[],
  edges: Array<ReturnType<typeof edge> | { from: ReturnType<typeof key>; kind: 'dynamic' }>,
  complete = true,
) => ({ keys, edges, complete });

describe('offline i18next nesting depth analysis', () => {
  it('reports a deterministic longest witness only when a retained root newly exceeds the limit', () => {
    const a = key('en', 'common', ['a']);
    const b = key('en', 'common', ['b']);
    const c = key('en', 'common', ['c']);
    const d = key('en', 'common', ['d']);
    const keys = [a, b, c, d];
    const result = analyzeI18nextNestingDepth({
      before: snapshot(keys, [edge(a, b), edge(b, c)]),
      after: snapshot(keys, [edge(a, b), edge(b, c), edge(c, d)]),
      maxDepth: 2,
    });
    expect(result.findings).toEqual([{ root: a, depth: 3, witness: [a, b, c, d] }]);
    expect(result.evidenceLevel).toBe('static_tool');
  });

  it('treats equality as within limit and chooses a deeper alternative over a shorter route', () => {
    const a = key('en', 'common', ['a']);
    const b = key('en', 'common', ['b']);
    const c = key('en', 'common', ['c']);
    const d = key('en', 'common', ['d']);
    const keys = [a, b, c, d];
    const before = snapshot(keys, []);
    const after = snapshot(keys, [edge(a, d), edge(a, b), edge(b, c), edge(c, d)]);
    expect(analyzeI18nextNestingDepth({ before, after, maxDepth: 3 }).findings).toEqual([]);
    expect(analyzeI18nextNestingDepth({ before, after, maxDepth: 2 }).findings[0]).toEqual({
      root: a,
      depth: 3,
      witness: [a, b, c, d],
    });
  });

  it('keeps shared subgraphs and locales independent', () => {
    const root = key('en', 'common', ['root']);
    const left = key('en', 'common', ['left']);
    const right = key('en', 'common', ['right']);
    const leaf = key('en', 'common', ['leaf']);
    const otherLocale = key('fr', 'common', ['root']);
    const keys = [root, left, right, leaf, otherLocale];
    const before = snapshot(keys, []);
    const after = snapshot(keys, [
      edge(root, left),
      edge(root, right),
      edge(left, leaf),
      edge(right, leaf),
    ]);
    expect(analyzeI18nextNestingDepth({ before, after, maxDepth: 1 }).findings).toEqual([
      { root, depth: 2, witness: [root, left, leaf] },
    ]);
  });

  it('preserves segments containing dots and marks only roots reaching uncertain edges or cycles', () => {
    const a = key('en', 'common', ['a.b']);
    const dynamic = key('en', 'common', ['dynamic']);
    const x = key('en', 'common', ['x']);
    const y = key('en', 'common', ['y']);
    const safe = key('en', 'common', ['safe']);
    const keys = [a, dynamic, x, y, safe];
    const before = snapshot(keys, []);
    const after = snapshot(keys, [
      { from: a, kind: 'dynamic' },
      edge(x, y),
      edge(y, x),
      edge(safe, a),
    ]);
    const result = analyzeI18nextNestingDepth({ before, after, maxDepth: 0 });
    expect(result.uncertainRoots).toEqual([
      { root: a, reasons: ['dynamic-reference'] },
      { root: safe, reasons: ['dynamic-reference'] },
      { root: x, reasons: ['cycle'] },
      { root: y, reasons: ['cycle'] },
    ]);
  });

  it('marks missing targets uncertain and handles large linear inputs iteratively', () => {
    const a = key('en', 'common', ['a']);
    const missing = key('en', 'common', ['missing']);
    const before = snapshot([a], []);
    const after = snapshot([a], [edge(a, missing)]);
    expect(analyzeI18nextNestingDepth({ before, after, maxDepth: 0 }).uncertainRoots).toEqual([
      { root: a, reasons: ['unresolved-target'] },
    ]);

    const keys = Array.from({ length: 8_000 }, (_, i) => key('en', 'linear', [`k${i}`]));
    const edges = keys.slice(1).map((to, i) => edge(keys[i]!, to));
    expect(() =>
      analyzeI18nextNestingDepth({
        before: snapshot(keys, []),
        after: snapshot(keys, edges),
        maxDepth: 7_998,
      }),
    ).not.toThrow();
  });
});
