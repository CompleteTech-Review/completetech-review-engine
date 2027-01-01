import { describe, expect, it } from 'vitest';
import * as evidencePublic from '../src/index.js';
import {
  I18NEXT_NESTING_CYCLE_LIMITS,
  type I18nextResourceKey,
} from '../src/i18next-nesting-cycles.js';
import {
  I18NEXT_UNUSED_RESOURCE_ISLANDS_LIMITS,
  I18NEXT_UNUSED_RESOURCE_ISLANDS_VERSION,
  analyzeI18nextUnusedResourceIslands,
  type I18nextResourceGraphSnapshot,
} from '../src/i18next-unused-resource-islands.js';

const key = (locale: string, namespace: string, keyPath: string[]): I18nextResourceKey => ({
  locale,
  namespace,
  keyPath,
});

const edge = (from: I18nextResourceKey, to: I18nextResourceKey) => ({ from, to });

const root = (target: I18nextResourceKey) => ({ key: target });

const snapshot = (
  keys: I18nextResourceKey[],
  edges: I18nextResourceGraphSnapshot['edges'],
  roots: I18nextResourceGraphSnapshot['roots'],
  overrides: Partial<
    Pick<I18nextResourceGraphSnapshot, 'complete' | 'usesFallbackResolution'>
  > = {},
): I18nextResourceGraphSnapshot => ({
  keys,
  edges,
  roots,
  complete: true,
  ...overrides,
});

