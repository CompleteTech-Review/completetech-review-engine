import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareI18nextExpansionBudget,
  type I18nextExpansionCrossing,
  type I18nextExpansionKey,
  type I18nextExpansionRevision,
} from '../src/i18next-expansion-budget.js';

type Edge = [from: string, to: string | null];
type Total = number | 'cycle' | 'dynamic-reference';
type Label = { root: string } & (
  | { outcome: 'seeded'; base: number; head: number; path: string[] }
  | { outcome: 'clean'; base: number; head: number }
  | { outcome: 'uncertain'; base: Total; head: Total }
);
interface Case {
  id: string;
  budget: number;
  keys: Record<string, I18nextExpansionKey>;
  requested: string[];
  baseEdges: Edge[];
  addedEdge: Edge;
  expected: Label[];
}
type Observation = I18nextExpansionCrossing & { caseId: string };

const file = new URL(
  '../../../fixtures/evaluation/translation-expansion-threshold-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(file, 'utf8')) as { version: number; cases: Case[] };

// Each path is one occurrence, even when another path has exactly the same keys.
// Only an ancestor on this particular branch can close a cycle.
function enumerate(root: string, edges: Edge[]) {
  const paths: string[][] = [];
  let reason: 'cycle' | 'dynamic-reference' | undefined;
  function visit(node: string, path: string[]) {
    for (const [from, to] of edges) {
      if (from !== node) continue;
      if (to === null) reason = 'dynamic-reference';
      else if (path.includes(to)) reason = 'cycle';
      else {
        const next = [...path, to];
        paths.push(next);
        visit(to, next);
      }
    }
  }
  visit(root, [root]);
  return { paths, total: reason ?? paths.length };
}

function replay(item: Case) {
  const key = (name: string) => item.keys[name]!;
  function revision(edges: Edge[]): I18nextExpansionRevision {
    return {
      keys: Object.values(item.keys),
      requested: item.requested.map(key),
      edges: edges.map(([from, to]) =>
        to === null ? { from: key(from), kind: 'dynamic' } : { from: key(from), to: key(to) },
      ),
    };
  }
  return compareI18nextExpansionBudget({
    budget: item.budget,
    base: revision(item.baseEdges),
    head: revision([...item.baseEdges, item.addedEdge]),
  });
}

function expectedCrossings(item: Case): Observation[] {
  return item.expected.flatMap((label) =>
    label.outcome === 'seeded'
      ? [
          {
            caseId: item.id,
            key: item.keys[label.root]!,
            before: label.base,
            after: Math.min(label.head, item.budget + 1),
            path: label.path.map((name) => item.keys[name]!),
          },
        ]
      : [],
  );
}

function score(actual: Observation[], expected: Observation[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, observation));
    if (index === -1) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('translation expansion threshold corpus v1', () => {
  it('keeps the hand-labeled inventory and separates uncertain roots', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'already-over-budget',
      'extra-route-through-diamond',
      'head-at-budget',
      'reachable-cycle',
      'reachable-dynamic-edge',
      'repeat-below-repeated-branch',
      'same-title-across-namespaces',
    ]);
    const labels = corpus.cases.flatMap((item) => item.expected);
    expect(labels.filter((label) => label.outcome === 'clean')).toHaveLength(4);
    expect(labels.filter((label) => label.outcome === 'uncertain')).toHaveLength(3);
  });

  it.each(corpus.cases)('$id counts occurrences and attributes each crossing', (item) => {
    const { budget, expected, baseEdges, addedEdge } = item;
    expect(expected.map(({ root }) => root).sort()).toEqual([...item.requested].sort());
    const result = replay(item);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.budget).toBe(budget);
    expect(result.base).toHaveLength(expected.length);
    expect(result.head).toHaveLength(expected.length);

    for (const label of expected) {
      const base = enumerate(label.root, baseEdges);
      const head = enumerate(label.root, [...baseEdges, addedEdge]);
      const key = item.keys[label.root]!;
      for (const side of ['base', 'head'] as const) {
        const total = label[side];
        expect(side === 'base' ? base.total : head.total, label.root).toBe(total);
        expect(result[side]).toContainEqual(
          typeof total === 'number'
            ? { key, status: 'estimated', total: Math.min(total, budget + 1), uncertainty: [] }
            : { key, status: 'uncertain', total: null, uncertainty: [total] },
        );
      }
      if (typeof base.total !== 'number' || typeof head.total !== 'number') {
        expect(label.outcome).toBe('uncertain');
        continue;
      }
      const crosses = base.total <= budget && head.total > budget;
      expect(label.outcome).toBe(crosses ? 'seeded' : 'clean');
      if (label.outcome === 'seeded') {
        expect(new Set(head.paths.flat())).toEqual(new Set(base.paths.flat()));
        // The fixture lists branches in traversal order. The same path may
        // occur on both sides of the threshold, so keep the duplicate entries.
        expect(head.paths.slice(budget)).toContainEqual(label.path);
      }
    }
    const actual = result.newlyExceeded.map((crossing) => ({ caseId: item.id, ...crossing }));
    expect(actual).toEqual(expectedCrossings(item));
  });

  it('penalizes wrong namespace attribution and duplicate observations', () => {
    const expected = corpus.cases.flatMap(expectedCrossings);
    const actual = corpus.cases.flatMap((item) =>
      replay(item).newlyExceeded.map((crossing) => ({ caseId: item.id, ...crossing })),
    );
    const measured = score(actual, expected);
    console.info('Translation expansion crossings', measured);
    expect(measured).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const scrambled = actual.map((observation) =>
      observation.caseId === 'same-title-across-namespaces'
        ? { ...observation, key: { ...observation.key, namespace: 'profile' } }
        : observation,
    );
    expect(score(scrambled, expected)).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });
    expect(score([...actual, actual[0]!], expected)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      misses: 0,
      precision: 3 / 4,
      recall: 1,
    });
  });
});
