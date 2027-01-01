import { describe, expect, it } from 'vitest';
import {
  compareMigrationViewColumnFanout,
  type ViewColumnLineageEdge,
  type ViewOutputIdentity,
} from '../src/migration-view-column-fanout.js';
import type { ColumnDefinition } from '../src/migration-column-delta.js';

const col = (schema: string, table: string, column: string): ColumnDefinition => ({
  schema,
  table,
  column,
  nullable: true,
});
const out = (schema: string, view: string, column: string): ViewOutputIdentity => ({
  schema,
  view,
  column,
});
const base = (o: ViewOutputIdentity, c: ColumnDefinition): ViewColumnLineageEdge => ({
  output: o,
  source: { kind: 'base', column: { schema: c.schema, table: c.table, column: c.column } },
});
const via = (o: ViewOutputIdentity, upstream: ViewOutputIdentity): ViewColumnLineageEdge => ({
  output: o,
  source: { kind: 'view', output: upstream },
});
const src = [{ path: 'migrations/004.sql', line: 8 }];
function input(
  beforeOutputs: ViewOutputIdentity[],
  afterOutputs: ViewOutputIdentity[],
  beforeEdges: ViewColumnLineageEdge[],
  afterEdges: ViewColumnLineageEdge[],
  beforeColumns: ColumnDefinition[],
  afterColumns: ColumnDefinition[],
) {
  return {
    before: { complete: true, columns: beforeColumns },
    after: { complete: true, columns: afterColumns },
    renames: [],
    sources: src,
    beforeLineage: { complete: true, outputs: beforeOutputs, edges: beforeEdges },
    afterLineage: { complete: true, outputs: afterOutputs, edges: afterEdges },
  };
}

describe('migration view column fanout', () => {
  it('keeps one deterministic shortest witness through a diamond', () => {
    const gone = col('s', 't', 'gone');
    const a = out('s', 'a', 'x');
    const b = out('s', 'b', 'x');
    const c = out('s', 'c', 'x');
    const root = out('s', 'z', 'x');
    const outputs = [a, b, c, root];
    const edges = [base(a, gone), via(b, a), via(c, a), via(root, c), via(root, b)];
    const result = compareMigrationViewColumnFanout(
      input(outputs, outputs, edges, edges, [gone], []),
    );
    const diagnostic = result.diagnostics.find(
      (d) => d.code === 'lost-view-column-source' && d.output.view === 'z',
    );
    expect(diagnostic?.output).toEqual(root);
    expect(diagnostic?.lostSources?.[0]?.witness.map((s) => s.output.view)).toEqual([
      'z',
      'b',
      'a',
    ]);
  });

  it('keeps separate output columns of one view tied to their own origins', () => {
    const gone = col('s', 't', 'gone');
    const safe = col('s', 't', 'safe');
    const x = out('s', 'v', 'x');
    const y = out('s', 'v', 'y');
    const result = compareMigrationViewColumnFanout(
      input(
        [x, y],
        [x, y],
        [base(x, gone), base(y, safe)],
        [base(x, gone), base(y, safe)],
        [gone, safe],
        [safe],
      ),
    );
    expect(
      result.diagnostics
        .filter((d) => d.code === 'lost-view-column-source')
        .map((d) => d.output.column),
    ).toEqual(['x']);
  });

  it('keeps unrelated schemas distinct', () => {
    const gone = col('a', 't', 'id');
    const sameName = col('b', 't', 'id');
    const x = out('a', 'v', 'id');
    const y = out('b', 'v', 'id');
    const result = compareMigrationViewColumnFanout(
      input(
        [x, y],
        [x, y],
        [base(x, gone), base(y, sameName)],
        [base(x, gone), base(y, sameName)],
        [gone, sameName],
        [sameName],
      ),
    );
    expect(
      result.diagnostics
        .filter((d) => d.code === 'lost-view-column-source')
        .map((d) => d.output.schema),
    ).toEqual(['a']);
  });

  it('excludes a removed dependency explicitly redirected through an intermediate projection', () => {
    const gone = col('s', 't', 'gone');
    const kept = col('s', 't', 'kept');
    const mid = out('s', 'mid', 'x');
    const root = out('s', 'root', 'x');
    const before = [base(mid, gone), via(root, mid)];
    const after = [base(mid, kept), via(root, mid)];
    const result = compareMigrationViewColumnFanout(
      input([mid, root], [mid, root], before, after, [gone, kept], [kept]),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('reports cycles as unresolved lineage and terminates', () => {
    const a = out('s', 'a', 'x');
    const b = out('s', 'b', 'x');
    const edges = [via(a, b), via(b, a)];
    const result = compareMigrationViewColumnFanout(input([a, b], [a, b], edges, edges, [], []));
    expect(result.diagnostics.some((d) => d.code === 'unresolved-view-column-lineage')).toBe(true);
  });

  it('reports missing upstream coverage as unresolved', () => {
    const root = out('s', 'root', 'x');
    const missing = out('s', 'missing', 'x');
    const result = compareMigrationViewColumnFanout(
      input([root], [root], [via(root, missing)], [via(root, missing)], [], []),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'unresolved-view-column-lineage',
        output: root,
        witness: [{ output: root, source: { kind: 'view', output: missing } }],
      },
    ]);
  });
});
