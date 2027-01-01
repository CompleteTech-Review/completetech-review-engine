import { describe, expect, it } from 'vitest';
import {
  compareMigrationIndexExpressionChanges,
  type IndexExpressionDefinition,
  type IndexExpressionInventory,
  type IndexExpressionKey,
  type MigrationIndexExpressionChangeInput,
} from '../src/migration-index-expression-change.js';

const source = { path: 'migrations/020_expression_indexes.sql', line: 14 };
const otherSource = { path: 'migrations/025_rewrite_indexes.sql', line: 42 };

const exprKey = (
  ordinal: number,
  expressionId: string,
  dependsOn: readonly string[] = [],
): IndexExpressionKey => ({
  ordinal,
  kind: 'expression',
  expressionId,
  dependsOn,
});

const colKey = (ordinal: number, column: string): IndexExpressionKey => ({
  ordinal,
  kind: 'column',
  column,
});

const idx = (
  schema: string,
  table: string,
  name: string,
  keys: readonly IndexExpressionKey[],
  extra: Partial<IndexExpressionDefinition> = {},
): IndexExpressionDefinition => ({
  schema,
  table,
  name,
  method: 'btree',
  keys,
  ...extra,
});

const inv = (
  indexes: readonly IndexExpressionDefinition[],
  overrides: Partial<IndexExpressionInventory> = {},
): IndexExpressionInventory => ({
  complete: true,
  normalizationVersion: 'norm-v1',
  indexes,
  ...overrides,
});

const base = (
  overrides: Partial<MigrationIndexExpressionChangeInput> = {},
): MigrationIndexExpressionChangeInput => ({
  before: inv([
    idx('app', 'users', 'idx_users_email_expr', [exprKey(1, 'expr_lower_email', ['email'])]),
  ]),
  after: inv([
    idx('app', 'users', 'idx_users_email_expr', [exprKey(1, 'expr_lower_email', ['email'])]),
  ]),
  sources: [source],
  ...overrides,
});

