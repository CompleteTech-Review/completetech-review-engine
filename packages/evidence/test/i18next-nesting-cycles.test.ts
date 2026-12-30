import { describe, expect, it } from 'vitest';
import { analyzeI18nextNestingCycles } from '../src/i18next-nesting-cycles.js';

const key = (locale: string, namespace: string, path: string[]) => ({
  locale,
  namespace,
  keyPath: path,
});
const edge = (from: ReturnType<typeof key>, to: ReturnType<typeof key>) => ({ from, to });

describe('offline i18next nesting cycle analysis', () => {
  it('finds cross-namespace cycles with a deterministic identity witness', () => {
    const a = key('en', 'common', ['a']);
    const b = key('en', 'other', ['b']);
    expect(
      analyzeI18nextNestingCycles({ keys: [a, b], edges: [edge(a, b), edge(b, a)], complete: true })
        .cycles,
    ).toEqual([{ keys: [a, b], witness: [a, b, a] }]);
  });

  it('does not report a diamond as a cycle and treats self references as cycles', () => {
    const a = key('en', 'common', ['a']);
    const b = key('en', 'common', ['b']);
    const c = key('en', 'common', ['c']);
    const d = key('en', 'common', ['d']);
    expect(
      analyzeI18nextNestingCycles({
        keys: [a, b, c, d],
        edges: [edge(a, b), edge(a, c), edge(b, d), edge(c, d)],
        complete: true,
      }).cycles,
    ).toEqual([]);
    expect(
      analyzeI18nextNestingCycles({ keys: [a], edges: [edge(a, a)], complete: true }).cycles,
    ).toEqual([{ keys: [a], witness: [a, a] }]);
  });

  it('keeps equal key paths in different locales distinct', () => {
    const en = key('en', 'common', ['same']);
    const fr = key('fr', 'common', ['same']);
    expect(
      analyzeI18nextNestingCycles({ keys: [en, fr], edges: [edge(en, fr)], complete: true }).cycles,
    ).toEqual([]);
  });

  it('is invariant under inventory and edge permutations', () => {
    const a = key('en', 'common', ['a']);
    const b = key('en', 'common', ['b']);
    const c = key('en', 'common', ['c']);
    const input = {
      keys: [a, b, c],
      edges: [edge(a, c), edge(a, b), edge(b, a), edge(c, a)],
      complete: true,
    };
    expect(analyzeI18nextNestingCycles(input)).toEqual(
      analyzeI18nextNestingCycles({
        ...input,
        keys: [...input.keys].reverse(),
        edges: [...input.edges].reverse(),
      }),
    );
  });

  it('marks dynamic references and incomplete inventories uncertain', () => {
    const a = key('en', 'common', ['a']);
    const result = analyzeI18nextNestingCycles({
      keys: [a],
      edges: [{ from: a, kind: 'dynamic' }],
      complete: false,
    });
    expect(result.status).toBe('uncertain');
    expect(result.uncertainty).toEqual(['dynamic-reference', 'incomplete-inventory']);
    expect(result.cycles).toEqual([]);
  });

  it('skips static and dynamic edges from keys missing in a partial inventory', () => {
    const present = key('en', 'common', ['present']);
    const absent = key('en', 'common', ['absent']);
    const result = analyzeI18nextNestingCycles({
      keys: [present],
      edges: [edge(absent, present), { from: absent, kind: 'dynamic' }],
      complete: false,
    });
    expect(result.status).toBe('uncertain');
    expect(result.uncertainty).toEqual(['incomplete-inventory']);
    expect(result.cycles).toEqual([]);
    expect(() =>
      analyzeI18nextNestingCycles({
        keys: [present],
        edges: [edge(absent, present)],
        complete: true,
      }),
    ).toThrow('invalid input');
  });

  it('rejects a graph over the documented node limit', () => {
    const keys = Array.from({ length: 20_001 }, (_, i) => key('en', 'common', [`k${i}`]));
    expect(() => analyzeI18nextNestingCycles({ keys, edges: [], complete: true })).toThrow(
      'resource limit',
    );
  });
});
