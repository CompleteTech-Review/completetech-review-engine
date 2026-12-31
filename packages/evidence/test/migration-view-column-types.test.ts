import { describe, expect, it } from 'vitest';
import type { MigrationSource } from '../src/migration-column-delta.js';
import {
  compareMigrationViewColumnTypes,
  type CanonicalTypeIdentity,
  type MigrationViewColumnTypesInput,
  type ViewColumnTypeEntry,
} from '../src/migration-view-column-types.js';

const beforeSource: MigrationSource = { path: 'migrations/001_before.sql', line: 10 };
const afterSource: MigrationSource = { path: 'migrations/002_after.sql', line: 24 };

const typeId = (schema: string, name: string): CanonicalTypeIdentity => ({ schema, name });

const col = (
  name: string,
  ordinal: number,
  resolvedType: CanonicalTypeIdentity | null,
  displayType?: string,
): ViewColumnTypeEntry =>
  displayType === undefined
    ? { name, ordinal, resolvedType }
    : { name, ordinal, resolvedType, displayType };

const makeInput = (
  overrides?: Partial<MigrationViewColumnTypesInput>,
): MigrationViewColumnTypesInput => ({
  before: {
    complete: true,
    views: [
      {
        schema: 'public',
        view: 'active_users',
        complete: true,
        source: beforeSource,
        columns: [
          col('id', 1, typeId('pg_catalog', 'int8'), 'bigint'),
          col('status', 2, typeId('billing', 'user_status'), 'user_status'),
        ],
      },
    ],
  },
  after: {
    complete: true,
    views: [
      {
        schema: 'public',
        view: 'active_users',
        complete: true,
        source: afterSource,
        columns: [
          col('id', 1, typeId('pg_catalog', 'int8'), 'bigint'),
          col('status', 2, typeId('billing', 'user_status'), 'user_status'),
        ],
      },
    ],
  },
  ...overrides,
});

