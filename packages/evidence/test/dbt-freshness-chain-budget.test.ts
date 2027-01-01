import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  compareDbtFreshnessChainBudgets as compare,
  type DbtChainNode,
  type DbtChainSource,
  type DbtFreshnessChainSnapshot,
} from '../src/dbt-freshness-chain-budget.js';

const d = (count: number, period: 'minute' | 'hour' | 'day' = 'minute') => ({ count, period });
const model = (id: string, deps: string[]) => ({
  unique_id: id,
  resource_type: 'model',
  depends_on: { nodes: deps },
});
const exposure = (id: string, modelIds: string[]) => ({
  unique_id: id,
  resource_type: 'exposure',
  depends_on: { nodes: modelIds },
});
const src = (id: string, freshness = d(10)) => ({ unique_id: id, freshness });
const snap = (
  nodes: DbtChainNode[],
  sources: DbtChainSource[],
  delays: Record<string, { count: number; period: 'minute' | 'hour' | 'day' }>,
  max = d(100),
) => ({
  nodes,
  sources,
  exposures: [{ unique_id: 'exposure.pkg.dashboard', max_staleness: max }],
  max_refresh_delays: delays,
});
const corpus = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL(
        '../../../fixtures/evaluation/dbt-freshness-chain-budget-v1/corpus.json',
        import.meta.url,
      ),
    ),
    'utf8',
  ),
) as {
  schemaVersion: number;
  checkerVersion: string;
  cases: readonly {
    id: string;
    label: 'clean' | 'defect' | 'unknown';
    unknown?: boolean;
    base: DbtFreshnessChainSnapshot;
    head: DbtFreshnessChainSnapshot;
    expected: readonly {
      exposure_id: string;
      source_id: string;
      base_route: readonly string[];
      head_route: readonly string[];
    }[];
  }[];
};

describe('dbt exposure freshness chain budget', () => {
  it('retains the worst source and deterministic route across a diamond and multiple sources', () => {
    const a = 'source.pkg.raw.a';
    const b = 'source.pkg.raw.b';
    const nodes = [
      exposure('exposure.pkg.dashboard', ['model.pkg.left', 'model.pkg.right']),
      model('model.pkg.left', ['model.pkg.shared']),
      model('model.pkg.right', ['model.pkg.shared']),
      model('model.pkg.shared', [a, b]),
    ];
    const base = snap(nodes, [src(a), src(b, d(20))], {
      'model.pkg.left': d(5),
      'model.pkg.right': d(5),
      'model.pkg.shared': d(10),
    });
    const head = snap(
      nodes,
      [src(a), src(b, d(20))],
      { 'model.pkg.left': d(5), 'model.pkg.right': d(5), 'model.pkg.shared': d(10) },
      d(30),
    );
    const result = compare({ base, head });
    expect(result.findings).toEqual([
      expect.objectContaining({
        source_id: b,
        base_bound_minutes: 35,
        head_bound_minutes: 35,
        base_route: ['exposure.pkg.dashboard', 'model.pkg.left', 'model.pkg.shared', b],
      }),
    ]);
  });

  it('finds a newly crossed objective when source threshold is unchanged; converts units and honors explicit zero delay', () => {
    const s = 'source.pkg.raw.events';
    const nodes = [
      exposure('exposure.pkg.dashboard', ['model.pkg.ephemeral', 'model.pkg.rollup']),
      model('model.pkg.ephemeral', [s]),
      model('model.pkg.rollup', [s]),
    ];
    const base = snap(
      nodes,
      [src(s, d(1, 'hour'))],
      { 'model.pkg.ephemeral': d(0), 'model.pkg.rollup': d(10) },
      d(80),
    );
    const head = snap(
      nodes,
      [src(s, d(60))],
      { 'model.pkg.ephemeral': d(30), 'model.pkg.rollup': d(30) },
      d(80),
    );
    const result = compare({ base, head });
    expect(result.findings[0]).toMatchObject({
      source_id: s,
      objective_minutes: 80,
      base_bound_minutes: 70,
      head_bound_minutes: 90,
    });
  });

  it('uses a conservative tie break and keeps cycles and missing schedule evidence as diagnostics', () => {
    const s = 'source.pkg.raw.events';
    const nodes = [
      exposure('exposure.pkg.dashboard', [
        'model.pkg.a',
        'model.pkg.b',
        'model.pkg.cycle',
        'model.pkg.unknown',
      ]),
      model('model.pkg.a', [s]),
      model('model.pkg.b', [s]),
      model('model.pkg.cycle', ['model.pkg.cycle']),
      model('model.pkg.unknown', [s]),
    ];
    const state = snap(nodes, [src(s)], {
      'model.pkg.a': d(1),
      'model.pkg.b': d(1),
      'model.pkg.cycle': d(1),
    });
    const result = compare({ base: state, head: state });
    expect(result.findings).toEqual([]);
    expect(result.diagnostics.map(({ reason, node_id }) => [reason, node_id])).toEqual([
      ['cycle', 'model.pkg.cycle'],
      ['missing-refresh-delay', 'model.pkg.unknown'],
      ['cycle', 'model.pkg.cycle'],
      ['missing-refresh-delay', 'model.pkg.unknown'],
    ]);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('replays independent clean, defect, and unknown labels and scores exact witnesses', () => {
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.checkerVersion).toBe('1.0.0');
    let tp = 0;
    let fp = 0;
    let fn = 0;
    const unknown: string[] = [];
    for (const item of corpus.cases) {
      const actual = compare({ base: item.base, head: item.head });
      const witnesses = actual.findings.map((f) => [
        f.exposure_id,
        f.source_id,
        f.base_route,
        f.head_route,
      ]);
      if (item.unknown) {
        unknown.push(item.id);
        expect(actual.findings).toEqual([]);
        continue;
      }
      const expected = item.expected.map((f) => [
        f.exposure_id,
        f.source_id,
        f.base_route,
        f.head_route,
      ]);
      const remaining = [...expected];
      for (const witness of witnesses) {
        const index = remaining.findIndex((row) => JSON.stringify(row) === JSON.stringify(witness));
        if (index < 0) fp++;
        else {
          tp++;
          remaining.splice(index, 1);
        }
      }
      fn += remaining.length;
    }
    expect({ tp, fp, fn, precision: tp / (tp + fp), recall: tp / (tp + fn), unknown }).toEqual({
      tp: 1,
      fp: 0,
      fn: 0,
      precision: 1,
      recall: 1,
      unknown: ['unknown-schedule'],
    });
  });
});
