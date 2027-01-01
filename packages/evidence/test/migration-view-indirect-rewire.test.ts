import { describe, expect, it } from 'vitest';
import {
  compareMigrationViewIndirectRewire,
  type IndirectViewProjection,
} from '../src/migration-view-indirect-rewire.js';
import type { ViewColumnOrigin } from '../src/migration-view-column-origin-drift.js';

const table = (
  id: string,
  schema = 'sales',
  name = 'orders',
  columnId = 'table-id',
  column = 'id',
) => ({
  kind: 'direct' as const,
  source: { relation: { id, kind: 'table' as const, schema, name }, columnId, column },
});
const viewLink = (id: string, schema: string, name: string, columnId: string, column: string) => ({
  kind: 'direct' as const,
  source: { relation: { id, kind: 'view' as const, schema, name }, columnId, column },
});
const col = (id: string, name: string, origin: ViewColumnOrigin, ordinal = 1) => ({
  id,
  name,
  ordinal,
  type: 'text',
  origin,
});
const projection = (
  schema: string,
  view: string,
  id: string,
  columns: ReturnType<typeof col>[],
): IndirectViewProjection => ({
  schema,
  view,
  complete: true,
  source: { path: 'migrations/001.sql', line: 1 },
  columns,
});
const input = (before: IndirectViewProjection[], after: IndirectViewProjection[]) => ({
  before: { complete: true, views: before },
  after: { complete: true, views: after },
});

describe('migration view indirect rewire', () => {
  it('reports both consumers of a shared intermediate view with complete deterministic chains', () => {
    const build = (terminalId: string) => [
      projection('public', 'inner', 'inner-id', [col('inner-col', 'id', table(terminalId))]),
      projection('public', 'consumer_a', 'a-id', [
        col('a-col', 'id', viewLink('inner-id', 'public', 'inner', 'inner-col', 'id')),
      ]),
      projection('public', 'consumer_b', 'b-id', [
        col('b-col', 'id', viewLink('inner-id', 'public', 'inner', 'inner-col', 'id')),
      ]),
    ];
    const result = compareMigrationViewIndirectRewire(
      input(build('table-old'), build('table-new')),
    );
    expect(result.diagnostics.map((d) => d.view.view)).toEqual(['consumer_a', 'consumer_b']);
    expect(result.diagnostics[0]?.previousTerminalOrigin.relation.id).toBe('table-old');
    expect(result.diagnostics[0]?.previousChain.map((hop) => hop.view.view)).toEqual([
      'consumer_a',
      'inner',
    ]);
  });

  it('uses schema and stable relation identities to resolve same-named views', () => {
    const before = [
      projection('one', 'inner', 'inner-one', [col('c', 'id', table('old'))]),
      projection('two', 'inner', 'inner-two', [col('c', 'id', table('old'))]),
      projection('public', 'consumer', 'consumer', [
        col('out', 'id', viewLink('inner-two', 'two', 'inner', 'c', 'id')),
      ]),
    ];
    const after = before.map((v) =>
      v.schema === 'two' ? { ...v, columns: [col('c', 'id', table('new'))] } : v,
    );
    const result = compareMigrationViewIndirectRewire(input(before, after));
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.nextTerminalOrigin.relation.id).toBe('new');
  });

  it('suppresses direct changes and intermediate renames that preserve the terminal origin', () => {
    const before = [
      projection('public', 'inner', 'inner', [col('ic', 'old_name', table('stable'))]),
      projection('public', 'outer', 'outer', [
        col('oc', 'id', viewLink('inner', 'public', 'inner', 'ic', 'old_name')),
      ]),
    ];
    const after = [
      projection('public', 'inner', 'inner', [
        col('ic', 'new_name', table('stable', 'renamed', 'renamed_table')),
      ]),
      projection('public', 'outer', 'outer', [
        col('oc', 'id', viewLink('inner', 'public', 'inner', 'ic', 'new_name')),
      ]),
    ];
    expect(compareMigrationViewIndirectRewire(input(before, after)).diagnostics).toEqual([]);
    expect(
      compareMigrationViewIndirectRewire(
        input(
          [projection('public', 'direct', 'd', [col('d', 'id', table('old'))])],
          [projection('public', 'direct', 'd', [col('d', 'id', table('new'))])],
        ),
      ).diagnostics,
    ).toEqual([]);
  });

  it('leaves computed, unresolved, missing, cyclic, and over-bound paths inconclusive', () => {
    const inner = projection('public', 'inner', 'inner', [col('ic', 'id', table('old'))]);
    const outputs = [
      col('computed', 'computed', { kind: 'computed' }, 1),
      col('missing', 'missing', viewLink('absent', 'public', 'absent', 'x', 'x'), 2),
      col('cycle', 'cycle', viewLink('outer', 'public', 'outer', 'cycle', 'cycle'), 3),
      col('unresolved', 'unresolved', { kind: 'unresolved' }, 4),
    ];
    const oldOuter = projection('public', 'outer', 'outer', outputs);
    const newOuter = {
      ...oldOuter,
      columns: outputs.map((c) =>
        c.id === 'computed' || c.id === 'unresolved'
          ? c
          : { ...c, origin: viewLink('inner', 'public', 'inner', 'ic', 'id') },
      ),
    };
    const cycBefore = projection('public', 'outer', 'outer', [
      col('cycle', 'cycle', viewLink('outer', 'public', 'outer', 'cycle', 'cycle')),
    ]);
    const cycAfter = {
      ...cycBefore,
      columns: [col('cycle', 'cycle', viewLink('outer', 'public', 'outer', 'cycle', 'cycle'))],
    };
    expect(
      compareMigrationViewIndirectRewire(
        input(
          [inner, oldOuter],
          [projection('public', 'inner', 'inner', [col('ic', 'id', table('new'))]), newOuter],
        ),
      ).diagnostics,
    ).toEqual([]);
    expect(compareMigrationViewIndirectRewire(input([cycBefore], [cycAfter])).diagnostics).toEqual(
      [],
    );
    const chain = Array.from({ length: 34 }, (_, i) => {
      const origin =
        i === 33 ? table('old') : viewLink(`id${i + 1}`, 'public', `v${i + 1}`, `c${i + 1}`, 'id');
      return projection('public', `v${i}`, `id${i}`, [col(`c${i}`, 'id', origin)]);
    });
    const changedChain = chain.map((view, i) =>
      i === 33
        ? { ...view, columns: [col('c33', 'id', table('new'))] }
        : i === 0
          ? view
          : { ...view, columns: [col(`c${i}`, `renamed${i}`, view.columns[0]!.origin)] },
    );
    expect(compareMigrationViewIndirectRewire(input(chain, changedChain)).diagnostics).toEqual([]);
  });
});