describe('migration view column types', () => {
  it('detects a resolved type change at the same name and position and reports both sources', () => {
    const input = makeInput({
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            source: afterSource,
            columns: [
              col('id', 1, typeId('pg_catalog', 'int4'), 'integer'),
              col('status', 2, typeId('billing', 'user_status'), 'user_status'),
            ],
          },
        ],
      },
    });
    const copy = structuredClone(input);

    const result = compareMigrationViewColumnTypes(input);

    expect(result).toEqual({
      provenance: {
        validatorVersion: '1.0.0',
        maxEvidenceLevel: 'static_tool',
      },
      diagnostics: [
        {
          code: 'view-column-type-changed',
          view: { schema: 'public', view: 'active_users' },
          column: 'id',
          ordinal: 1,
          previousType: { schema: 'pg_catalog', name: 'int8' },
          nextType: { schema: 'pg_catalog', name: 'int4' },
          previousSource: beforeSource,
          nextSource: afterSource,
        },
      ],
    });
    expect(input).toEqual(copy);
  });

  it('catches a changed canonical type schema even when display text is unchanged', () => {
    const input = makeInput({
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            source: afterSource,
            columns: [
              col('id', 1, typeId('pg_catalog', 'int8'), 'bigint'),
              col('status', 2, typeId('analytics', 'user_status'), 'user_status'),
            ],
          },
        ],
      },
    });

    const result = compareMigrationViewColumnTypes(input);

    expect(result.diagnostics).toEqual([
      {
        code: 'view-column-type-changed',
        view: { schema: 'public', view: 'active_users' },
        column: 'status',
        ordinal: 2,
        previousType: { schema: 'billing', name: 'user_status' },
        nextType: { schema: 'analytics', name: 'user_status' },
        previousSource: beforeSource,
        nextSource: afterSource,
      },
    ]);
  });

  it('treats equal resolved aliases with different display text as unchanged', () => {
    const input = makeInput({
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            source: afterSource,
            columns: [
              col('id', 1, typeId('pg_catalog', 'int8'), 'int8'),
              col('status', 2, typeId('billing', 'user_status'), 'billing.user_status'),
            ],
          },
        ],
      },
    });

    const result = compareMigrationViewColumnTypes(input);

    expect(result.diagnostics).toEqual([]);
    expect(result.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
  });

  it('ignores a reorder when column types are unchanged', () => {
    const input = makeInput({
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            source: afterSource,
            columns: [
              col('status', 1, typeId('billing', 'user_status'), 'user_status'),
              col('id', 2, typeId('pg_catalog', 'int8'), 'bigint'),
            ],
          },
        ],
      },
    });

    const result = compareMigrationViewColumnTypes(input);

    expect(result.diagnostics).toEqual([]);
  });

  it('does not flag later columns shifted by an insertion', () => {
    const input = makeInput({
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            source: afterSource,
            columns: [
              col('tenant_id', 1, typeId('pg_catalog', 'uuid'), 'uuid'),
              col('id', 2, typeId('pg_catalog', 'int4'), 'integer'),
              col('status', 3, typeId('analytics', 'user_status'), 'user_status'),
            ],
          },
        ],
      },
    });

    const result = compareMigrationViewColumnTypes(input);

    expect(result.diagnostics).toEqual([]);
  });

  it('skips comparison when resolved type is unknown on either side', () => {
    const unknownBefore = makeInput({
      before: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            source: beforeSource,
            columns: [
              col('id', 1, null, 'opaque_id'),
              col('status', 2, typeId('billing', 'user_status'), 'user_status'),
            ],
          },
        ],
      },
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            source: afterSource,
            columns: [
              col('id', 1, typeId('pg_catalog', 'int4'), 'integer'),
              col('status', 2, null, 'user_status'),
            ],
          },
        ],
      },
    });

    expect(compareMigrationViewColumnTypes(unknownBefore).diagnostics).toEqual([]);
  });

  it('excludes added and removed columns and added and dropped views', () => {
    const input = makeInput({
      before: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            source: beforeSource,
            columns: [
              col('id', 1, typeId('pg_catalog', 'int8')),
              col('removed_col', 2, typeId('pg_catalog', 'text')),
            ],
          },
          {
            schema: 'public',
            view: 'dropped_view',
            complete: true,
            source: beforeSource,
            columns: [col('id', 1, typeId('pg_catalog', 'int8'))],
          },
        ],
      },
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            source: afterSource,
            columns: [
              col('id', 1, typeId('pg_catalog', 'int8')),
              col('added_col', 2, typeId('pg_catalog', 'uuid')),
            ],
          },
          {
            schema: 'public',
            view: 'added_view',
            complete: true,
            source: afterSource,
            columns: [col('id', 1, typeId('pg_catalog', 'text'))],
          },
        ],
      },
    });

    expect(compareMigrationViewColumnTypes(input).diagnostics).toEqual([]);
  });

  it('produces identical deterministic diagnostics for reordered input across schemas', () => {
    const reportingBefore: MigrationSource = { path: 'migrations/010_reporting.sql', line: 3 };
    const reportingAfter: MigrationSource = { path: 'migrations/011_reporting.sql', line: 8 };
    const input = makeInput({
      before: {
        complete: true,
        views: [
          {
            schema: 'reporting',
            view: 'summary',
            complete: true,
            source: reportingBefore,
            columns: [
              col('total', 2, typeId('pg_catalog', 'numeric')),
              col('id', 1, typeId('pg_catalog', 'int8')),
            ],
          },
          {
            schema: 'analytics',
            view: 'summary',
            complete: true,
            source: beforeSource,
            columns: [
              col('score', 2, typeId('pg_catalog', 'int4')),
              col('id', 1, typeId('pg_catalog', 'int8')),
            ],
          },
        ],
      },
      after: {
        complete: true,
        views: [
          {
            schema: 'analytics',
            view: 'summary',
            complete: true,
            source: afterSource,
            columns: [
              col('id', 1, typeId('pg_catalog', 'text')),
              col('score', 2, typeId('pg_catalog', 'int8')),
            ],
          },
          {
            schema: 'reporting',
            view: 'summary',
            complete: true,
            source: reportingAfter,
            columns: [
              col('total', 2, typeId('custom', 'money')),
              col('id', 1, typeId('pg_catalog', 'int8')),
            ],
          },
        ],
      },
    });

    const reversed: MigrationViewColumnTypesInput = {
      before: {
        complete: true,
        views: [...input.before.views]
          .reverse()
          .map((view) => ({ ...view, columns: [...view.columns].reverse() })),
      },
      after: {
        complete: true,
        views: [...input.after.views]
          .reverse()
          .map((view) => ({ ...view, columns: [...view.columns].reverse() })),
      },
    };

    const result = compareMigrationViewColumnTypes(input);

    expect(result.diagnostics).toEqual([
      {
        code: 'view-column-type-changed',
        view: { schema: 'analytics', view: 'summary' },
        column: 'id',
        ordinal: 1,
        previousType: { schema: 'pg_catalog', name: 'int8' },
        nextType: { schema: 'pg_catalog', name: 'text' },
        previousSource: beforeSource,
        nextSource: afterSource,
      },
      {
        code: 'view-column-type-changed',
        view: { schema: 'analytics', view: 'summary' },
        column: 'score',
        ordinal: 2,
        previousType: { schema: 'pg_catalog', name: 'int4' },
        nextType: { schema: 'pg_catalog', name: 'int8' },
        previousSource: beforeSource,
        nextSource: afterSource,
      },
      {
        code: 'view-column-type-changed',
        view: { schema: 'reporting', view: 'summary' },
        column: 'total',
        ordinal: 2,
        previousType: { schema: 'pg_catalog', name: 'numeric' },
        nextType: { schema: 'custom', name: 'money' },
        previousSource: reportingBefore,
        nextSource: reportingAfter,
      },
    ]);
    expect(compareMigrationViewColumnTypes(reversed)).toEqual(result);
  });

  it('rejects ambiguous view, column, ordinal, and incomplete identities', () => {
    expect(() =>
      compareMigrationViewColumnTypes(
        makeInput({
          before: {
            complete: true,
            views: [makeInput().before.views[0]!, makeInput().before.views[0]!],
          },
        }),
      ),
    ).toThrow('duplicate view');

    expect(() =>
      compareMigrationViewColumnTypes(
        makeInput({
          after: {
            complete: true,
            views: [
              {
                schema: 'public',
                view: 'active_users',
                complete: true,
                source: afterSource,
                columns: [
                  col('id', 1, typeId('pg_catalog', 'int8')),
                  col('id', 2, typeId('pg_catalog', 'text')),
                ],
              },
            ],
          },
        }),
      ),
    ).toThrow('duplicate column');

    expect(() =>
      compareMigrationViewColumnTypes(
        makeInput({
          after: {
            complete: true,
            views: [
              {
                schema: 'public',
                view: 'active_users',
                complete: true,
                source: afterSource,
                columns: [
                  col('id', 1, typeId('pg_catalog', 'int8')),
                  col('status', 1, typeId('billing', 'user_status')),
                ],
              },
            ],
          },
        }),
      ),
    ).toThrow('duplicate ordinal');

    expect(() =>
      compareMigrationViewColumnTypes(
        makeInput({
          before: { ...makeInput().before, complete: false },
        }),
      ),
    ).toThrow('incomplete inventory');

    expect(() =>
      compareMigrationViewColumnTypes(
        makeInput({
          after: {
            complete: true,
            views: [
              {
                schema: 'public',
                view: 'active_users',
                complete: false,
                source: afterSource,
                columns: [],
              },
            ],
          },
        }),
      ),
    ).toThrow('incomplete projection');
  });

  it('rejects malformed type identities, sources, and oversized inputs', () => {
    expect(() =>
      compareMigrationViewColumnTypes(
        makeInput({
          after: {
            complete: true,
            views: [
              {
                schema: 'public',
                view: 'active_users',
                complete: true,
                source: afterSource,
                columns: [col('id', 1, typeId('', 'int8'))],
              },
            ],
          },
        }),
      ),
    ).toThrow('invalid type identity');

    expect(() =>
      compareMigrationViewColumnTypes(
        makeInput({
          after: {
            complete: true,
            views: [
              {
                schema: 'public',
                view: 'active_users',
                complete: true,
                source: { path: '../secret.sql', line: 1 },
                columns: [col('id', 1, typeId('pg_catalog', 'int8'))],
              },
            ],
          },
        }),
      ),
    ).toThrow('invalid source');

    expect(() =>
      compareMigrationViewColumnTypes(
        makeInput({
          before: {
            complete: true,
            views: Array.from({ length: 1001 }, (_, index) => ({
              schema: 'public',
              view: `view_${index}`,
              complete: true,
              source: beforeSource,
              columns: [],
            })),
          },
        }),
      ),
    ).toThrow('invalid inventory');

    expect(() =>
      compareMigrationViewColumnTypes(
        makeInput({
          before: {
            complete: true,
            views: [
              {
                schema: 'public',
                view: 'wide_view',
                complete: true,
                source: beforeSource,
                columns: Array.from({ length: 1001 }, (_, index) =>
                  col(`c${index}`, index + 1, typeId('pg_catalog', 'text')),
                ),
              },
            ],
          },
        }),
      ),
    ).toThrow('invalid projection');

    expect(() =>
      compareMigrationViewColumnTypes(
        makeInput({
          after: {
            complete: true,
            views: [
              {
                schema: 'public',
                view: 'active_users',
                complete: true,
                source: afterSource,
                columns: [col('id', 1, typeId('pg_catalog', 'a'.repeat(257)))],
              },
            ],
          },
        }),
      ),
    ).toThrow('invalid type identity');

    expect(() =>
      compareMigrationViewColumnTypes(
        makeInput({
          after: {
            complete: true,
            views: [
              {
                schema: 'public',
                view: 'active_users',
                complete: true,
                source: { path: `${'a'.repeat(513)}.sql`, line: 1 },
                columns: [col('id', 1, typeId('pg_catalog', 'int8'))],
              },
            ],
          },
        }),
      ),
    ).toThrow('invalid source');
  });
});
