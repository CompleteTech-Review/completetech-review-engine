import { describe, expect, it } from 'vitest';
import {
  IMPORT_SHORTEST_ALTERNATIVE_LOSS_VERSION,
  compareImportShortestAlternativeLoss,
} from '../src/import-shortest-alternative-loss.js';

const graph = (records: Record<string, string[]>) =>
  Object.entries(records).map(([module, imports]) => ({ module, imports }));
const pair = [{ entrypoint: 'entry', target: 'target' }];
const compare = (base: Record<string, string[]>, head: Record<string, string[]>, pairs = pair) =>
  compareImportShortestAlternativeLoss({ base: graph(base), head: graph(head), pairs });

describe('offline import shortest alternative loss', () => {
  it('reports lost first hops with shortest deterministic witnesses in a diamond', () => {
    const result = compare(
      { entry: ['a', 'b'], a: ['target'], b: ['deep'], deep: ['target'], target: [] },
      { entry: ['b'], a: ['target'], b: ['deep'], deep: ['target'], target: [] },
    );
    expect(result).toEqual({
      validatorVersion: IMPORT_SHORTEST_ALTERNATIVE_LOSS_VERSION,
      evidenceCeiling: 'static_tool',
      findings: [
        {
          entrypoint: 'entry',
          target: 'target',
          surviving: [{ firstHop: 'b', path: ['entry', 'b', 'deep', 'target'] }],
          lost: [{ firstHop: 'a', path: ['entry', 'a', 'target'] }],
        },
      ],
    });
  });

  it('does not use a path that revisits the entrypoint, but allows direct and duplicate imports', () => {
    const result = compare(
      { entry: ['a', 'b', 'target', 'target'], a: ['target'], b: ['target'], target: [] },
      { entry: ['a', 'target', 'target'], a: ['entry'], b: ['target'], target: [] },
    );
    expect(result.findings).toEqual([
      {
        entrypoint: 'entry',
        target: 'target',
        surviving: [{ firstHop: 'target', path: ['entry', 'target'] }],
        lost: [
          { firstHop: 'a', path: ['entry', 'a', 'target'] },
          { firstHop: 'b', path: ['entry', 'b', 'target'] },
        ],
      },
    ]);
  });

  it('omits total reachability loss and unchanged alternatives', () => {
    expect(
      compare(
        { entry: ['a', 'b'], a: ['target'], b: ['target'], target: [] },
        { entry: [], a: ['target'], b: ['target'], target: [] },
      ).findings,
    ).toEqual([]);
    expect(
      compare(
        { entry: ['a', 'b'], a: ['target'], b: ['target'], target: [] },
        { entry: ['a', 'b'], a: ['target'], b: ['target'], target: [] },
      ).findings,
    ).toEqual([]);
  });

  it('is stable under permutations and preserves pair attribution', () => {
    const input = {
      base: graph({ entry: ['z', 'a'], z: ['target'], a: ['target'], target: [], other: [] }),
      head: graph({ entry: ['z'], z: ['target'], a: ['target'], target: [], other: [] }),
      pairs: [{ entrypoint: 'entry', target: 'target' }],
    };
    const expected = compareImportShortestAlternativeLoss(input);
    expect(
      compareImportShortestAlternativeLoss({
        base: [...input.base].reverse().map((x) => ({ ...x, imports: [...x.imports].reverse() })),
        head: [...input.head].reverse(),
        pairs: [...input.pairs].reverse(),
      }),
    ).toEqual(expected);
    expect(expected.findings[0]?.lost[0]?.firstHop).toBe('a');
  });

  it('rejects malformed, incomplete, duplicate, sparse and oversized inputs at exact boundaries', () => {
    for (const input of [
      {
        base: graph({ entry: ['missing'], target: [] }),
        head: graph({ entry: [], target: [] }),
        pairs: pair,
      },
      {
        base: graph({ entry: [], target: [] }),
        head: graph({ entry: [], target: [] }),
        pairs: [{ entrypoint: 'entry', target: 'absent' }],
      },
      {
        base: graph({ entry: [], target: [] }),
        head: graph({ entry: [], target: [] }),
        pairs: [...pair, ...pair],
      },
      {
        base: graph({ entry: [], target: [] }),
        head: graph({ entry: [], target: [] }),
        pairs: new Array(1),
      },
      {
        base: graph({ entry: [], target: [] }),
        head: graph({ entry: Array(10001).fill('entry'), target: [] }),
        pairs: pair,
      },
      {
        base: graph({ entry: [], target: [] }),
        head: graph({ entry: [], target: [] }),
        pairs: [{ entrypoint: 'entry', target: 'entry' }],
      },
    ])
      expect(() => compareImportShortestAlternativeLoss(input as never)).toThrow(
        'invalid normalized input',
      );

    const entries = Array.from({ length: 500 }, (_, i) => `e${i}`);
    const targets = Array.from({ length: 500 }, (_, i) => `t${i}`);
    const boundedGraph = [...entries, ...targets].map((module) => ({
      module,
      imports: [] as string[],
    }));
    const boundedPairs = [
      ...targets.map((target) => ({ entrypoint: 'e0', target })),
      ...targets.map((target) => ({ entrypoint: 'e1', target })),
    ];
    expect(
      compareImportShortestAlternativeLoss({
        base: boundedGraph,
        head: boundedGraph,
        pairs: boundedPairs,
      }).findings,
    ).toEqual([]);
    expect(() =>
      compareImportShortestAlternativeLoss({
        base: boundedGraph,
        head: boundedGraph,
        pairs: [...boundedPairs, { entrypoint: 'e2', target: 't0' }],
      }),
    ).toThrow('invalid normalized input');

    expect(
      compareImportShortestAlternativeLoss({
        base: graph({ entry: [], target: [] }),
        head: graph({ entry: Array(10_000).fill('target'), target: [] }),
        pairs: pair,
      }).findings,
    ).toEqual([]);
  });
});
