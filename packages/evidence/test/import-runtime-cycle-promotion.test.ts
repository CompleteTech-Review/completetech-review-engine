import { describe, expect, it } from 'vitest';
import { analyzeImportRuntimeCyclePromotions } from '../src/import-runtime-cycle-promotion.js';

const ref = (importer: string, target: string, usage: 'type' | 'value', line: number) => ({
  importer,
  target,
  usage,
  file: `${importer}.ts`,
  line,
  column: 1,
});
const snapshot = (modules: string[], edges: ReturnType<typeof ref>[]) => ({ modules, edges });

describe('import runtime cycle promotions', () => {
  it('reports a promoted edge that turns an existing full-graph cycle into a runtime cycle', () => {
    const result = analyzeImportRuntimeCyclePromotions({
      base: snapshot(
        ['a', 'b', 'c'],
        [ref('a', 'b', 'type', 2), ref('b', 'c', 'value', 4), ref('c', 'a', 'value', 6)],
      ),
      head: snapshot(
        ['a', 'b', 'c'],
        [ref('a', 'b', 'value', 3), ref('b', 'c', 'value', 4), ref('c', 'a', 'value', 6)],
      ),
    });

    expect(result.cycles).toEqual([
      {
        status: 'new',
        modules: ['a', 'b', 'c'],
        witness: ['a', 'b', 'c', 'a'],
        promotedEdges: [
          { importer: 'a', target: 'b', locations: [{ file: 'a.ts', line: 3, column: 1 }] },
        ],
      },
    ]);
    expect(result).toMatchObject({ evidenceCeiling: 'static_tool' });
  });

  it('keeps mixed references runtime-visible and does not call a new module a promotion', () => {
    const result = analyzeImportRuntimeCyclePromotions({
      base: snapshot(
        ['a', 'b'],
        [ref('a', 'b', 'value', 1), ref('a', 'b', 'type', 2), ref('b', 'a', 'value', 5)],
      ),
      head: snapshot(
        ['a', 'b', 'c'],
        [
          ref('a', 'b', 'value', 1),
          ref('a', 'b', 'type', 2),
          ref('b', 'a', 'value', 5),
          ref('b', 'c', 'value', 3),
          ref('c', 'a', 'value', 4),
        ],
      ),
    });
    expect(result.cycles[0]).toMatchObject({
      status: 'new',
      modules: ['a', 'b', 'c'],
      promotedEdges: [],
    });
  });

  it('returns longer witnesses, preserves existing runtime cycles, and is input-order independent', () => {
    const base = snapshot(
      ['a', 'b', 'c', 'd'],
      [
        ref('a', 'b', 'value', 1),
        ref('b', 'a', 'value', 2),
        ref('c', 'd', 'type', 3),
        ref('d', 'c', 'value', 4),
      ],
    );
    const head = snapshot(
      ['a', 'b', 'c', 'd'],
      [
        ref('a', 'b', 'value', 1),
        ref('b', 'a', 'value', 2),
        ref('c', 'd', 'value', 5),
        ref('d', 'c', 'value', 4),
      ],
    );
    const expected = analyzeImportRuntimeCyclePromotions({ base, head });
    expect(expected.cycles).toHaveLength(2);
    expect(expected.cycles.map((cycle) => cycle.status)).toEqual(['existing', 'new']);
    expect(expected.cycles[1]?.witness).toEqual(['c', 'd', 'c']);
    expect(
      analyzeImportRuntimeCyclePromotions({
        base: { modules: [...base.modules].reverse(), edges: [...base.edges].reverse() },
        head: { modules: [...head.modules].reverse(), edges: [...head.edges].reverse() },
      }),
    ).toEqual(expected);
  });

  it('rejects unresolved imports, malformed coordinates, duplicates, and oversized input', () => {
    const good = snapshot(['a', 'b'], [ref('a', 'b', 'type', 1)]);
    expect(() =>
      analyzeImportRuntimeCyclePromotions({
        base: good,
        head: snapshot(['a'], [ref('a', 'missing', 'value', 1)]),
      }),
    ).toThrow('invalid import runtime cycle promotion input');
    expect(() =>
      analyzeImportRuntimeCyclePromotions({
        base: good,
        head: snapshot(['a', 'b'], [{ ...ref('a', 'b', 'value', 0), column: 0 }]),
      }),
    ).toThrow('invalid import runtime cycle promotion input');
    expect(() =>
      analyzeImportRuntimeCyclePromotions({
        base: good,
        head: snapshot(['a', 'a'], []),
      }),
    ).toThrow('invalid import runtime cycle promotion input');
    expect(() =>
      analyzeImportRuntimeCyclePromotions({
        base: good,
        head: snapshot(
          Array.from({ length: 1001 }, (_, i) => `m${i}`),
          [],
        ),
      }),
    ).toThrow('invalid import runtime cycle promotion input');
  });
});