describe('migration index expression change comparison', () => {
  it('returns no findings and static_tool provenance for unchanged expression indexes', () => {
    const result = compareMigrationIndexExpressionChanges(base());
    expect(result).toEqual({
      provenance: {
        validatorVersion: '1.0.0',
        maxEvidenceLevel: 'static_tool',
      },
      diagnostics: [],
    });
  });

  it('catches a changed expression computation with the same name, key count and column dependencies', () => {
    const result = compareMigrationIndexExpressionChanges(
      base({
        before: inv([
          idx(
            'app',
            'users',
            'idx_users_email_expr',
            [colKey(1, 'tenant_id'), exprKey(2, 'expr_lower_email', ['email'])],
            { source },
          ),
        ]),
        after: inv([
          idx(
            'app',
            'users',
            'idx_users_email_expr',
            [colKey(1, 'tenant_id'), exprKey(2, 'expr_lower_trim_email', ['email'])],
            { source: otherSource },
          ),
        ]),
      }),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'index-expression-changed',
        schema: 'app',
        table: 'users',
        name: 'idx_users_email_expr',
        ordinal: 2,
        beforeExpressionId: 'expr_lower_email',
        afterExpressionId: 'expr_lower_trim_email',
        keyCount: 2,
        sameColumnDependencies: true,
        sources: [source],
        beforeSource: source,
        afterSource: otherSource,
      },
    ]);
  });

  it('handles multi-key indexes with multiple changed positions independently', () => {
    const result = compareMigrationIndexExpressionChanges(
      base({
        before: inv([
          idx('app', 'orders', 'idx_orders_multi', [
            colKey(1, 'tenant_id'),
            exprKey(2, 'expr_norm_code_v1', ['code']),
            exprKey(3, 'expr_bucket_day', ['created_at']),
          ]),
        ]),
        after: inv([
          idx('app', 'orders', 'idx_orders_multi', [
            colKey(1, 'tenant_id'),
            exprKey(2, 'expr_norm_code_v2', ['code']),
            exprKey(3, 'expr_bucket_hour', ['created_at']),
          ]),
        ]),
      }),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'index-expression-changed',
        schema: 'app',
        table: 'orders',
        name: 'idx_orders_multi',
        ordinal: 2,
        beforeExpressionId: 'expr_norm_code_v1',
        afterExpressionId: 'expr_norm_code_v2',
        keyCount: 3,
        sameColumnDependencies: true,
        sources: [source],
      },
      {
        code: 'index-expression-changed',
        schema: 'app',
        table: 'orders',
        name: 'idx_orders_multi',
        ordinal: 3,
        beforeExpressionId: 'expr_bucket_day',
        afterExpressionId: 'expr_bucket_hour',
        keyCount: 3,
        sameColumnDependencies: true,
        sources: [source],
      },
    ]);
  });

  it('distinguishes identical index names across different schemas', () => {
    const result = compareMigrationIndexExpressionChanges(
      base({
        before: inv([
          idx('schema_a', 'users', 'idx_email_lookup', [exprKey(1, 'expr_lower_email', ['email'])]),
          idx('schema_b', 'users', 'idx_email_lookup', [exprKey(1, 'expr_lower_email', ['email'])]),
        ]),
        after: inv([
          idx('schema_a', 'users', 'idx_email_lookup', [exprKey(1, 'expr_lower_email', ['email'])]),
          idx('schema_b', 'users', 'idx_email_lookup', [
            exprKey(1, 'expr_lower_btrim_email', ['email']),
          ]),
        ]),
      }),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'index-expression-changed',
        schema: 'schema_b',
        table: 'users',
        name: 'idx_email_lookup',
        ordinal: 1,
        beforeExpressionId: 'expr_lower_email',
        afterExpressionId: 'expr_lower_btrim_email',
        keyCount: 1,
        sameColumnDependencies: true,
        sources: [source],
      },
    ]);
  });

  it('keeps pure reordering distinguishable from a changed computation', () => {
    const result = compareMigrationIndexExpressionChanges(
      base({
        before: inv([
          idx('app', 'users', 'idx_users_composite', [
            exprKey(1, 'expr_lower_email', ['email']),
            colKey(2, 'tenant_id'),
          ]),
        ]),
        after: inv([
          idx('app', 'users', 'idx_users_composite', [
            colKey(1, 'tenant_id'),
            exprKey(2, 'expr_lower_email', ['email']),
          ]),
        ]),
      }),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'index-key-reordered',
        schema: 'app',
        table: 'users',
        name: 'idx_users_composite',
        beforeKeys: [
          { ordinal: 1, kind: 'expression', id: 'expr_lower_email' },
          { ordinal: 2, kind: 'column', id: 'tenant_id' },
        ],
        afterKeys: [
          { ordinal: 1, kind: 'column', id: 'tenant_id' },
          { ordinal: 2, kind: 'expression', id: 'expr_lower_email' },
        ],
        sources: [source],
      },
    ]);
  });

  it('keeps method change distinguishable from a changed computation', () => {
    const result = compareMigrationIndexExpressionChanges(
      base({
        before: inv([
          idx('app', 'users', 'idx_users_email_expr', [exprKey(1, 'expr_lower_email', ['email'])], {
            method: 'btree',
          }),
        ]),
        after: inv([
          idx('app', 'users', 'idx_users_email_expr', [exprKey(1, 'expr_lower_email', ['email'])], {
            method: 'hash',
          }),
        ]),
      }),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'index-method-changed',
        schema: 'app',
        table: 'users',
        name: 'idx_users_email_expr',
        beforeMethod: 'btree',
        afterMethod: 'hash',
        sources: [source],
      },
    ]);
  });

  it('keeps dropped index distinguishable from a changed computation', () => {
    const result = compareMigrationIndexExpressionChanges(
      base({
        before: inv([
          idx('app', 'users', 'idx_users_dropped', [exprKey(1, 'expr_lower_email', ['email'])]),
          idx('app', 'users', 'idx_users_kept', [exprKey(1, 'expr_lower_name', ['name'])]),
        ]),
        after: inv([
          idx('app', 'users', 'idx_users_kept', [exprKey(1, 'expr_lower_name', ['name'])]),
        ]),
      }),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'index-dropped',
        schema: 'app',
        table: 'users',
        name: 'idx_users_dropped',
        sources: [source],
      },
    ]);
  });

  it('keeps expression-to-column transition distinguishable from a changed computation', () => {
    const result = compareMigrationIndexExpressionChanges(
      base({
        before: inv([
          idx('app', 'users', 'idx_users_email_expr', [exprKey(1, 'expr_lower_email', ['email'])]),
        ]),
        after: inv([idx('app', 'users', 'idx_users_email_expr', [colKey(1, 'email')])]),
      }),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'index-key-kind-changed',
        schema: 'app',
        table: 'users',
        name: 'idx_users_email_expr',
        ordinal: 1,
        beforeKind: 'expression',
        afterKind: 'column',
        beforeId: 'expr_lower_email',
        afterId: 'email',
        sources: [source],
      },
    ]);
  });

  it('treats an unchanged expression with different source locations as unchanged', () => {
    const result = compareMigrationIndexExpressionChanges(
      base({
        before: inv([
          idx('app', 'users', 'idx_users_email_expr', [exprKey(1, 'expr_lower_email', ['email'])], {
            source: { path: 'migrations/001_init.sql', line: 10 },
          }),
        ]),
        after: inv([
          idx('app', 'users', 'idx_users_email_expr', [exprKey(1, 'expr_lower_email', ['email'])], {
            source: { path: 'migrations/099_recreate.sql', line: 88 },
          }),
        ]),
      }),
    );

    expect(result.diagnostics).toEqual([]);
  });

  it('reports normalization version mismatch and suppresses change findings', () => {
    const result = compareMigrationIndexExpressionChanges(
      base({
        before: inv(
          [idx('app', 'users', 'idx_users_email_expr', [exprKey(1, 'expr_v1', ['email'])])],
          { normalizationVersion: 'norm-v1' },
        ),
        after: inv(
          [idx('app', 'users', 'idx_users_email_expr', [exprKey(1, 'expr_v2', ['email'])])],
          { normalizationVersion: 'norm-v2' },
        ),
      }),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'index-expression-inconclusive',
        side: 'both',
        reason: 'normalization-version-mismatch',
        beforeVersion: 'norm-v1',
        afterVersion: 'norm-v2',
        sources: [source],
      },
    ]);
  });

  it('reports duplicate ordinals as inconclusive and blocks that index from comparison', () => {
    const result = compareMigrationIndexExpressionChanges(
      base({
        before: inv([
          idx('app', 'users', 'idx_users_dup_ord', [
            exprKey(1, 'expr_a', ['email']),
            exprKey(1, 'expr_b', ['name']),
          ]),
        ]),
        after: inv([
          idx('app', 'users', 'idx_users_dup_ord', [
            exprKey(1, 'expr_c', ['email']),
            exprKey(2, 'expr_b', ['name']),
          ]),
        ]),
      }),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'index-expression-inconclusive',
        side: 'before',
        reason: 'duplicate-ordinal',
        schema: 'app',
        table: 'users',
        name: 'idx_users_dup_ord',
        ordinal: 1,
        sources: [source],
      },
    ]);
  });

  it('reports incomplete inventories and suppresses change findings', () => {
    const result = compareMigrationIndexExpressionChanges(
      base({
        before: inv([], { complete: false }),
      }),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'index-expression-inventory-incomplete',
        side: 'before',
        sources: [source],
      },
    ]);
  });

  it('rejects raw SQL-like expression identifiers without echoing them', () => {
    const sqlText = "lower(coalesce(email, ''))";
    const result = compareMigrationIndexExpressionChanges(
      base({
        before: inv([
          idx('app', 'users', 'idx_users_email_expr', [exprKey(1, sqlText, ['email'])]),
        ]),
        after: inv([
          idx('app', 'users', 'idx_users_email_expr', [exprKey(1, 'expr_lower_email', ['email'])]),
        ]),
      }),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'index-expression-inconclusive',
        side: 'before',
        reason: 'invalid-expression-id',
        schema: 'app',
        table: 'users',
        name: 'idx_users_email_expr',
        ordinal: 1,
        sources: [source],
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('coalesce');
    expect(JSON.stringify(result)).not.toContain('lower(');
  });

  it('rejects malformed sources and inventories', () => {
    expect(() =>
      compareMigrationIndexExpressionChanges({
        ...base(),
        sources: [{ path: '../escape.sql', line: 1 }],
      }),
    ).toThrow('invalid source');

    expect(() =>
      compareMigrationIndexExpressionChanges({
        ...base(),
        sources: [],
      }),
    ).toThrow('invalid sources');
  });
});