describe('offline i18next unused resource island analysis', () => {
  it('stays package-private and reuses i18next-nesting-cycles limits', () => {
    expect('analyzeI18nextUnusedResourceIslands' in evidencePublic).toBe(false);
    expect(I18NEXT_UNUSED_RESOURCE_ISLANDS_LIMITS).toBe(I18NEXT_NESTING_CYCLE_LIMITS);
  });

  it('reports a cycle whose sole inbound reference was removed with a prior root witness', () => {
    const entry = key('en', 'common', ['entry']);
    const a = key('en', 'common', ['cycle', 'a']);
    const b = key('en', 'common', ['cycle', 'b']);

    const result = analyzeI18nextUnusedResourceIslands({
      before: snapshot([entry, a, b], [edge(entry, a), edge(a, b), edge(b, a)], [root(entry)]),
      after: snapshot([entry, a, b], [edge(a, b), edge(b, a)], [root(entry)]),
    });

    expect(result).toEqual({
      validatorVersion: I18NEXT_UNUSED_RESOURCE_ISLANDS_VERSION,
      evidenceLevel: 'static_tool',
      status: 'checked',
      uncertainty: [],
      islands: [{ keys: [a, b], priorRootWitness: [entry, a] }],
      automaticDeletionAllowed: false,
    });
  });

  it('does not report a cycle when an alternate path still reaches it', () => {
    const r1 = key('en', 'common', ['r1']);
    const r2 = key('en', 'common', ['r2']);
    const a = key('en', 'common', ['a']);
    const b = key('en', 'common', ['b']);

    const result = analyzeI18nextUnusedResourceIslands({
      before: snapshot(
        [r1, r2, a, b],
        [edge(r1, a), edge(r2, b), edge(a, b), edge(b, a)],
        [root(r1), root(r2)],
      ),
      after: snapshot([r1, r2, a, b], [edge(r2, b), edge(a, b), edge(b, a)], [root(r1), root(r2)]),
    });

    expect(result.status).toBe('checked');
    expect(result.islands).toEqual([]);
    expect(result.automaticDeletionAllowed).toBe(false);
  });

  it('keeps keys reachable via direct call sites and reports dropped direct roots', () => {
    const r1 = key('en', 'common', ['r1']);
    const a = key('en', 'common', ['a']);
    const b = key('en', 'common', ['b']);

    const keptByDirectCall = analyzeI18nextUnusedResourceIslands({
      before: snapshot([r1, a, b], [edge(r1, a), edge(a, b)], [root(r1), root(b)]),
      after: snapshot([r1, a, b], [edge(a, b)], [root(r1), root(b)]),
    });
    expect(keptByDirectCall.islands).toEqual([{ keys: [a], priorRootWitness: [r1, a] }]);

    const droppedDirectCall = analyzeI18nextUnusedResourceIslands({
      before: snapshot([a], [], [root(a)]),
      after: snapshot([a], [], []),
    });
    expect(droppedDirectCall.islands).toEqual([{ keys: [a], priorRootWitness: [a] }]);
  });

  it('isolates equal key paths across locales and namespaces', () => {
    const enRoot = key('en', 'common', ['root']);
    const enLeaf = key('en', 'common', ['leaf']);
    const frRoot = key('fr', 'common', ['root']);
    const frLeaf = key('fr', 'common', ['leaf']);
    const enOtherLeaf = key('en', 'other', ['leaf']);

    const result = analyzeI18nextUnusedResourceIslands({
      before: snapshot(
        [enRoot, enLeaf, frRoot, frLeaf, enOtherLeaf],
        [edge(enRoot, enLeaf), edge(frRoot, frLeaf), edge(frRoot, enOtherLeaf)],
        [root(enRoot), root(frRoot)],
      ),
      after: snapshot(
        [enRoot, enLeaf, frRoot, frLeaf, enOtherLeaf],
        [edge(frRoot, frLeaf), edge(frRoot, enOtherLeaf)],
        [root(enRoot), root(frRoot)],
      ),
    });

    expect(result.status).toBe('checked');
    expect(result.islands).toEqual([{ keys: [enLeaf], priorRootWitness: [enRoot, enLeaf] }]);
  });

  it('distinguishes key path segments containing separator characters', () => {
    const entry = key('en', 'common', ['entry']);
    const dottedFirst = key('en', 'common', ['a.b', 'c']);
    const dottedSecond = key('en', 'common', ['a', 'b.c']);
    const colonSegment = key('en', 'common', ['other:leaf']);

    const result = analyzeI18nextUnusedResourceIslands({
      before: snapshot(
        [entry, dottedFirst, dottedSecond, colonSegment],
        [edge(entry, dottedFirst), edge(entry, dottedSecond), edge(entry, colonSegment)],
        [root(entry)],
      ),
      after: snapshot(
        [entry, dottedFirst, dottedSecond, colonSegment],
        [edge(entry, dottedSecond), edge(entry, colonSegment)],
        [root(entry)],
      ),
    });

    expect(result.status).toBe('checked');
    expect(result.islands).toEqual([
      { keys: [dottedFirst], priorRootWitness: [entry, dottedFirst] },
    ]);
  });

  it('groups separate disconnected components deterministically and is order-invariant', () => {
    const r1 = key('en', 'common', ['r1']);
    const r2 = key('en', 'common', ['r2']);
    const x = key('en', 'common', ['x']);
    const y = key('en', 'common', ['y']);
    const z = key('en', 'common', ['z']);

    const before = snapshot(
      [r1, r2, x, y, z],
      [edge(r1, x), edge(x, y), edge(r2, z)],
      [root(r1), root(r2)],
    );
    const after = snapshot([r1, r2, x, y, z], [edge(x, y)], [root(r1), root(r2)]);

    const forward = analyzeI18nextUnusedResourceIslands({ before, after });
    const reversed = analyzeI18nextUnusedResourceIslands({
      before: snapshot(
        [...before.keys].reverse(),
        [...before.edges].reverse(),
        [...before.roots].reverse(),
      ),
      after: snapshot(
        [...after.keys].reverse(),
        [...after.edges].reverse(),
        [...after.roots].reverse(),
      ),
    });

    expect(forward).toEqual(reversed);
    expect(forward.islands).toEqual([
      { keys: [x, y], priorRootWitness: [r1, x] },
      { keys: [z], priorRootWitness: [r2, z] },
    ]);
  });

  it('ignores keys deleted from the after inventory instead of reporting them as retained islands', () => {
    const entry = key('en', 'common', ['entry']);
    const removed = key('en', 'common', ['removed']);

    const result = analyzeI18nextUnusedResourceIslands({
      before: snapshot([entry, removed], [edge(entry, removed)], [root(entry)]),
      after: snapshot([entry], [], [root(entry)]),
    });

    expect(result.status).toBe('checked');
    expect(result.islands).toEqual([]);
  });

  it('suppresses definitive losses for dynamic references, fallback resolution, and incomplete inventories', () => {
    const entry = key('en', 'common', ['entry']);
    const orphan = key('en', 'common', ['orphan']);
    const missing = key('en', 'common', ['missing']);

    const dynamicEdgeResult = analyzeI18nextUnusedResourceIslands({
      before: snapshot([entry, orphan], [edge(entry, orphan)], [root(entry)]),
      after: snapshot([entry, orphan], [{ from: entry, kind: 'dynamic' }], [root(entry)]),
    });
    expect(dynamicEdgeResult.status).toBe('uncertain');
    expect(dynamicEdgeResult.uncertainty).toEqual(['dynamic-reference']);
    expect(dynamicEdgeResult.islands).toEqual([]);

    const dynamicRootResult = analyzeI18nextUnusedResourceIslands({
      before: snapshot([entry, orphan], [edge(entry, orphan)], [root(entry)]),
      after: snapshot([entry, orphan], [], [root(entry), { kind: 'dynamic' }]),
    });
    expect(dynamicRootResult.status).toBe('uncertain');
    expect(dynamicRootResult.uncertainty).toEqual(['dynamic-reference']);
    expect(dynamicRootResult.islands).toEqual([]);

    const fallbackResult = analyzeI18nextUnusedResourceIslands({
      before: snapshot([entry, orphan], [edge(entry, orphan)], [root(entry)]),
      after: snapshot([entry, orphan], [], [root(entry)], { usesFallbackResolution: true }),
    });
    expect(fallbackResult.status).toBe('uncertain');
    expect(fallbackResult.uncertainty).toEqual(['fallback-resolution']);
    expect(fallbackResult.islands).toEqual([]);

    const incompleteResult = analyzeI18nextUnusedResourceIslands({
      before: snapshot([entry, orphan], [edge(entry, orphan)], [root(entry)]),
      after: snapshot([entry, orphan], [], [root(entry)], { complete: false }),
    });
    expect(incompleteResult.status).toBe('uncertain');
    expect(incompleteResult.uncertainty).toEqual(['incomplete-inventory']);
    expect(incompleteResult.islands).toEqual([]);

    const unresolvedResult = analyzeI18nextUnusedResourceIslands({
      before: snapshot([entry, orphan], [edge(entry, orphan)], [root(entry)]),
      after: snapshot([entry, orphan], [edge(entry, missing)], [root(entry)]),
    });
    expect(unresolvedResult.status).toBe('uncertain');
    expect(unresolvedResult.uncertainty).toEqual(['unresolved-target']);
    expect(unresolvedResult.islands).toEqual([]);
  });

  it('handles a long cycle iteratively without overflowing the call stack', () => {
    const count = 4_000;
    const entry = key('en', 'common', ['entry']);
    const nodes = Array.from({ length: count }, (_, i) =>
      key('en', 'common', [`n${String(i).padStart(4, '0')}`]),
    );
    const cycleEdges = nodes.map((node, i) => edge(node, nodes[(i + 1) % count]!));

    const result = analyzeI18nextUnusedResourceIslands({
      before: snapshot([entry, ...nodes], [edge(entry, nodes[0]!), ...cycleEdges], [root(entry)]),
      after: snapshot([entry, ...nodes], cycleEdges, [root(entry)]),
    });

    expect(result.status).toBe('checked');
    expect(result.islands).toHaveLength(1);
    expect(result.islands[0]!.keys).toHaveLength(count);
    expect(result.islands[0]!.priorRootWitness).toEqual([entry, nodes[0]!]);
  });

  it('rejects malformed inputs and enforces i18next-nesting-cycles limits', () => {
    const present = key('en', 'common', ['present']);
    const absent = key('en', 'common', ['absent']);

    expect(() =>
      analyzeI18nextUnusedResourceIslands({
        before: snapshot([present, present], [], []),
        after: snapshot([present], [], []),
      }),
    ).toThrow('invalid input');

    expect(() =>
      analyzeI18nextUnusedResourceIslands({
        before: snapshot([present], [edge(absent, present)], []),
        after: snapshot([present], [], []),
      }),
    ).toThrow('invalid input');

    const tooManyKeys = Array.from({ length: I18NEXT_NESTING_CYCLE_LIMITS.maxKeys + 1 }, (_, i) =>
      key('en', 'common', [`k${i}`]),
    );
    expect(() =>
      analyzeI18nextUnusedResourceIslands({
        before: snapshot(tooManyKeys, [], []),
        after: snapshot([], [], []),
      }),
    ).toThrow('resource limit');
  });
});
