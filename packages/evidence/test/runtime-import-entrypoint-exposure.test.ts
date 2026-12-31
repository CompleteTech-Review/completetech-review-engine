import { describe, expect, it } from 'vitest';
import type { ImportRuntimeReference } from '../src/import-runtime-cycle-promotion.js';
import {
  compareRuntimeImportEntrypointExposure as compare,
  type RuntimeImportEntrypointSnapshot,
} from '../src/runtime-import-entrypoint-exposure.js';

const ref = (
  importer: string,
  target: string,
  usage: 'type' | 'value' = 'value',
  line = 1,
): ImportRuntimeReference => ({ importer, target, usage, file: `${importer}.ts`, line });

const snapshot = (
  modules: string[],
  edges: ImportRuntimeReference[],
  entrypoints = ['app'],
): RuntimeImportEntrypointSnapshot => ({ complete: true, modules, edges, entrypoints });

const base = snapshot(['app', 'lib'], [ref('app', 'lib', 'type')]);
const head = snapshot(['app', 'lib'], [ref('app', 'lib')]);

describe('runtime import entrypoint exposure', () => {
  it('reports an acyclic promotion with distinct, ordered head value sites', () => {
    const value = ref('app', 'lib', 'value', 5);
    const edges = [
      { ...value, column: 2 },
      value,
      { ...value, column: 1 },
      ref('app', 'lib', 'type', 3),
      value,
      ref('app', 'lib', 'value', 4),
      { ...value, file: 'a.ts' },
    ];
    expect(compare({ base, head: { ...head, edges } })).toEqual({
      adapterVersion: '1.0.0',
      evidenceCeiling: 'static_tool',
      status: 'complete',
      diagnostics: [],
      exposures: [
        {
          entrypoint: 'app',
          target: 'lib',
          witness: ['app', 'lib'],
          promotedEdges: [
            {
              importer: 'app',
              target: 'lib',
              locations: [
                { file: 'a.ts', line: 5 },
                { file: 'app.ts', line: 4 },
                { file: 'app.ts', line: 5 },
                { file: 'app.ts', line: 5, column: 1 },
                { file: 'app.ts', line: 5, column: 2 },
              ],
            },
          ],
        },
      ],
    });
  });

  it('follows the chain on both sides of promotions and stops at type-only edges', () => {
    const modules = ['app', 'start', 'mid', 'end', 'leaf', 'types'];
    const common = [ref('app', 'start'), ref('end', 'leaf'), ref('leaf', 'types', 'type')];
    const { exposures } = compare({
      base: snapshot(modules, [...common, ref('start', 'mid', 'type'), ref('mid', 'end', 'type')]),
      head: snapshot(modules, [...common, ref('start', 'mid'), ref('mid', 'end')]),
    });
    expect(exposures.map((e) => e.target)).toEqual(['end', 'leaf', 'mid']);
    expect(exposures[1]).toMatchObject({
      entrypoint: 'app',
      target: 'leaf',
      witness: ['app', 'start', 'mid', 'end', 'leaf'],
      promotedEdges: [
        { importer: 'start', target: 'mid' },
        { importer: 'mid', target: 'end' },
      ],
    });
  });

  it('prefers fewer edges, breaking ties by the whole path independently of input order', () => {
    const modules = ['app', 'a', 'b', 'c', 'd', 'e', 'z', 'lib'];
    const common = [
      ref('app', 'c'),
      ref('app', 'b'),
      ref('app', 'a'),
      ref('a', 'd'),
      ref('d', 'e'),
      ref('b', 'z'),
      ref('c', 'd'),
      ref('d', 'lib', 'type'),
      ref('c', 'e'),
    ];
    const edges = (usage: 'type' | 'value') => [
      ...common,
      ref('e', 'lib', usage),
      ref('z', 'lib', usage),
    ];
    const input = {
      base: snapshot(modules, edges('type')),
      head: snapshot(modules, edges('value')),
    };
    const original = structuredClone(input);
    const result = compare(input);
    expect(result.exposures).toMatchObject([
      { witness: ['app', 'b', 'z', 'lib'], promotedEdges: [{ importer: 'z', target: 'lib' }] },
    ]);
    expect(input).toEqual(original);
    const reverse = (s: RuntimeImportEntrypointSnapshot) =>
      snapshot([...s.modules].reverse(), [...s.edges].reverse());
    expect(compare({ base: reverse(input.base), head: reverse(input.head) })).toEqual(result);
  });

  it('compares retained entries independently and suppresses even a removed base detour', () => {
    const modules = ['z', 'a', 'old', 'new', 'other', 'bridge', 'lib', 'via', 'detour'];
    const common = ['z', 'a', 'old', 'new', 'other'].map((entry) => ref(entry, 'bridge'));
    const result = compare({
      base: snapshot(
        modules,
        [
          ...common,
          ref('other', 'via'),
          ref('via', 'detour'),
          ref('detour', 'lib'),
          ref('bridge', 'lib', 'type'),
        ],
        ['z', 'old', 'other', 'a'],
      ),
      head: snapshot(modules, [...common, ref('bridge', 'lib')], ['other', 'new', 'z', 'a', 'z']),
    });
    expect(result.exposures).toMatchObject([
      { entrypoint: 'a', target: 'lib', witness: ['a', 'bridge', 'lib'] },
      { entrypoint: 'z', target: 'lib', witness: ['z', 'bridge', 'lib'] },
    ]);
  });

  it('ignores unchanged types, mixed base references, demotions and added value edges', () => {
    expect(compare({ base, head: base }).exposures).toEqual([]);
    expect(compare({ base: head, head: base }).exposures).toEqual([]);
    expect(
      compare({ base: { ...base, edges: [...base.edges, ...head.edges] }, head }).exposures,
    ).toEqual([]);
    expect(compare({ base: { ...base, edges: [] }, head }).exposures).toEqual([]);
  });

  it('excludes new edges before or after a promotion, including shortcuts and new modules', () => {
    const modules = ['app', 'bridge', 'lib', 'extra', 'unconnected', 'elsewhere'];
    const common = [ref('app', 'bridge')];
    const result = compare({
      base: snapshot(modules, [
        ...common,
        ref('bridge', 'lib', 'type'),
        ref('unconnected', 'elsewhere', 'type'),
      ]),
      head: snapshot(
        [...modules, 'new'],
        [
          ...common,
          ref('app', 'lib'),
          ref('bridge', 'lib'),
          ref('lib', 'extra'),
          ref('lib', 'new'),
          ref('app', 'unconnected'),
          ref('unconnected', 'elsewhere'),
        ],
      ),
    });
    expect(result.exposures).toMatchObject([{ target: 'lib', witness: ['app', 'bridge', 'lib'] }]);
  });

  it('handles a cyclic graph with exponentially many tied paths and a self loop', () => {
    const modules = ['app'];
    const common = [ref('app', 'app')];
    let previous = ['app'];
    for (let i = 0; i < 40; i++) {
      const layer = [`b${i}`, `a${i}`];
      modules.push(...layer);
      for (const from of previous) for (const to of layer) common.push(ref(from, to));
      previous = layer;
    }
    modules.push('lib');
    common.push(ref('lib', 'app'));
    const result = compare({
      base: snapshot(modules, [...common, ref('a39', 'lib', 'type')]),
      head: snapshot(modules, [...common, ref('a39', 'lib')]),
    });
    expect(result.exposures).toMatchObject([
      { target: 'lib', witness: ['app', ...Array.from({ length: 40 }, (_, i) => `a${i}`), 'lib'] },
    ]);
  });

  it('withholds all conclusions when either inventory is incomplete', () => {
    for (const side of ['base', 'head'] as const) {
      const input = { base, head };
      input[side] = { ...input[side], complete: false };
      expect(compare(input)).toMatchObject({
        status: 'inconclusive',
        diagnostics: ['incomplete-input'],
        exposures: [],
      });
    }
  });

  it('suppresses an existing alternate route even when the promotion is shorter', () => {
    const common = [ref('app', 'via'), ref('via', 'lib')];
    const modules = ['app', 'lib', 'via'];
    expect(
      compare({
        base: snapshot(modules, [...common, ...base.edges]),
        head: snapshot(modules, [...common, ...head.edges]),
      }).exposures,
    ).toEqual([]);
  });

  it('returns no partial findings when witnesses exceed the output budget', () => {
    const entries = Array.from({ length: 10 }, (_, i) => `app${i}`);
    const chain = Array.from({ length: 500 }, (_, i) => `m${i}`);
    const modules = [...entries, 'start', ...chain];
    const common = [
      ...entries.map((entry) => ref(entry, 'start')),
      ...chain.slice(1).map((target, i) => ref(chain[i]!, target)),
    ];
    expect(
      compare({
        base: snapshot(modules, [...common, ref('start', 'm0', 'type')], entries),
        head: snapshot(modules, [...common, ref('start', 'm0')], entries),
      }),
    ).toMatchObject({ status: 'inconclusive', diagnostics: ['output-limit'], exposures: [] });
  });

  it('rejects malformed or unresolved inventories without reflecting the input', () => {
    const edge = ref('app', 'lib');
    for (const invalid of [
      null,
      { ...head, complete: undefined },
      { ...head, modules: ['app', 'app'] },
      { ...head, modules: ['app'] },
      { ...head, entrypoints: ['missing'] },
      { ...head, entrypoints: new Array(1) },
      { ...head, edges: new Array(1) },
      { ...head, modules: ['app', 'lib', 'a'.repeat(513)] },
      {
        ...head,
        modules: Array.from({ length: 1001 }, (_, i) => `m${i}`),
        edges: [],
        entrypoints: [],
      },
      { ...head, entrypoints: Array(1001).fill('app') },
      { ...head, edges: Array(10001).fill(edge) },
      ...[
        { file: '../private' },
        { line: 0 },
        { column: 1_000_001 },
        { line: 1.5 },
        { usage: 'dynamic' },
        { importer: 'unknown' },
      ].map((fields) => ({ ...head, edges: [{ ...edge, ...fields }] })),
    ]) {
      expect(() => compare({ base, head: invalid as RuntimeImportEntrypointSnapshot })).toThrow(
        /^invalid runtime import entrypoint exposure input$/,
      );
    }
  });
});
