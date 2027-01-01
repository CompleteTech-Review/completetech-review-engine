import { describe, expect, it } from 'vitest';
import {
  compareMigrationViewSourceConvergence,
  type DirectProjection,
} from '../src/migration-view-source-convergence.js';
const table = (table: string, column: string) => ({
  kind: 'table' as const,
  schema: 'public',
  table,
  column,
});
const view = (view: string, column: string) => ({
  kind: 'view' as const,
  schema: 'public',
  view,
  column,
});
const output = (view: string, column: string) => ({ schema: 'public', view, column });
const edge = (
  from: ReturnType<typeof table> | ReturnType<typeof view>,
  toView: string,
  toColumn: string,
  ordinal = 1,
  type = 'text',
  kind: DirectProjection['kind'] = 'direct',
): DirectProjection => ({ from, to: output(toView, toColumn), ordinal, type, kind });
const source = [{ path: 'migrations/001.sql', line: 3 }];
const run = (
  before: DirectProjection[],
  after: DirectProjection[],
  extra: Record<string, unknown> = {},
) =>
  compareMigrationViewSourceConvergence({
    before: { complete: true, edges: before },
    after: { complete: true, edges: after },
    sources: source,
    ...extra,
  });
describe('migration view source convergence', () => {
  it('reports a diamond convergence with two deterministic paths', () => {
    const before = [
      edge(table('left_t', 'id'), 'v_left', 'id'),
      edge(table('right_t', 'id'), 'v_right', 'id'),
      edge(view('v_left', 'id'), 'v_report', 'left_id'),
      edge(view('v_right', 'id'), 'v_report', 'right_id'),
    ];
    const after = [
      edge(table('shared_t', 'id'), 'v_left', 'id'),
      edge(table('shared_t', 'id'), 'v_right', 'id'),
      ...before.slice(2),
    ];
    const result = run(before, after);
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.outputs).toEqual([
      output('v_left', 'id'),
      output('v_report', 'left_id'),
      output('v_report', 'right_id'),
      output('v_right', 'id'),
    ]);
    expect(result.diagnostics[0]?.witnesses).toHaveLength(2);
    expect(result.diagnostics[0]?.witnesses.map((w) => w.previousOrigin.table)).toEqual([
      'left_t',
      'right_t',
    ]);
  });
  it('detects an intermediate retarget when retained names and types stay fixed', () => {
    const before = [
      edge(table('old_a', 'id'), 'v_mid', 'id'),
      edge(view('v_mid', 'id'), 'v_out', 'stable'),
    ];
    const after = [
      edge(table('old_b', 'id'), 'v_mid', 'id'),
      edge(view('v_mid', 'id'), 'v_out', 'stable'),
    ];
    const result = run(
      [...before, edge(table('other', 'id'), 'v_other', 'stable')],
      [...after, edge(table('old_b', 'id'), 'v_other', 'stable')],
    );
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.outputs).toContainEqual(output('v_out', 'stable'));
  });
  it('does not call a source swap a convergence', () => {
    expect(
      run(
        [edge(table('a', 'id'), 'v1', 'x'), edge(table('b', 'id'), 'v2', 'x')],
        [edge(table('b', 'id'), 'v1', 'x'), edge(table('a', 'id'), 'v2', 'x')],
      ).diagnostics,
    ).toEqual([]);
  });
  it('does not flag aliases that preserve stable table column identity', () => {
    expect(
      run(
        [edge(table('old_alias', 'id'), 'v1', 'x'), edge(table('old_alias', 'id'), 'v2', 'x')],
        [edge(table('new_alias', 'id'), 'v1', 'x'), edge(table('new_alias', 'id'), 'v2', 'x')],
      ).diagnostics,
    ).toEqual([]);
  });
  it('keeps expressions and incomplete metadata inconclusive', () => {
    const result = run(
      [edge(table('a', 'id'), 'v1', 'x'), edge(table('b', 'id'), 'v2', 'x')],
      [edge(table('z', 'id'), 'v1', 'x', 1, 'text', 'computed'), edge(table('z', 'id'), 'v2', 'x')],
    );
    expect(result.status).toBe('uncertain');
    expect(result.diagnostics).toEqual([]);
    expect(
      run(
        [edge(table('a', 'id'), 'v1', 'x'), edge(table('b', 'id'), 'v2', 'x')],
        [
          edge(table('z', 'id'), 'v1', 'x', 1, 'text', 'unresolved'),
          edge(table('z', 'id'), 'v2', 'x'),
        ],
      ).uncertainties.some((u) => u.code === 'non-direct-projection'),
    ).toBe(true);
    expect(run([], [], { after: { complete: false, edges: [] } }).uncertainties).toContainEqual({
      code: 'incomplete-inventory',
      side: 'after',
    });
  });
  it('bounds cycles, traversal and diagnostic fanout', () => {
    const cycle = [edge(view('v2', 'x'), 'v1', 'x'), edge(view('v1', 'x'), 'v2', 'x')];
    expect(run(cycle, cycle).uncertainties.some((u) => u.code === 'cycle')).toBe(true);
    const many = Array.from({ length: 4 }, (_, i) => edge(table(`t${i}`, 'id'), `v${i}`, 'id'));
    const converged = many.map((e, i) => ({
      ...e,
      from: table(i < 2 ? 'shared_a' : 'shared_b', 'id'),
    }));
    expect(run(many, converged, { limits: { maxDiagnostics: 1 } }).uncertainties).toContainEqual({
      code: 'diagnostic-limit-exceeded',
      maxDiagnostics: 1,
    });
  });
});
