import { describe, expect, it } from 'vitest';
import {
  compareMigrationForeignKeyParentCoverage,
  type ForeignKeyParentCoverageConstraint,
  type MigrationForeignKeyParentCoverageInput,
  type ParentUniqueKeyDefinition,
} from '../src/migration-foreign-key-parent-coverage.js';

const sourceA = { path: 'migrations/001.sql', line: 12 };
const sourceB = { path: 'migrations/002.sql', line: 4 };

const compositeFk: ForeignKeyParentCoverageConstraint = {
  schema: 'public',
  table: 'order_items',
  name: 'fk_order_items_order',
  parent: { schema: 'public', table: 'orders' },
  columnPairs: [
    { child: 'tenant_id', parent: 'tenant_id' },
    { child: 'order_id', parent: 'id' },
  ],
};

const parentPk: ParentUniqueKeyDefinition = {
  schema: 'public',
  table: 'orders',
  name: 'orders_pkey',
  kind: 'primary-key',
  keyColumns: ['tenant_id', 'id'],
  valid: 'valid',
  uniqueness: 'immediate',
  partial: false,
  expression: false,
};

const childLookupIndex: ParentUniqueKeyDefinition = {
  schema: 'public',
  table: 'order_items',
  name: 'idx_order_items_order_unique',
  kind: 'unique-index',
  keyColumns: ['tenant_id', 'order_id'],
  valid: 'valid',
  uniqueness: 'immediate',
  partial: false,
  expression: false,
};

function makeInput(
  overrides: Partial<MigrationForeignKeyParentCoverageInput> = {},
): MigrationForeignKeyParentCoverageInput {
  return {
    before: {
      complete: true,
      foreignKeys: [compositeFk],
      parentKeys: [parentPk],
    },
    after: {
      complete: true,
      foreignKeys: [compositeFk],
      parentKeys: [],
    },
    sources: [sourceB, sourceA],
    ...overrides,
  };
}

