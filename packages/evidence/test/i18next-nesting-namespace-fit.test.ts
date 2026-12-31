import { describe, expect, it } from 'vitest';
import { compareI18nextNestingNamespaceFit as compare } from '../src/i18next-nesting-namespace-fit.js';

const key = (locale: string, namespace: string, ...keyPath: string[]) => ({
  locale,
  namespace,
  keyPath,
});
const ns = (locale: string, namespace: string, keys: string[][], complete = true) => ({
  locale,
  namespace,
  keys,
  complete,
});
const edge = (
  from: ReturnType<typeof key>,
  target: ReturnType<typeof key>,
  namespaceLookupOrder: string[],
) => ({ from, target, namespaceLookupOrder });
const base = {
  sourceLocale: 'en',
  translatedLocale: 'fr',
  sourceInventoryComplete: true,
  translatedInventoryComplete: true,
};

const source = () => [ns('en', 'screen', [['heading']]), ns('en', 'billing', [['title']])];

describe('i18next nested reference namespace fit', () => {
  it('respects explicit namespace overrides and ignores same-name keys outside candidates', () => {
    const from = key('en', 'screen', 'heading');
    const target = key('en', 'billing', 'title');
    const result = compare({
      ...base,
      sourceNamespaces: source(),
      translatedNamespaces: [ns('fr', 'billing', [['title']]), ns('fr', 'common', [['title']])],
      edges: [edge(from, target, ['billing'])],
    });
    expect(result.checks).toEqual([{ from, target, status: 'unchanged' }]);
    expect(result.evidenceLevel).toBe('static_tool');
  });

  it('distinguishes an earlier namespace shadowing the intended same-name target', () => {
    const from = key('en', 'screen', 'heading');
    const target = key('en', 'billing', 'title');
    const result = compare({
      ...base,
      sourceNamespaces: source(),
      translatedNamespaces: [ns('fr', 'billing', [['title']]), ns('fr', 'common', [['title']])],
      edges: [edge(from, target, ['common', 'billing'])],
    });
    expect(result.checks).toEqual([
      { from, target, status: 'shadowed-target', resolvedNamespace: 'common' },
    ]);
  });

  it('reports a missing target when every declared candidate is complete', () => {
    const from = key('en', 'screen', 'heading');
    const target = key('en', 'billing', 'title');
    const result = compare({
      ...base,
      sourceNamespaces: source(),
      translatedNamespaces: [ns('fr', 'billing', [['other']]), ns('fr', 'common', [['else']])],
      edges: [edge(from, target, ['common', 'billing'])],
    });
    expect(result.checks).toEqual([{ from, target, status: 'missing-target' }]);
  });

  it('keeps dynamic keys and incomplete inventories inconclusive', () => {
    const from = key('en', 'screen', 'heading');
    const target = key('en', 'billing', 'title');
    const result = compare({
      ...base,
      translatedInventoryComplete: false,
      sourceNamespaces: source(),
      translatedNamespaces: [ns('fr', 'billing', [['title']], false)],
      edges: [{ from, kind: 'dynamic' }, edge(from, target, ['common', 'billing'])],
    });
    expect(result.status).toBe('inconclusive');
    expect(result.checks.map(({ status }) => status)).toEqual(['inconclusive', 'inconclusive']);
  });

  it('does not let another locale satisfy a lookup and ignores input ordering', () => {
    const one = key('en', 'screen', 'one');
    const two = key('en', 'screen', 'two');
    const oneTarget = key('en', 'copy', 'one');
    const twoTarget = key('en', 'copy', 'two');
    const input = {
      ...base,
      sourceNamespaces: [
        ns('en', 'screen', [['one'], ['two']]),
        ns('en', 'copy', [['one'], ['two']]),
      ],
      translatedNamespaces: [ns('fr', 'copy', [['one']]), ns('de', 'copy', [['two']])],
      edges: [edge(one, oneTarget, ['copy']), edge(two, twoTarget, ['copy'])],
    };
    const result = compare(input);
    expect(result.checks).toEqual([
      { from: one, target: oneTarget, status: 'unchanged' },
      { from: two, target: twoTarget, status: 'missing-target' },
    ]);
    expect(
      compare({
        ...input,
        sourceNamespaces: [...input.sourceNamespaces].reverse(),
        translatedNamespaces: [...input.translatedNamespaces].reverse(),
        edges: [...input.edges].reverse(),
      }),
    ).toEqual(result);
  });

  it('rejects duplicate namespace, key, and edge declarations', () => {
    const from = key('en', 'screen', 'heading');
    const target = key('en', 'billing', 'title');
    const sourceNamespaces = source();
    const translatedNamespaces = [ns('fr', 'billing', [['title']])];
    const one = edge(from, target, ['billing']);
    expect(() =>
      compare({
        ...base,
        sourceNamespaces: [...sourceNamespaces, sourceNamespaces[0]!],
        translatedNamespaces,
        edges: [one],
      }),
    ).toThrow();
    expect(() =>
      compare({
        ...base,
        sourceNamespaces: [ns('en', 'screen', [['heading'], ['heading']]), sourceNamespaces[1]!],
        translatedNamespaces,
        edges: [one],
      }),
    ).toThrow();
    expect(() =>
      compare({ ...base, sourceNamespaces, translatedNamespaces, edges: [one, one] }),
    ).toThrow();
  });
});
