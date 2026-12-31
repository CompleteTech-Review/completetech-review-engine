import { describe, expect, it } from 'vitest';
import type { ColumnDefinition, MigrationSource } from '../src/migration-column-delta.js';
import {
  compareMigrationTransitiveViewImpact,
  type ViewDependencyEdge,
  type ViewIdentity,
  type ViewToViewDependencyEdge,
} from '../src/migration-transitive-view-impact.js';

const col = (schema: string, table: string, column: string): ColumnDefinition => ({
  schema,
  table,
  column,
  nullable: true,
});
const view = (schema: string, name: string): ViewIdentity => ({ schema, view: name });
const baseEdge = (v: ViewIdentity, dependsOn: ColumnDefinition): ViewDependencyEdge => ({
  view: v,
  dependsOn: { schema: dependsOn.schema, table: dependsOn.table, column: dependsOn.column },
});
const viewEdge = (view: ViewIdentity, dependsOn: ViewIdentity): ViewToViewDependencyEdge => ({
  view,
  dependsOn,
});
const source: MigrationSource = { path: 'migrations/001.sql', line: 7 };

function setup() {
  const missing = col('data', 'records', 'legacy');
  const root = view('data', 'root');
  const input = {
    before: { complete: true, columns: [missing] },
    after: { complete: true, columns: [] },
    renames: [],
    beforeDependencies: { complete: true, edges: [baseEdge(root, missing)] },
    afterDependencies: { complete: true, edges: [baseEdge(root, missing)] },
    sources: [source],
    beforeViewDependencies: { complete: true, edges: [] as ViewToViewDependencyEdge[] },
    afterViewDependencies: { complete: true, edges: [] as ViewToViewDependencyEdge[] },
  };
  return { input, root, missing };
}

describe('migration transitive view impact', () => {
  it('reports indirect dependents once per root with a deterministic shortest diamond witness', () => {
    const { input, root } = setup();
    const left = view('data', 'left');
    const right = view('data', 'right');
    const leaf = view('data', 'leaf');
    const edges = [
      viewEdge(left, root),
      viewEdge(right, root),
      viewEdge(leaf, right),
      viewEdge(leaf, left),
    ];

    const result = compareMigrationTransitiveViewImpact({
      ...input,
      beforeViewDependencies: { complete: true, edges },
      afterViewDependencies: { complete: true, edges: [...edges].reverse() },
    });

    expect(result.diagnostics).toHaveLength(1);
    expect(result.impacts).toEqual([
      {
        code: 'potentially-affected-view',
        root: {
          view: root,
          column: { schema: 'data', table: 'records', column: 'legacy' },
          sources: [source],
        },
        view: leaf,
        witness: [root, left, leaf],
      },
      {
        code: 'potentially-affected-view',
        root: {
          view: root,
          column: { schema: 'data', table: 'records', column: 'legacy' },
          sources: [source],
        },
        view: left,
        witness: [root, left],
      },
      {
        code: 'potentially-affected-view',
        root: {
          view: root,
          column: { schema: 'data', table: 'records', column: 'legacy' },
          sources: [source],
        },
        view: right,
        witness: [root, right],
      },
    ]);
    expect(result.traversalComplete).toBe(true);
  });

  it('terminates on cycles and keeps same-named views in separate schemas distinct', () => {
    const { input, root } = setup();
    const alpha = view('alpha', 'shared');
    const beta = view('beta', 'shared');
    const edges = [viewEdge(alpha, root), viewEdge(beta, alpha), viewEdge(alpha, beta)];
    const result = compareMigrationTransitiveViewImpact({
      ...input,
      beforeViewDependencies: { complete: true, edges },
      afterViewDependencies: { complete: true, edges },
    });
    expect(result.impacts.map(({ view: affected }) => affected)).toEqual([alpha, beta]);
    expect(result.impacts[1]?.witness).toEqual([root, alpha, beta]);
  });

  it('omits dependents whose downstream edge was removed and marks incomplete inventory', () => {
    const { input, root } = setup();
    const downstream = view('data', 'downstream');
    const edge = viewEdge(downstream, root);
    const result = compareMigrationTransitiveViewImpact({
      ...input,
      beforeViewDependencies: { complete: false, edges: [edge] },
      afterViewDependencies: { complete: true, edges: [] },
    });
    expect(result.impacts).toEqual([]);
    expect(result.traversalComplete).toBe(false);
  });

  it('does not traverse a downstream dependency removed from a complete after inventory', () => {
    const { input, root } = setup();
    const downstream = view('data', 'downstream');
    const edge = viewEdge(downstream, root);
    const result = compareMigrationTransitiveViewImpact({
      ...input,
      beforeViewDependencies: { complete: true, edges: [edge] },
      afterViewDependencies: { complete: true, edges: [] },
    });
    expect(result.impacts).toEqual([]);
    expect(result.traversalComplete).toBe(true);
  });

  it('preserves direct comparison rename behavior and does not seed a renamed column as broken', () => {
    const before = col('data', 'records', 'old_name');
    const after = col('data', 'records', 'new_name');
    const root = view('data', 'root');
    const downstream = view('data', 'downstream');
    const edge = viewEdge(downstream, root);
    const result = compareMigrationTransitiveViewImpact({
      before: { complete: true, columns: [before] },
      after: { complete: true, columns: [after] },
      renames: [
        {
          from: { schema: 'data', table: 'records', column: 'old_name' },
          to: { schema: 'data', table: 'records', column: 'new_name' },
        },
      ],
      beforeDependencies: { complete: true, edges: [baseEdge(root, before)] },
      afterDependencies: { complete: true, edges: [baseEdge(root, before)] },
      sources: [source],
      beforeViewDependencies: { complete: true, edges: [edge] },
      afterViewDependencies: { complete: true, edges: [edge] },
    });
    expect(result.diagnostics).toEqual([]);
    expect(result.impacts).toEqual([]);
  });

  it('rejects oversized view edge inventories', () => {
    const { input } = setup();
    const duplicate = viewEdge(view('data', 'downstream'), view('data', 'root'));
    expect(() =>
      compareMigrationTransitiveViewImpact({
        ...input,
        beforeViewDependencies: { complete: true, edges: Array(10001).fill(duplicate) },
      }),
    ).toThrow('invalid view dependency inventory');
  });
});
