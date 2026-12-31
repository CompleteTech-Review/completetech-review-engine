import { describe, expect, it } from 'vitest';
import {
  compareDbtModelContractRemovalImpact,
  type DbtContractInventory,
} from '../src/dbt-model-contract-removal-impact.js';

const board = 'exposure.shop.board';
const v1 = 'model.shop.orders.v1';
const v2 = 'model.shop.orders.v2';
const left = 'model.shop.left';
const right = 'model.shop.right';
const evidenceLevel = 'model_inferred';

const model = (unique_id: string, enforced: boolean | undefined, nodes: string[] = []) => ({
  unique_id,
  resource_type: 'model' as const,
  enabled: true,
  ...(enforced === undefined ? {} : { contract_enforced: enforced }),
  depends_on: { nodes },
});
const exposure = (unique_id: string, nodes: string[], published = true) => ({
  unique_id,
  resource_type: 'exposure' as const,
  published,
  depends_on: { nodes },
});
type Nodes = DbtContractInventory['nodes'];
const inventory = (nodes: Nodes) => ({ nodes, sources: [{ unique_id: 'source.shop.raw' }] });
const compare = (base: Nodes, head: Nodes) =>
  compareDbtModelContractRemovalImpact({ base: inventory(base), head: inventory(head) });

describe('dbt model contract removal impact', () => {
  it('deduplicates a diamond, breaks shortest ties by full path and ignores input order', () => {
    const diamond = (enforced: boolean, reversed: boolean) => {
      const branches = [right, left];
      const nodes = [
        exposure(board, ['model.shop.mart']),
        model('model.shop.mart', false, reversed ? branches.reverse() : branches),
        model(left, false, [v1]),
        model(right, false, [v1]),
        model(v1, enforced, ['source.shop.raw']),
        exposure('exposure.shop.direct', [left, v1, v2]),
        exposure('exposure.shop.disconnected', []),
        exposure('exposure.shop.other', [v2]),
        model(v2, !enforced),
      ];
      return reversed ? nodes.reverse() : nodes;
    };
    const result = compare(diamond(true, false), diamond(false, true));
    expect(result.evidenceLevel).toBe(evidenceLevel);
    expect(result.diagnostics).toEqual([]);
    expect(result.findings).toEqual([
      {
        exposureId: board,
        modelId: v1,
        nodeIds: [board, 'model.shop.mart', left, v1],
        evidenceLevel,
      },
      {
        exposureId: 'exposure.shop.direct',
        modelId: v1,
        nodeIds: ['exposure.shop.direct', v1],
        evidenceLevel,
      },
    ]);
    expect(compare(diamond(true, true), diamond(false, false))).toEqual(result);
  });

  it('compares exact versions and packages independently even when a sibling gains enforcement', () => {
    const sibling = 'model.other.orders.v1';
    const graph = (before: boolean) => [
      exposure(board, [v2, sibling, v1]),
      model(v1, before),
      model(v2, before),
      model(sibling, !before),
      exposure('exposure.shop.v2', [v2]),
    ];
    expect(
      compare(graph(true), graph(false)).findings.map((f) => [f.exposureId, f.modelId]),
    ).toEqual([
      [board, v1],
      [board, v2],
      ['exposure.shop.v2', v2],
    ]);
  });

  it('keeps a rerouted pair with its shortest head path and excludes removed and added dependencies', () => {
    const graph = (before: boolean) => [
      exposure(board, before ? [left, v2] : [right, 'model.shop.new']),
      model(left, false, [v1]),
      model(right, false, [v1]),
      model(v1, before),
      model(v2, before),
      model('model.shop.new', before),
    ];
    expect(compare(graph(true), graph(false)).findings).toEqual([
      { exposureId: board, modelId: v1, nodeIds: [board, right, v1], evidenceLevel },
    ]);
  });

  it('requires retained published exposures, enabled models and explicit true to false changes', () => {
    const graph = (before: boolean) => [
      exposure(before ? 'exposure.shop.old' : 'exposure.shop.new', [v1]),
      exposure('exposure.shop.draft', [v1], before),
      exposure('exposure.shop.launch', [v1], !before),
      exposure(board, [left, right, v2, 'model.shop.off']),
      model(v1, before),
      { ...model(left, before, [v1]), enabled: before },
      { ...model(right, before), enabled: !before },
      model(v2, true),
      model('model.shop.off', false),
    ];
    expect(compare(graph(true), graph(false)).findings).toEqual([]);
    expect(compare([exposure(board, [v1]), model(v1, true)], [exposure(board, [])])).toMatchObject({
      findings: [],
      diagnostics: [],
    });
  });

  it('stops at disabled models without using their outgoing edges to break a cycle', () => {
    const graph = (before: boolean) => [
      exposure(board, [left, right, v1]),
      { ...model(left, false, [right]), enabled: false },
      model(right, false, [right]),
      model(v1, before),
    ];
    const result = compare(graph(true), graph(false));
    expect(result.diagnostics.map((d) => d.code)).toEqual([
      'disabled-model',
      'cycle',
      'disabled-model',
      'cycle',
    ]);
    expect(result.findings).toEqual([]);
  });

  it('diagnoses missing flags per version without obscuring an independent loss', () => {
    const graph = (before: boolean) => [
      exposure(board, [v2, v1, left]),
      model(v1, before ? true : undefined),
      model(v2, before ? undefined : false),
      model(left, before),
    ];
    const result = compare(graph(true), graph(false));
    expect(result.findings.map((f) => f.modelId)).toEqual([left]);
    expect(result.diagnostics).toEqual([
      { exposureId: board, nodeId: v1, side: 'head', code: 'unknown-contract', evidenceLevel },
      { exposureId: board, nodeId: v2, side: 'base', code: 'unknown-contract', evidenceLevel },
    ]);
  });

  it('isolates cycles, absent dependency lists and dangling references by exposure and side', () => {
    const graph = (before: boolean) => [
      model(v1, before),
      exposure(board, [v1]),
      exposure('exposure.shop.cycle', [v1, left]),
      model(left, false, [right]),
      model(right, false, before ? [left] : []),
      exposure('exposure.shop.partial', [v1, v2]),
      { ...model(v2, false), depends_on: before ? { nodes: [] } : {} },
      exposure('exposure.shop.unresolved', [v1, 'model.shop.unknown']),
      { unique_id: 'exposure.shop.missing', resource_type: 'exposure' as const, published: true },
    ];
    const result = compare(graph(true), graph(false));
    expect(result.findings.map((f) => f.exposureId)).toEqual([board]);
    expect(result.diagnostics.map((d) => [d.exposureId, d.side, d.code])).toEqual([
      ['exposure.shop.cycle', 'base', 'cycle'],
      ['exposure.shop.missing', 'base', 'incomplete-input'],
      ['exposure.shop.missing', 'head', 'incomplete-input'],
      ['exposure.shop.partial', 'head', 'incomplete-input'],
      ['exposure.shop.unresolved', 'base', 'unresolved-node'],
      ['exposure.shop.unresolved', 'head', 'unresolved-node'],
    ]);
    expect(compare(graph(true).reverse(), graph(false).reverse())).toEqual(result);
  });

  it('ignores column and SQL metadata and never returns it', () => {
    const graph = (type: string) => [
      exposure(board, [v1]),
      { ...model(v1, true), columns: { id: { type } }, sql: 'opaque' },
    ];
    const result = compare(graph('int'), graph('text'));
    expect(result).toMatchObject({ findings: [], diagnostics: [] });
    expect(JSON.stringify(result)).not.toContain('opaque');
  });

  it('rejects ambiguous, malformed and oversized inventories', () => {
    for (const nodes of [
      [model(v1, true), model(v1, false)],
      [exposure(board, []), exposure(board, [])],
      [exposure(board, [v1, v1])],
      [exposure(board, ['exposure.shop.nested']), exposure('exposure.shop.nested', [])],
      [exposure(board, new Array<string>(1))],
      [model('../bad', true)],
      [{ ...model(v1, true), contract_enforced: 'false' }],
      [{ ...model(v1, true), enabled: 1 }],
      [{ ...exposure(board, []), published: 'yes' }],
      Array.from({ length: 5000 }, (_, i) => model('model.shop.m' + i, true)),
      [
        exposure(
          board,
          Array.from({ length: 20001 }, (_, i) => 'm' + i),
        ),
      ],
    ]) {
      expect(() => compare([], nodes as Nodes)).toThrow(/invalid dbt/);
    }
  });

  it('bounds traversal across exposures sharing a dependency graph', () => {
    const ids = Array.from({ length: 500 }, (_, i) => 'm' + i);
    const graph = [
      ...ids.map((id) => model(id, false)),
      model(left, false, ids),
      ...Array.from({ length: 100 }, (_, i) => exposure('e' + i, [left])),
    ];
    expect(() => compare(graph, graph)).toThrow(/traversal limit/);
  });

  it('walks deep lineage iteratively and bounds aggregate witness size', () => {
    const chain = (before: boolean, all: boolean) => [
      exposure(board, ['m0']),
      ...Array.from({ length: 4000 }, (_, i) =>
        model('m' + i, before && (all || i === 3999), i === 3999 ? [] : ['m' + (i + 1)]),
      ),
    ];
    expect(compare(chain(true, false), chain(false, false)).findings[0]?.nodeIds).toHaveLength(
      4001,
    );
    expect(() => compare(chain(true, true), chain(false, true))).toThrow(/limit/);
  });
});