describe('compareMigrationForeignKeyParentCoverage', () => {
  it('reports a retained foreign key that loses its last eligible parent unique key', () => {
    const input = makeInput();
    const snapshot = structuredClone(input);

    const result = compareMigrationForeignKeyParentCoverage(input);

    expect(result.conclusive).toBe(true);
    expect(result.truncated).toBe(false);
    expect(result.totalDiagnostics).toBe(1);
    expect(result.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
    expect(result.diagnostics).toHaveLength(1);
    const diagnostic = result.diagnostics[0]!;
    expect(diagnostic.code).toBe('foreign-key-parent-coverage-lost');
    if (diagnostic.code === 'foreign-key-parent-coverage-lost') {
      expect(diagnostic.foreignKey).toEqual(compositeFk);
      expect(diagnostic.beforeEligibleKeys).toEqual([
        {
          name: 'orders_pkey',
          kind: 'primary-key',
          keyColumns: ['tenant_id', 'id'],
          includedColumns: [],
        },
      ]);
      expect(diagnostic.afterIneligibleKeys).toEqual([]);
      expect(diagnostic.sources).toEqual([sourceA, sourceB]);
      expect(diagnostic.explanation).toContain('public.order_items.fk_order_items_order');
      expect(diagnostic.explanation).toContain('migrations/001.sql:12, migrations/002.sql:4');
      expect(diagnostic.explanation).toContain(
        'without predicting data violations or executing SQL',
      );
    }
    expect(input).toEqual(snapshot);
  });

  it('accepts a composite parent key declared in a different column order', () => {
    const reorderedKey: ParentUniqueKeyDefinition = {
      ...parentPk,
      name: 'orders_id_tenant_key',
      kind: 'unique-constraint',
      keyColumns: ['id', 'tenant_id'],
    };

    const result = compareMigrationForeignKeyParentCoverage(
      makeInput({
        after: {
          complete: true,
          foreignKeys: [compositeFk],
          parentKeys: [reorderedKey],
        },
      }),
    );

    expect(result).toEqual({
      conclusive: true,
      truncated: false,
      totalDiagnostics: 0,
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
    });
  });

  it('accepts an equivalent replacement unique key with a different name and kind', () => {
    const replacement: ParentUniqueKeyDefinition = {
      ...parentPk,
      name: 'ux_orders_tenant_id',
      kind: 'unique-index',
      keyColumns: ['tenant_id', 'id'],
    };

    const result = compareMigrationForeignKeyParentCoverage(
      makeInput({
        after: {
          complete: true,
          foreignKeys: [compositeFk],
          parentKeys: [replacement],
        },
      }),
    );

    expect(result.conclusive).toBe(true);
    expect(result.diagnostics).toEqual([]);
  });

  it('distinguishes extra key columns from non-key included columns', () => {
    const withIncludedColumns: ParentUniqueKeyDefinition = {
      ...parentPk,
      name: 'ux_orders_covering',
      kind: 'unique-index',
      keyColumns: ['tenant_id', 'id'],
      includedColumns: ['status', 'created_at'],
    };
    const withExtraKeyColumn: ParentUniqueKeyDefinition = {
      ...parentPk,
      name: 'ux_orders_extra_key',
      kind: 'unique-index',
      keyColumns: ['tenant_id', 'id', 'status'],
    };

    const includedResult = compareMigrationForeignKeyParentCoverage(
      makeInput({
        after: {
          complete: true,
          foreignKeys: [compositeFk],
          parentKeys: [withIncludedColumns],
        },
      }),
    );
    expect(includedResult.diagnostics).toEqual([]);

    const extraKeyResult = compareMigrationForeignKeyParentCoverage(
      makeInput({
        after: {
          complete: true,
          foreignKeys: [compositeFk],
          parentKeys: [withExtraKeyColumn],
        },
      }),
    );
    expect(extraKeyResult.conclusive).toBe(true);
    expect(extraKeyResult.diagnostics).toHaveLength(1);
    expect(extraKeyResult.diagnostics[0]?.code).toBe('foreign-key-parent-coverage-lost');
  });

  it('flags coverage loss when the replacement unique index becomes partial', () => {
    const partialReplacement: ParentUniqueKeyDefinition = {
      ...parentPk,
      name: 'ux_orders_active',
      kind: 'unique-index',
      partial: true,
    };

    const result = compareMigrationForeignKeyParentCoverage(
      makeInput({
        after: {
          complete: true,
          foreignKeys: [compositeFk],
          parentKeys: [partialReplacement],
        },
      }),
    );

    expect(result.conclusive).toBe(true);
    expect(result.diagnostics).toHaveLength(1);
    const diagnostic = result.diagnostics[0]!;
    expect(diagnostic.code).toBe('foreign-key-parent-coverage-lost');
    if (diagnostic.code === 'foreign-key-parent-coverage-lost') {
      expect(diagnostic.afterIneligibleKeys).toEqual([
        {
          name: 'ux_orders_active',
          kind: 'unique-index',
          keyColumns: ['tenant_id', 'id'],
          includedColumns: [],
          reasons: ['partial'],
        },
      ]);
    }
  });

  it('flags coverage loss when the replacement unique key becomes deferrable, invalid, or expression-based', () => {
    const deferrableKey: ParentUniqueKeyDefinition = {
      ...parentPk,
      name: 'orders_deferrable_key',
      kind: 'unique-constraint',
      uniqueness: 'deferrable',
    };
    const invalidKey: ParentUniqueKeyDefinition = {
      ...parentPk,
      name: 'orders_invalid_idx',
      kind: 'unique-index',
      valid: 'invalid',
    };
    const expressionKey: ParentUniqueKeyDefinition = {
      ...parentPk,
      name: 'orders_expr_idx',
      kind: 'unique-index',
      expression: true,
    };

    const result = compareMigrationForeignKeyParentCoverage(
      makeInput({
        after: {
          complete: true,
          foreignKeys: [compositeFk],
          parentKeys: [deferrableKey, invalidKey, expressionKey],
        },
      }),
    );

    expect(result.conclusive).toBe(true);
    expect(result.diagnostics).toHaveLength(1);
    const diagnostic = result.diagnostics[0]!;
    expect(diagnostic.code).toBe('foreign-key-parent-coverage-lost');
    if (diagnostic.code === 'foreign-key-parent-coverage-lost') {
      expect(diagnostic.afterIneligibleKeys.map((k) => [k.name, k.reasons])).toEqual([
        ['orders_deferrable_key', ['deferrable']],
        ['orders_expr_idx', ['expression']],
        ['orders_invalid_idx', ['invalid']],
      ]);
    }
  });

  it('keeps parent eligibility separate from child lookup index coverage', () => {
    const result = compareMigrationForeignKeyParentCoverage(
      makeInput({
        after: {
          complete: true,
          foreignKeys: [compositeFk],
          parentKeys: [childLookupIndex],
        },
      }),
    );

    expect(result.conclusive).toBe(true);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.code).toBe('foreign-key-parent-coverage-lost');
  });

  it('reports inconclusive when before, after, or both inventories are incomplete', () => {
    for (const [beforeComplete, afterComplete, expectedSide] of [
      [false, true, 'before'],
      [true, false, 'after'],
      [false, false, 'both'],
    ] as const) {
      const result = compareMigrationForeignKeyParentCoverage(
        makeInput({
          before: { complete: beforeComplete, foreignKeys: [compositeFk], parentKeys: [parentPk] },
          after: { complete: afterComplete, foreignKeys: [compositeFk], parentKeys: [] },
        }),
      );

      expect(result.conclusive).toBe(false);
      expect(result.truncated).toBe(false);
      expect(result.totalDiagnostics).toBe(1);
      expect(result.diagnostics).toEqual([
        {
          code: 'foreign-key-parent-inventory-incomplete',
          side: expectedSide,
          explanation: expect.stringContaining(expectedSide),
          sources: [sourceA, sourceB],
        },
      ]);
    }
  });

  it('reports unknown eligibility instead of definite loss when a matching after key has unknown attributes', () => {
    const unknownKey: ParentUniqueKeyDefinition = {
      ...parentPk,
      name: 'orders_maybe_valid',
      kind: 'unique-index',
      valid: 'unknown',
      uniqueness: 'unknown',
      partial: 'unknown',
      expression: 'unknown',
    };

    const result = compareMigrationForeignKeyParentCoverage(
      makeInput({
        after: {
          complete: true,
          foreignKeys: [compositeFk],
          parentKeys: [unknownKey],
        },
      }),
    );

    expect(result.conclusive).toBe(false);
    expect(result.diagnostics).toHaveLength(1);
    const diagnostic = result.diagnostics[0]!;
    expect(diagnostic.code).toBe('foreign-key-parent-coverage-unknown');
    if (diagnostic.code === 'foreign-key-parent-coverage-unknown') {
      expect(diagnostic.side).toBe('after');
      expect(diagnostic.unknownKeys).toEqual([
        {
          name: 'orders_maybe_valid',
          kind: 'unique-index',
          keyColumns: ['tenant_id', 'id'],
          includedColumns: [],
          reasons: [
            'validity-unknown',
            'uniqueness-unknown',
            'partial-unknown',
            'expression-unknown',
          ],
        },
      ]);
    }
  });

  it('ignores non-retained or rebound foreign keys and keeps schemas distinct', () => {
    const otherSchemaParentKey: ParentUniqueKeyDefinition = {
      ...parentPk,
      schema: 'archive',
    };
    const reboundFk: ForeignKeyParentCoverageConstraint = {
      ...compositeFk,
      columnPairs: [
        { child: 'tenant_id', parent: 'tenant_id' },
        { child: 'order_id', parent: 'order_number' },
      ],
    };

    expect(
      compareMigrationForeignKeyParentCoverage(
        makeInput({
          after: { complete: true, foreignKeys: [], parentKeys: [] },
        }),
      ).diagnostics,
    ).toEqual([]);

    expect(
      compareMigrationForeignKeyParentCoverage(
        makeInput({
          after: { complete: true, foreignKeys: [reboundFk], parentKeys: [] },
        }),
      ).diagnostics,
    ).toEqual([]);

    const wrongSchemaResult = compareMigrationForeignKeyParentCoverage(
      makeInput({
        after: {
          complete: true,
          foreignKeys: [compositeFk],
          parentKeys: [otherSchemaParentKey],
        },
      }),
    );
    expect(wrongSchemaResult.diagnostics[0]?.code).toBe('foreign-key-parent-coverage-lost');
  });

  it('produces deterministic sorted output regardless of input ordering', () => {
    const fkA: ForeignKeyParentCoverageConstraint = {
      ...compositeFk,
      table: 'a_items',
      name: 'fk_a',
    };
    const fkB: ForeignKeyParentCoverageConstraint = {
      ...compositeFk,
      table: 'b_items',
      name: 'fk_b',
    };

    const forward = compareMigrationForeignKeyParentCoverage(
      makeInput({
        before: { complete: true, foreignKeys: [fkB, fkA], parentKeys: [parentPk] },
        after: { complete: true, foreignKeys: [fkA, fkB], parentKeys: [] },
        sources: [sourceB, sourceA],
      }),
    );
    const reversed = compareMigrationForeignKeyParentCoverage(
      makeInput({
        before: { complete: true, foreignKeys: [fkA, fkB], parentKeys: [parentPk] },
        after: { complete: true, foreignKeys: [fkB, fkA], parentKeys: [] },
        sources: [sourceA, sourceB],
      }),
    );

    expect(forward).toEqual(reversed);
    expect(
      forward.diagnostics.map((d) =>
        d.code === 'foreign-key-parent-coverage-lost' ? d.foreignKey.name : d.code,
      ),
    ).toEqual(['fk_a', 'fk_b']);
  });

  it('bounds output diagnostics when more than 1000 retained foreign keys lose coverage', () => {
    const count = 1005;
    const fks: ForeignKeyParentCoverageConstraint[] = Array.from({ length: count }, (_, i) => ({
      ...compositeFk,
      name: `fk_${String(i).padStart(4, '0')}`,
    }));

    const result = compareMigrationForeignKeyParentCoverage(
      makeInput({
        before: { complete: true, foreignKeys: fks, parentKeys: [parentPk] },
        after: { complete: true, foreignKeys: fks, parentKeys: [] },
      }),
    );

    expect(result.conclusive).toBe(true);
    expect(result.truncated).toBe(true);
    expect(result.totalDiagnostics).toBe(count);
    expect(result.diagnostics).toHaveLength(1000);
  });

  it('rejects malformed, duplicate, sparse, and oversized inputs', () => {
    expect(() =>
      compareMigrationForeignKeyParentCoverage(
        null as unknown as MigrationForeignKeyParentCoverageInput,
      ),
    ).toThrow('invalid input');

    expect(() => compareMigrationForeignKeyParentCoverage(makeInput({ sources: [] }))).toThrow(
      'invalid sources',
    );

    expect(() =>
      compareMigrationForeignKeyParentCoverage(makeInput({ sources: [sourceA, sourceA] })),
    ).toThrow('duplicate source');

    expect(() =>
      compareMigrationForeignKeyParentCoverage(
        makeInput({ sources: [{ path: '../escape.sql', line: 1 }] }),
      ),
    ).toThrow('invalid source');

    expect(() =>
      compareMigrationForeignKeyParentCoverage(
        makeInput({
          before: {
            complete: true,
            foreignKeys: [compositeFk, compositeFk],
            parentKeys: [parentPk],
          },
        }),
      ),
    ).toThrow('duplicate foreign key identity');

    expect(() =>
      compareMigrationForeignKeyParentCoverage(
        makeInput({
          before: { complete: true, foreignKeys: [compositeFk], parentKeys: [parentPk, parentPk] },
        }),
      ),
    ).toThrow('duplicate parent key identity');

    expect(() =>
      compareMigrationForeignKeyParentCoverage(
        makeInput({
          before: {
            complete: true,
            foreignKeys: [
              {
                ...compositeFk,
                columnPairs: [
                  { child: 'a', parent: 'x' },
                  { child: 'a', parent: 'y' },
                ],
              },
            ],
            parentKeys: [parentPk],
          },
        }),
      ),
    ).toThrow('duplicate foreign key column');

    expect(() =>
      compareMigrationForeignKeyParentCoverage(
        makeInput({
          before: {
            complete: true,
            foreignKeys: new Array<ForeignKeyParentCoverageConstraint>(1),
            parentKeys: [parentPk],
          },
        }),
      ),
    ).toThrow('invalid foreign key');

    expect(() =>
      compareMigrationForeignKeyParentCoverage(
        makeInput({
          after: {
            complete: true,
            foreignKeys: [compositeFk],
            parentKeys: Array.from({ length: 10_001 }, (_, i) => ({
              ...parentPk,
              name: `k_${i}`,
            })),
          },
        }),
      ),
    ).toThrow('invalid inventory');

    expect(() =>
      compareMigrationForeignKeyParentCoverage(
        makeInput({
          before: {
            complete: true,
            foreignKeys: [compositeFk],
            parentKeys: [{ ...parentPk, name: 'bad\u0000name' }],
          },
        }),
      ),
    ).toThrow('invalid parent key');
  });
});
