import { describe, expect, it } from 'vitest';
import type { MigrationSource } from '../src/migration-column-delta.js';
import {
  traceMigrationViewTypeLineage,
  type ColumnRef,
  type ProjectionKind,
  type ViewColumnProjectionEdge,
  type ViewOutputIdentity,
} from '../src/migration-view-type-lineage.js';

const ref: MigrationSource = { path: 'migrations/010_alter_amount.sql', line: 4 };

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
  kind: ProjectionKind = 'passthrough',
): ViewColumnProjectionEdge => ({ from, to, kind });

describe('migration view type lineage', () => {
  it('traces multi-view chains with output aliases and returns deterministic witnesses', () => {
    const input = {
      changedColumn: {
        column: { schema: 'public', table: 'orders', column: 'amount' },
        previousType: 'integer',
        nextType: 'bigint',
      },
      projections: {
        complete: true,
        edges: [
          edge(
            vcol('public', 'v_orders', 'order_amount'),
            out('reporting', 'v_summary', 'gross_amount'),
          ),
          edge(tbl('public', 'orders', 'amount'), out('public', 'v_orders', 'order_amount')),
        ],
      },
      sources: [ref],
    };
    const snapshot = structuredClone(input);

    const result = traceMigrationViewTypeLineage(input);

    expect(result).toEqual({
      status: 'complete',
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'view-output-type-lineage',
          sourceColumn: { schema: 'public', table: 'orders', column: 'amount' },
          previousType: 'integer',
          nextType: 'bigint',
          output: out('public', 'v_orders', 'order_amount'),
          witness: [
            {
              from: tbl('public', 'orders', 'amount'),
              to: out('public', 'v_orders', 'order_amount'),
              kind: 'passthrough',
            },
          ],
          sources: [ref],
        },
        {
          code: 'view-output-type-lineage',
          sourceColumn: { schema: 'public', table: 'orders', column: 'amount' },
          previousType: 'integer',
          nextType: 'bigint',
          output: out('reporting', 'v_summary', 'gross_amount'),
          witness: [
            {
              from: tbl('public', 'orders', 'amount'),
              to: out('public', 'v_orders', 'order_amount'),
              kind: 'passthrough',
            },
            {
              from: vcol('public', 'v_orders', 'order_amount'),
              to: out('reporting', 'v_summary', 'gross_amount'),
              kind: 'passthrough',
            },
          ],
          sources: [ref],
        },
      ],
      uncertainties: [],
    });
    expect(input).toEqual(snapshot);
  });

  it('handles diamond graphs deterministically regardless of edge order', () => {
    const start = tbl('public', 'items', 'price');
    const edgesForward = [
      edge(start, out('public', 'v_beta', 'price')),
      edge(start, out('public', 'v_alpha', 'price')),
      edge(vcol('public', 'v_beta', 'price'), out('public', 'v_join', 'price')),
      edge(vcol('public', 'v_alpha', 'price'), out('public', 'v_join', 'price')),
    ];
    const edgesReversed = [...edgesForward].reverse();

    const forward = traceMigrationViewTypeLineage({
      changedColumn: {
        column: { schema: 'public', table: 'items', column: 'price' },
        previousType: 'numeric(10,2)',
        nextType: 'numeric(14,2)',
      },
      projections: { complete: true, edges: edgesForward },
      sources: [ref],
    });
    const reversed = traceMigrationViewTypeLineage({
      changedColumn: {
        column: { schema: 'public', table: 'items', column: 'price' },
        previousType: 'numeric(10,2)',
        nextType: 'numeric(14,2)',
      },
      projections: { complete: true, edges: edgesReversed },
      sources: [ref],
    });

    expect(forward).toEqual(reversed);
    const joinDiag = forward.diagnostics.find((d) => d.output.view === 'v_join');
    expect(joinDiag?.witness).toEqual([
      { from: start, to: out('public', 'v_alpha', 'price'), kind: 'passthrough' },
      {
        from: vcol('public', 'v_alpha', 'price'),
        to: out('public', 'v_join', 'price'),
        kind: 'passthrough',
      },
    ]);
  });

  it('terminates cleanly on cyclic references without repeating nodes', () => {
    const result = traceMigrationViewTypeLineage({
      changedColumn: {
        column: { schema: 'public', table: 'events', column: 'code' },
        previousType: 'varchar(16)',
        nextType: 'text',
      },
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

  it('ignores sibling columns and unaffected independent branches', () => {
    const result = traceMigrationViewTypeLineage({
      changedColumn: {
        column: { schema: 'public', table: 'orders', column: 'amount' },
        previousType: 'integer',
        nextType: 'bigint',
      },
      projections: {
        complete: true,
        edges: [
          edge(tbl('public', 'orders', 'status'), out('public', 'v_orders', 'status')),
          edge(tbl('public', 'customers', 'amount'), out('public', 'v_customers', 'amount')),
          edge(vcol('public', 'v_orders', 'status'), out('public', 'v_status', 'status')),
        ],
      },
      sources: [ref],
    });

    expect(result).toEqual({
      status: 'complete',
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
      uncertainties: [],
    });
  });

  it('keeps schema-qualified names distinct', () => {
    const result = traceMigrationViewTypeLineage({
      changedColumn: {
        column: { schema: 'alpha', table: 'users', column: 'id' },
        previousType: 'integer',
        nextType: 'bigint',
      },
      projections: {
        complete: true,
        edges: [
          edge(tbl('alpha', 'users', 'id'), out('alpha', 'summary', 'user_id')),
          edge(tbl('beta', 'users', 'id'), out('beta', 'summary', 'user_id')),
        ],
      },
      sources: [ref],
    });

    expect(result.diagnostics.map((d) => d.output)).toEqual([out('alpha', 'summary', 'user_id')]);
  });

  it('stops at explicit cast and computed expression barriers without marking uncertainty', () => {
    const result = traceMigrationViewTypeLineage({
      changedColumn: {
        column: { schema: 'public', table: 'orders', column: 'amount' },
        previousType: 'integer',
        nextType: 'bigint',
      },
      projections: {
        complete: true,
        edges: [
          edge(tbl('public', 'orders', 'amount'), out('public', 'v_cast', 'amount_text'), 'cast'),
          edge(
            vcol('public', 'v_cast', 'amount_text'),
            out('public', 'v_after_cast', 'amount_text'),
          ),
          edge(
            tbl('public', 'orders', 'amount'),
            out('public', 'v_computed', 'doubled_amount'),
            'computed',
          ),
          edge(
            vcol('public', 'v_computed', 'doubled_amount'),
            out('public', 'v_after_computed', 'doubled_amount'),
          ),
        ],
      },
      sources: [ref],
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
    expect(result.uncertainties).toEqual([]);
  });

  it('distinguishes missing metadata from having no dependent outputs', () => {
    const result = traceMigrationViewTypeLineage({
      changedColumn: {
        column: { schema: 'public', table: 'orders', column: 'amount' },
        previousType: 'integer',
        nextType: 'bigint',
      },
      projections: {
        complete: true,
        edges: [
          edge(
            tbl('public', 'orders', 'amount'),
            out('public', 'v_unknown', 'amount'),
            'missing-metadata',
          ),
          edge(vcol('public', 'v_unknown', 'amount'), out('public', 'v_downstream', 'amount')),
        ],
      },
      sources: [ref],
    });

    expect(result.status).toBe('uncertain');
    expect(result.diagnostics).toEqual([]);
    expect(result.uncertainties).toEqual([
      {
        code: 'missing-metadata',
        from: tbl('public', 'orders', 'amount'),
        to: out('public', 'v_unknown', 'amount'),
      },
    ]);
  });

  it('omits static_tool provenance when projection inventory is incomplete', () => {
    const result = traceMigrationViewTypeLineage({
      changedColumn: {
        column: { schema: 'public', table: 'orders', column: 'amount' },
        previousType: 'integer',
        nextType: 'bigint',
      },
      projections: {
        complete: false,
        edges: [],
      },
      sources: [ref],
    });

    expect(result.status).toBe('uncertain');
    expect(result.provenance).toEqual({ validatorVersion: '1.0.0' });
    expect(result.diagnostics).toEqual([]);
    expect(result.uncertainties).toEqual([{ code: 'incomplete-inventory' }]);
  });

  it('reports depth-limit and visit-limit uncertainty instead of silently truncating', () => {
    const depthLimited = traceMigrationViewTypeLineage({
      changedColumn: {
        column: { schema: 'public', table: 'orders', column: 'amount' },
        previousType: 'integer',
        nextType: 'bigint',
      },
      projections: {
        complete: true,
        edges: [
          edge(tbl('public', 'orders', 'amount'), out('public', 'v1', 'amount')),
          edge(vcol('public', 'v1', 'amount'), out('public', 'v2', 'amount')),
        ],
      },
      sources: [ref],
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

    const visitLimited = traceMigrationViewTypeLineage({
      changedColumn: {
        column: { schema: 'public', table: 'orders', column: 'amount' },
        previousType: 'integer',
        nextType: 'bigint',
      },
      projections: {
        complete: true,
        edges: [
          edge(tbl('public', 'orders', 'amount'), out('public', 'v1', 'amount')),
          edge(tbl('public', 'orders', 'amount'), out('public', 'v2', 'amount')),
        ],
      },
      sources: [ref],
      limits: { maxVisits: 2 },
    });

    expect(visitLimited.status).toBe('uncertain');
    expect(visitLimited.diagnostics.map((d) => d.output.view)).toEqual(['v1']);
    expect(visitLimited.uncertainties).toEqual([{ code: 'visit-limit-exceeded', maxVisits: 2 }]);
  });

  it('rejects invalid inputs, duplicate edges, unchanged types, and oversized lists', () => {
    const base = {
      changedColumn: {
        column: { schema: 'public', table: 'orders', column: 'amount' },
        previousType: 'integer',
        nextType: 'bigint',
      },
      projections: {
        complete: true,
        edges: [edge(tbl('public', 'orders', 'amount'), out('public', 'v1', 'amount'))],
      },
      sources: [ref],
    };

    expect(() => traceMigrationViewTypeLineage({ ...base, sources: [] })).toThrow('invalid input');

    expect(() =>
      traceMigrationViewTypeLineage({
        ...base,
        changedColumn: { ...base.changedColumn, nextType: 'integer' },
      }),
    ).toThrow('unchanged column type');

    expect(() =>
      traceMigrationViewTypeLineage({
        ...base,
        projections: {
          complete: true,
          edges: [base.projections.edges[0]!, base.projections.edges[0]!],
        },
      }),
    ).toThrow('conflicting projection edge');

    expect(() =>
      traceMigrationViewTypeLineage({
        ...base,
        projections: { complete: true, edges: Array(10001).fill(base.projections.edges[0]!) },
      }),
    ).toThrow('invalid projection inventory');

    expect(() =>
      traceMigrationViewTypeLineage({
        ...base,
        limits: { maxDepth: 0 },
      }),
    ).toThrow('invalid traversal limit');

    expect(() =>
      traceMigrationViewTypeLineage({
        ...base,
        limits: { maxVisits: 10001 },
      }),
    ).toThrow('invalid traversal limit');
  });
});
