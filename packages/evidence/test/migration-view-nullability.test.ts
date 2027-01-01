import { describe, expect, it } from 'vitest';
import type { MigrationSource } from '../src/migration-column-delta.js';
import type { ColumnRef, ViewOutputIdentity } from '../src/migration-view-type-lineage.js';
import {
  traceMigrationViewNullability,
  type NullabilityProjectionEdge,
  type NullabilityProjectionKind,
  type NullabilityState,
  type ViewOutputNullabilityEntry,
} from '../src/migration-view-nullability.js';

const ref: MigrationSource = { path: 'migrations/020_drop_not_null.sql', line: 3 };
const ref2: MigrationSource = { path: 'migrations/021_drop_customer_not_null.sql', line: 5 };

const tbl = (schema: string, table: string, column: string): ColumnRef => ({
  kind: 'table',
  schema,
  table,
  column,
});

const vcol = (schema: string, view: string, column: string): ColumnRef => ({
  kind: 'view',
  schema,
  view,
  column,
});

const out = (schema: string, view: string, column: string): ViewOutputIdentity => ({
  schema,
  view,
  column,
});

const edge = (
  from: ColumnRef,
  to: ViewOutputIdentity,
  kind: NullabilityProjectionKind = 'direct',
): NullabilityProjectionEdge => ({ from, to, kind });

const outputEntry = (
  output: ViewOutputIdentity,
  nullability: NullabilityState,
): ViewOutputNullabilityEntry => ({ output, nullability });

