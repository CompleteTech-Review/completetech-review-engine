import { describe, expect, it } from 'vitest';
import type { ColumnDefinition, MigrationSource } from '../src/migration-column-delta.js';
import {
  compareMigrationViewDependencies,
  type ViewDependencyEdge,
  type ViewIdentity,
} from '../src/migration-view-dependencies.js';

const col = (schema: string, table: string, column: string, nullable = true): ColumnDefinition => ({
  schema,
  table,
  column,
  nullable,
});

const view = (schema: string, name: string): ViewIdentity => ({
  schema,
  view: name,
});

const edge = (v: ViewIdentity, dependsOn: ColumnDefinition): ViewDependencyEdge => ({
  view: { schema: v.schema, view: v.view },
  dependsOn: {
    schema: dependsOn.schema,
    table: dependsOn.table,
    column: dependsOn.column,
  },
});

const ref: MigrationSource = { path: 'migrations/001.sql', line: 10 };

const baseInput = () => {
  const userId = col('public', 'users', 'id', false);
  const userEmail = col('public', 'users', 'email');
  const userLegacy = col('public', 'users', 'legacy_code');
  const activeUsers = view('public', 'active_users');

  return {
    before: {
      complete: true,
      columns: [userId, userEmail, userLegacy],
    },
    after: {
      complete: true,
      columns: [userId, userEmail],
    },
    renames: [],
    beforeDependencies: {
      complete: true,
      edges: [edge(activeUsers, userId), edge(activeUsers, userLegacy)],
    },
    afterDependencies: {
      complete: true,
      edges: [edge(activeUsers, userId), edge(activeUsers, userLegacy)],
    },
    sources: [ref],
  };
};