describe('migration view nullability', () => {
  it('traces non-null loss through a two-view chain even when names and types are unchanged', () => {
    const input = {
      changedColumns: [
        {
          column: { schema: 'public', table: 'orders', column: 'amount' },
          previousNullability: 'not-null' as const,
          nextNullability: 'nullable' as const,
        },
      ],
      beforeOutputs: {
        complete: true,
        outputs: [
          outputEntry(out('public', 'v_orders', 'amount'), 'not-null'),
          outputEntry(out('reporting', 'v_summary', 'amount'), 'not-null'),
        ],
      },
      correspondence: [],
      projections: {
        complete: true,
        edges: [
          edge(vcol('public', 'v_orders', 'amount'), out('reporting', 'v_summary', 'amount')),
          edge(tbl('public', 'orders', 'amount'), out('public', 'v_orders', 'amount')),
        ],
      },
      sources: [ref],
    };
    const snapshot = structuredClone(input);

    const result = traceMigrationViewNullability(input);

    expect(result).toEqual({
      status: 'complete',
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      changedSources: [
        {
          column: { schema: 'public', table: 'orders', column: 'amount' },
          previousNullability: 'not-null',
          nextNullability: 'nullable',
          sources: [ref],
        },
      ],
      diagnostics: [
        {
          code: 'view-output-nullability-loss',
          sourceColumn: { schema: 'public', table: 'orders', column: 'amount' },
          previousNullability: 'not-null',
          nextNullability: 'nullable',
          previousOutput: out('public', 'v_orders', 'amount'),
          output: out('public', 'v_orders', 'amount'),
          witness: [
            {
              from: tbl('public', 'orders', 'amount'),
              to: out('public', 'v_orders', 'amount'),
              kind: 'direct',
            },
          ],
          sources: [ref],
        },
        {
          code: 'view-output-nullability-loss',
          sourceColumn: { schema: 'public', table: 'orders', column: 'amount' },
          previousNullability: 'not-null',
          nextNullability: 'nullable',
          previousOutput: out('reporting', 'v_summary', 'amount'),
          output: out('reporting', 'v_summary', 'amount'),
          witness: [
            {
              from: tbl('public', 'orders', 'amount'),
              to: out('public', 'v_orders', 'amount'),
              kind: 'direct',
            },
            {
              from: vcol('public', 'v_orders', 'amount'),
              to: out('reporting', 'v_summary', 'amount'),
              kind: 'direct',
            },
          ],
          sources: [ref],
        },
      ],
      uncertainties: [],
    });
    expect(input).toEqual(snapshot);
  });

  it('handles shared upstream columns deterministically in diamond and multi-source graphs', () => {
    const start = tbl('public', 'items', 'price');
    const diamondEdges = [
      edge(start, out('public', 'v_beta', 'price')),
      edge(start, out('public', 'v_alpha', 'price')),
      edge(vcol('public', 'v_beta', 'price'), out('public', 'v_shared', 'price')),
      edge(vcol('public', 'v_alpha', 'price'), out('public', 'v_shared', 'price')),
    ];
    const base = {
      changedColumns: [
        {
          column: { schema: 'public', table: 'items', column: 'price' },
          previousNullability: 'not-null' as const,
          nextNullability: 'nullable' as const,
        },
      ],
      beforeOutputs: {
        complete: true,
        outputs: [
          outputEntry(out('public', 'v_alpha', 'price'), 'not-null'),
          outputEntry(out('public', 'v_beta', 'price'), 'not-null'),
          outputEntry(out('public', 'v_shared', 'price'), 'not-null'),
        ],
      },
      correspondence: [],
      sources: [ref],
    };

    const forward = traceMigrationViewNullability({
      ...base,
      projections: { complete: true, edges: diamondEdges },
    });
    const reversed = traceMigrationViewNullability({
      ...base,
      projections: { complete: true, edges: [...diamondEdges].reverse() },
    });

    expect(forward).toEqual(reversed);
    const sharedDiag = forward.diagnostics.find((d) => d.output.view === 'v_shared');
    expect(sharedDiag?.witness).toEqual([
      { from: start, to: out('public', 'v_alpha', 'price'), kind: 'direct' },
      {
        from: vcol('public', 'v_alpha', 'price'),
        to: out('public', 'v_shared', 'price'),
        kind: 'direct',
      },
    ]);

    const multiSource = traceMigrationViewNullability({
      changedColumns: [
        {
          column: { schema: 'public', table: 'orders', column: 'email' },
          previousNullability: 'not-null',
          nextNullability: 'nullable',
        },
        {
          column: { schema: 'public', table: 'customers', column: 'email' },
          previousNullability: 'not-null',
          nextNullability: 'nullable',
        },
      ],
      beforeOutputs: {
        complete: true,
        outputs: [outputEntry(out('public', 'v_contacts', 'email'), 'not-null')],
      },
      correspondence: [],
      projections: {
        complete: true,
        edges: [
          edge(tbl('public', 'orders', 'email'), out('public', 'v_contacts', 'email')),
          edge(tbl('public', 'customers', 'email'), out('public', 'v_contacts', 'email')),
        ],
      },
      sources: [ref2, ref],
    });

    expect(multiSource.changedSources.map((s) => `${s.column.table}.${s.column.column}`)).toEqual([
      'customers.email',
      'orders.email',
    ]);
    expect(multiSource.diagnostics.map((d) => d.sourceColumn.table)).toEqual([
      'customers',
      'orders',
    ]);
    expect(multiSource.diagnostics[0]?.sources).toEqual([ref, ref2]);
  });

  it('tracks renamed projections using explicit correspondence', () => {
    const result = traceMigrationViewNullability({
      changedColumns: [
        {
          column: { schema: 'public', table: 'orders', column: 'amount' },
          previousNullability: 'not-null',
          nextNullability: 'nullable',
        },
      ],
      beforeOutputs: {
        complete: true,
        outputs: [
          outputEntry(out('public', 'v_orders', 'order_amount'), 'not-null'),
          outputEntry(out('reporting', 'v_summary', 'gross_amount'), 'not-null'),
        ],
      },
      correspondence: [
        {
          before: out('public', 'v_orders', 'order_amount'),
          after: out('public', 'v_orders', 'total_amount'),
        },
      ],
      projections: {
        complete: true,
        edges: [
          edge(tbl('public', 'orders', 'amount'), out('public', 'v_orders', 'total_amount')),
          edge(
            vcol('public', 'v_orders', 'total_amount'),
            out('reporting', 'v_summary', 'gross_amount'),
          ),
        ],
      },
      sources: [ref],
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'view-output-nullability-loss',
        sourceColumn: { schema: 'public', table: 'orders', column: 'amount' },
        previousNullability: 'not-null',
        nextNullability: 'nullable',
        previousOutput: out('public', 'v_orders', 'order_amount'),
        output: out('public', 'v_orders', 'total_amount'),
        witness: [
          {
            from: tbl('public', 'orders', 'amount'),
            to: out('public', 'v_orders', 'total_amount'),
            kind: 'direct',
          },
        ],
        sources: [ref],
      },
      {
        code: 'view-output-nullability-loss',
        sourceColumn: { schema: 'public', table: 'orders', column: 'amount' },
        previousNullability: 'not-null',
        nextNullability: 'nullable',
        previousOutput: out('reporting', 'v_summary', 'gross_amount'),
        output: out('reporting', 'v_summary', 'gross_amount'),
        witness: [
          {
            from: tbl('public', 'orders', 'amount'),
            to: out('public', 'v_orders', 'total_amount'),
            kind: 'direct',
          },
          {
            from: vcol('public', 'v_orders', 'total_amount'),
            to: out('reporting', 'v_summary', 'gross_amount'),
            kind: 'direct',
          },
        ],
        sources: [ref],
      },
    ]);
  });

  it('does not report or propagate through an already nullable output', () => {
    const result = traceMigrationViewNullability({
      changedColumns: [
        {
          column: { schema: 'public', table: 'orders', column: 'note' },
          previousNullability: 'not-null',
          nextNullability: 'nullable',
        },
      ],
      beforeOutputs: {
        complete: true,
        outputs: [
          outputEntry(out('public', 'v_orders', 'note'), 'nullable'),
          outputEntry(out('reporting', 'v_summary', 'note'), 'not-null'),
        ],
      },
      correspondence: [],
      projections: {
        complete: true,
        edges: [
          edge(tbl('public', 'orders', 'note'), out('public', 'v_orders', 'note')),
          edge(vcol('public', 'v_orders', 'note'), out('reporting', 'v_summary', 'note')),
        ],
      },
      sources: [ref],
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
    expect(result.uncertainties).toEqual([]);
  });

  it('omits static_tool provenance when lineage or before-nullability inventory is incomplete', () => {
    const incompleteLineage = traceMigrationViewNullability({
      changedColumns: [
        {
          column: { schema: 'public', table: 'orders', column: 'amount' },
          previousNullability: 'not-null',
          nextNullability: 'nullable',
        },
      ],
      beforeOutputs: { complete: true, outputs: [] },
      correspondence: [],
      projections: { complete: false, edges: [] },
      sources: [ref],
    });

    expect(incompleteLineage.status).toBe('uncertain');
    expect(incompleteLineage.provenance).toEqual({ validatorVersion: '1.0.0' });
    expect(incompleteLineage.diagnostics).toEqual([]);
    expect(incompleteLineage.uncertainties).toEqual([
      { code: 'incomplete-inventory', inventory: 'projections' },
    ]);

    const incompleteOutputs = traceMigrationViewNullability({
      changedColumns: [
        {
          column: { schema: 'public', table: 'orders', column: 'amount' },
          previousNullability: 'not-null',
          nextNullability: 'nullable',
        },
      ],
      beforeOutputs: { complete: false, outputs: [] },
      correspondence: [],
      projections: { complete: true, edges: [] },
      sources: [ref],
    });

    expect(incompleteOutputs.status).toBe('uncertain');
    expect(incompleteOutputs.provenance).toEqual({ validatorVersion: '1.0.0' });
    expect(incompleteOutputs.uncertainties).toEqual([
      { code: 'incomplete-inventory', inventory: 'before-outputs' },
    ]);
  });

  it('terminates cleanly on cyclic view definitions without repeating nodes', () => {
    const result = traceMigrationViewNullability({
      changedColumns: [
        {
          column: { schema: 'public', table: 'events', column: 'code' },
          previousNullability: 'not-null',
          nextNullability: 'nullable',
        },
      ],
      beforeOutputs: {
        complete: true,
        outputs: [
          outputEntry(out('public', 'v_a', 'code'), 'not-null'),
          outputEntry(out('public', 'v_b', 'code'), 'not-null'),
        ],
      },
      correspondence: [],
      projections: {
        complete: true,
        edges: [
          edge(tbl('public', 'events', 'code'), out('public', 'v_a', 'code')),
          edge(vcol('public', 'v_a', 'code'), out('public', 'v_b', 'code')),
          edge(vcol('public', 'v_b', 'code'), out('public', 'v_a', 'code')),
          edge(vcol('public', 'v_b', 'code'), out('public', 'v_b', 'code')),
        ],
      },
      sources: [ref],
    });

    expect(result.status).toBe('complete');
    expect(
      result.diagnostics.map((d) => `${d.output.schema}.${d.output.view}.${d.output.column}`),
    ).toEqual(['public.v_a.code', 'public.v_b.code']);
    expect(result.uncertainties).toEqual([]);
  });

  it('keeps expressions, outer joins, and unknown transformations unassessed', () => {
    const result = traceMigrationViewNullability({
      changedColumns: [
        {
          column: { schema: 'public', table: 'orders', column: 'amount' },
          previousNullability: 'not-null',
          nextNullability: 'nullable',
        },
      ],
      beforeOutputs: {
        complete: true,
        outputs: [
          outputEntry(out('public', 'v_expr', 'amount_coalesced'), 'not-null'),
          outputEntry(out('public', 'v_outer', 'amount'), 'not-null'),
          outputEntry(out('public', 'v_unknown', 'amount'), 'not-null'),
          outputEntry(out('public', 'v_after_expr', 'amount_coalesced'), 'not-null'),
        ],
      },
      correspondence: [],
      projections: {
        complete: true,
        edges: [
          edge(
            tbl('public', 'orders', 'amount'),
            out('public', 'v_expr', 'amount_coalesced'),
            'expression',
          ),
          edge(
            vcol('public', 'v_expr', 'amount_coalesced'),
            out('public', 'v_after_expr', 'amount_coalesced'),
          ),
          edge(tbl('public', 'orders', 'amount'), out('public', 'v_outer', 'amount'), 'outer-join'),
          edge(tbl('public', 'orders', 'amount'), out('public', 'v_unknown', 'amount'), 'unknown'),
        ],
      },
      sources: [ref],
    });

    expect(result.status).toBe('uncertain');
    expect(result.diagnostics).toEqual([]);
    expect(result.uncertainties).toEqual([
      {
        code: 'unassessed-expression',
        from: tbl('public', 'orders', 'amount'),
        to: out('public', 'v_expr', 'amount_coalesced'),
      },
      {
        code: 'unassessed-outer-join',
        from: tbl('public', 'orders', 'amount'),
        to: out('public', 'v_outer', 'amount'),
      },
      {
        code: 'unassessed-transformation',
        from: tbl('public', 'orders', 'amount'),
        to: out('public', 'v_unknown', 'amount'),
      },
    ]);
  });

  it('keeps schema-qualified names distinct and reports changed sources with no dependents', () => {
    const result = traceMigrationViewNullability({
      changedColumns: [
        {
          column: { schema: 'alpha', table: 'users', column: 'id' },
          previousNullability: 'not-null',
          nextNullability: 'nullable',
        },
        {
          column: { schema: 'gamma', table: 'logs', column: 'tag' },
          previousNullability: 'not-null',
          nextNullability: 'nullable',
        },
      ],
      beforeOutputs: {
        complete: true,
        outputs: [
          outputEntry(out('alpha', 'summary', 'user_id'), 'not-null'),
          outputEntry(out('beta', 'summary', 'user_id'), 'not-null'),
        ],
      },
      correspondence: [],
      projections: {
        complete: true,
        edges: [
          edge(tbl('alpha', 'users', 'id'), out('alpha', 'summary', 'user_id')),
          edge(tbl('beta', 'users', 'id'), out('beta', 'summary', 'user_id')),
        ],
      },
      sources: [ref],
    });

    expect(result.status).toBe('complete');
    expect(result.changedSources.map((s) => `${s.column.schema}.${s.column.table}`)).toEqual([
      'alpha.users',
      'gamma.logs',
    ]);
    expect(result.diagnostics.map((d) => d.output)).toEqual([out('alpha', 'summary', 'user_id')]);
  });

  it('reports depth-limit and visit-limit uncertainties instead of silently truncating', () => {
    const base = {
      changedColumns: [
        {
          column: { schema: 'public', table: 'orders', column: 'amount' },
          previousNullability: 'not-null' as const,
          nextNullability: 'nullable' as const,
        },
      ],
      beforeOutputs: {
        complete: true,
        outputs: [
          outputEntry(out('public', 'v1', 'amount'), 'not-null'),
          outputEntry(out('public', 'v2', 'amount'), 'not-null'),
        ],
      },
      correspondence: [],
      sources: [ref],
    };

    const depthLimited = traceMigrationViewNullability({
      ...base,
      projections: {
        complete: true,
        edges: [
          edge(tbl('public', 'orders', 'amount'), out('public', 'v1', 'amount')),
          edge(vcol('public', 'v1', 'amount'), out('public', 'v2', 'amount')),
        ],
      },
      limits: { maxDepth: 1 },
    });

    expect(depthLimited.status).toBe('uncertain');
    expect(depthLimited.diagnostics.map((d) => d.output.view)).toEqual(['v1']);
    expect(depthLimited.uncertainties).toEqual([
      {
        code: 'depth-limit-exceeded',
        at: vcol('public', 'v1', 'amount'),
        maxDepth: 1,
      },
    ]);

    const visitLimited = traceMigrationViewNullability({
      ...base,
      projections: {
        complete: true,
        edges: [
          edge(tbl('public', 'orders', 'amount'), out('public', 'v1', 'amount')),
          edge(tbl('public', 'orders', 'amount'), out('public', 'v2', 'amount')),
        ],
      },
      limits: { maxVisits: 2 },
    });

    expect(visitLimited.status).toBe('uncertain');
    expect(visitLimited.diagnostics.map((d) => d.output.view)).toEqual(['v1']);
    expect(visitLimited.uncertainties).toEqual([{ code: 'visit-limit-exceeded', maxVisits: 2 }]);
  });

  it('rejects invalid inputs, conflicts, non-loss transitions, and oversized lists', () => {
    const baseEdge = edge(tbl('public', 'orders', 'amount'), out('public', 'v1', 'amount'));
    const base = {
      changedColumns: [
        {
          column: { schema: 'public', table: 'orders', column: 'amount' },
          previousNullability: 'not-null' as const,
          nextNullability: 'nullable' as const,
        },
      ],
      beforeOutputs: {
        complete: true,
        outputs: [outputEntry(out('public', 'v1', 'amount'), 'not-null')],
      },
      correspondence: [],
      projections: {
        complete: true,
        edges: [baseEdge],
      },
      sources: [ref],
    };

    expect(() => traceMigrationViewNullability({ ...base, sources: [] })).toThrow('invalid input');

    expect(() =>
      traceMigrationViewNullability({
        ...base,
        changedColumns: [
          {
            ...base.changedColumns[0]!,
            nextNullability: 'not-null' as unknown as 'nullable',
          },
        ],
      }),
    ).toThrow('invalid nullability transition');

    expect(() =>
      traceMigrationViewNullability({
        ...base,
        changedColumns: [base.changedColumns[0]!, base.changedColumns[0]!],
      }),
    ).toThrow('duplicate changed column');

    expect(() =>
      traceMigrationViewNullability({
        ...base,
        projections: { complete: true, edges: [baseEdge, baseEdge] },
      }),
    ).toThrow('conflicting projection edge');

    expect(() =>
      traceMigrationViewNullability({
        ...base,
        correspondence: [
          {
            before: out('public', 'v1', 'old_a'),
            after: out('public', 'v1', 'new_a'),
          },
          {
            before: out('public', 'v1', 'old_b'),
            after: out('public', 'v1', 'new_a'),
          },
        ],
      }),
    ).toThrow('conflicting correspondence');

    expect(() =>
      traceMigrationViewNullability({
        ...base,
        projections: { complete: true, edges: Array(10001).fill(baseEdge) },
      }),
    ).toThrow('invalid projection inventory');

    expect(() =>
      traceMigrationViewNullability({
        ...base,
        limits: { maxDepth: 0 },
      }),
    ).toThrow('invalid traversal limit');

    expect(() =>
      traceMigrationViewNullability({
        ...base,
        limits: { maxVisits: 10001 },
      }),
    ).toThrow('invalid traversal limit');
  });
});