describe('migration view dependencies', () => {
  it('reports retained dependencies that previously resolved and now disappear', () => {
    const input = baseInput();
    const otherRef: MigrationSource = { path: 'migrations/002.sql', line: 3 };
    const snapshot = structuredClone(input);

    const result = compareMigrationViewDependencies({
      ...input,
      sources: [otherRef, ref],
    });

    expect(result).toEqual({
      provenance: {
        validatorVersion: '1.0.0',
        maxEvidenceLevel: 'static_tool',
      },
      diagnostics: [
        {
          code: 'broken-view-column-dependency',
          view: { schema: 'public', view: 'active_users' },
          column: { schema: 'public', table: 'users', column: 'legacy_code' },
          sources: [ref, otherRef],
        },
      ],
    });
    expect(input).toEqual(snapshot);
  });

  it('produces deterministic output independent of input edge ordering', () => {
    const colA = col('app', 'orders', 'old_a');
    const colB = col('app', 'orders', 'old_b');
    const viewOne = view('app', 'v_one');
    const viewTwo = view('app', 'v_two');

    const forward = compareMigrationViewDependencies({
      before: { complete: true, columns: [colA, colB] },
      after: { complete: true, columns: [] },
      renames: [],
      beforeDependencies: {
        complete: true,
        edges: [edge(viewTwo, colB), edge(viewOne, colB), edge(viewOne, colA)],
      },
      afterDependencies: {
        complete: true,
        edges: [edge(viewOne, colA), edge(viewTwo, colB), edge(viewOne, colB)],
      },
      sources: [ref],
    });

    const reversed = compareMigrationViewDependencies({
      before: { complete: true, columns: [colB, colA] },
      after: { complete: true, columns: [] },
      renames: [],
      beforeDependencies: {
        complete: true,
        edges: [edge(viewOne, colA), edge(viewOne, colB), edge(viewTwo, colB)],
      },
      afterDependencies: {
        complete: true,
        edges: [edge(viewOne, colB), edge(viewTwo, colB), edge(viewOne, colA)],
      },
      sources: [ref],
    });

    expect(forward).toEqual(reversed);
    expect(forward.diagnostics.map((d) => [d.view.view, d.column.column])).toEqual([
      ['v_one', 'old_a'],
      ['v_one', 'old_b'],
      ['v_two', 'old_b'],
    ]);
  });

  it('does not report an updated view definition that drops the removed dependency', () => {
    const input = baseInput();
    const userEmail = col('public', 'users', 'email');
    const activeUsers = view('public', 'active_users');

    const result = compareMigrationViewDependencies({
      ...input,
      afterDependencies: {
        complete: true,
        edges: [
          edge(activeUsers, col('public', 'users', 'id', false)),
          edge(activeUsers, userEmail),
        ],
      },
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('does not report a removed view whose dependency edges no longer appear in after', () => {
    const input = baseInput();

    const result = compareMigrationViewDependencies({
      ...input,
      afterDependencies: {
        complete: true,
        edges: [],
      },
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('does not report a dependency on a column covered by an explicit rename', () => {
    const userId = col('public', 'users', 'id', false);
    const oldEmail = col('public', 'users', 'email');
    const newEmail = col('public', 'users', 'primary_email');
    const v = view('public', 'user_contacts');

    const result = compareMigrationViewDependencies({
      before: { complete: true, columns: [userId, oldEmail] },
      after: { complete: true, columns: [userId, newEmail] },
      renames: [
        {
          from: { schema: 'public', table: 'users', column: 'email' },
          to: { schema: 'public', table: 'users', column: 'primary_email' },
        },
      ],
      beforeDependencies: { complete: true, edges: [edge(v, oldEmail)] },
      afterDependencies: { complete: true, edges: [edge(v, oldEmail)] },
      sources: [ref],
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('does not guess replacements when a column is dropped alongside a new column without a rename', () => {
    const oldEmail = col('public', 'users', 'email');
    const newEmail = col('public', 'users', 'primary_email');
    const v = view('public', 'user_contacts');

    const result = compareMigrationViewDependencies({
      before: { complete: true, columns: [oldEmail] },
      after: { complete: true, columns: [newEmail] },
      renames: [],
      beforeDependencies: { complete: true, edges: [edge(v, oldEmail)] },
      afterDependencies: { complete: true, edges: [edge(v, oldEmail)] },
      sources: [ref],
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'broken-view-column-dependency',
        view: { schema: 'public', view: 'user_contacts' },
        column: { schema: 'public', table: 'users', column: 'email' },
        sources: [ref],
      },
    ]);
  });

  it('keeps same names in different schemas distinct', () => {
    const colA = col('alpha', 'users', 'status');
    const colB = col('beta', 'users', 'status');
    const viewA = view('alpha', 'summary');
    const viewB = view('beta', 'summary');

    const result = compareMigrationViewDependencies({
      before: { complete: true, columns: [colA, colB] },
      after: { complete: true, columns: [colB] },
      renames: [],
      beforeDependencies: {
        complete: true,
        edges: [edge(viewA, colA), edge(viewB, colB)],
      },
      afterDependencies: {
        complete: true,
        edges: [edge(viewA, colA), edge(viewB, colB)],
      },
      sources: [ref],
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'broken-view-column-dependency',
        view: { schema: 'alpha', view: 'summary' },
        column: { schema: 'alpha', table: 'users', column: 'status' },
        sources: [ref],
      },
    ]);
  });

  it('ignores retained dependencies that did not previously resolve in before columns', () => {
    const missing = col('public', 'users', 'already_missing');
    const v = view('public', 'broken_before');

    const result = compareMigrationViewDependencies({
      before: { complete: true, columns: [col('public', 'users', 'id', false)] },
      after: { complete: true, columns: [col('public', 'users', 'id', false)] },
      renames: [],
      beforeDependencies: { complete: true, edges: [edge(v, missing)] },
      afterDependencies: { complete: true, edges: [edge(v, missing)] },
      sources: [ref],
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('ignores a newly added dependency even if the target column does not exist', () => {
    const missing = col('public', 'users', 'ghost');
    const v = view('public', 'new_dep_view');

    const result = compareMigrationViewDependencies({
      before: { complete: true, columns: [col('public', 'users', 'id', false)] },
      after: { complete: true, columns: [col('public', 'users', 'id', false)] },
      renames: [],
      beforeDependencies: { complete: true, edges: [] },
      afterDependencies: { complete: true, edges: [edge(v, missing)] },
      sources: [ref],
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('rejects incomplete column or dependency inventories', () => {
    const input = baseInput();

    expect(() =>
      compareMigrationViewDependencies({
        ...input,
        before: { ...input.before, complete: false },
      }),
    ).toThrow('incomplete inventory');

    expect(() =>
      compareMigrationViewDependencies({
        ...input,
        after: { ...input.after, complete: false },
      }),
    ).toThrow('incomplete inventory');

    expect(() =>
      compareMigrationViewDependencies({
        ...input,
        beforeDependencies: { ...input.beforeDependencies, complete: false },
      }),
    ).toThrow('incomplete dependency inventory');

    expect(() =>
      compareMigrationViewDependencies({
        ...input,
        afterDependencies: { ...input.afterDependencies, complete: false },
      }),
    ).toThrow('incomplete dependency inventory');
  });

  it('rejects duplicate or conflicting dependency edges and malformed entries', () => {
    const input = baseInput();
    const dupEdge = input.beforeDependencies.edges[0]!;

    expect(() =>
      compareMigrationViewDependencies({
        ...input,
        beforeDependencies: { complete: true, edges: [dupEdge, dupEdge] },
      }),
    ).toThrow('conflicting dependency edge');

    expect(() =>
      compareMigrationViewDependencies({
        ...input,
        afterDependencies: { complete: true, edges: [dupEdge, dupEdge] },
      }),
    ).toThrow('conflicting dependency edge');

    expect(() =>
      compareMigrationViewDependencies({
        ...input,
        beforeDependencies: { complete: true, edges: new Array<ViewDependencyEdge>(1) },
      }),
    ).toThrow('invalid dependency edge');

    expect(() =>
      compareMigrationViewDependencies({
        ...input,
        afterDependencies: {
          complete: true,
          edges: [{ view: { schema: '', view: 'v' }, dependsOn: dupEdge.dependsOn }],
        },
      }),
    ).toThrow('invalid identity');
  });

  it('enforces bounded traversal on dependency edge lists', () => {
    const input = baseInput();
    const edgeTemplate = input.beforeDependencies.edges[0]!;

    expect(() =>
      compareMigrationViewDependencies({
        ...input,
        beforeDependencies: { complete: true, edges: Array(10001).fill(edgeTemplate) },
      }),
    ).toThrow('invalid dependency inventory');

    expect(() =>
      compareMigrationViewDependencies({
        ...input,
        afterDependencies: { complete: true, edges: Array(10001).fill(edgeTemplate) },
      }),
    ).toThrow('invalid dependency inventory');
  });
});
