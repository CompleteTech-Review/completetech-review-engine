import { describe, expect, it } from 'vitest';
import {
  compareMigrationForeignKeyMatch,
  type ForeignKeyMatchDefinition,
  type ForeignKeyMatchMode,
  type MigrationForeignKeyMatchInput,
} from '../src/migration-foreign-key-match.js';

const ref = { path: 'migrations/010.sql', line: 14 };
const otherRef = { path: 'migrations/010.sql', line: 28 };

const fk = (overrides: Partial<ForeignKeyMatchDefinition> = {}): ForeignKeyMatchDefinition => ({
  name: 'orders_customer_fk',
  source: { schema: 'sales', table: 'orders' },
  target: { schema: 'crm', table: 'customers' },
  sourceColumns: ['tenant_id', 'customer_id'],
  targetColumns: ['tenant_id', 'id'],
  match: 'SIMPLE',
  sourceColumnNullable: [false, true],
  ...overrides,
});

const base = (): MigrationForeignKeyMatchInput => ({
  before: { complete: true, foreignKeys: [fk({ match: 'SIMPLE' })] },
  after: { complete: true, foreignKeys: [fk({ match: 'FULL' })] },
  sources: [ref],
});

describe('migration foreign key match', () => {
  it('reports SIMPLE to FULL tightening with static_tool provenance and sorted sources without mutating input', () => {
    const input: MigrationForeignKeyMatchInput = {
      ...base(),
      sources: [otherRef, ref],
    };
    const snapshot = structuredClone(input);

    expect(compareMigrationForeignKeyMatch(input)).toEqual({
      conclusive: true,
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'foreign-key-match-tightened-simple-to-full',
          foreignKey: {
            name: 'orders_customer_fk',
            source: { schema: 'sales', table: 'orders' },
            target: { schema: 'crm', table: 'customers' },
            sourceColumns: ['tenant_id', 'customer_id'],
            targetColumns: ['tenant_id', 'id'],
          },
          before: 'SIMPLE',
          after: 'FULL',
          beforeNullability: 'mixed',
          afterNullability: 'mixed',
          sources: [ref, otherRef],
        },
      ],
    });
    expect(input).toEqual(snapshot);
  });

  it('reports FULL to SIMPLE loosening on composite keys', () => {
    const result = compareMigrationForeignKeyMatch({
      before: { complete: true, foreignKeys: [fk({ match: 'FULL' })] },
      after: { complete: true, foreignKeys: [fk({ match: 'SIMPLE' })] },
      sources: [ref],
    });

    expect(result.conclusive).toBe(true);
    expect(result.diagnostics).toEqual([
      {
        code: 'foreign-key-match-loosened-full-to-simple',
        foreignKey: {
          name: 'orders_customer_fk',
          source: { schema: 'sales', table: 'orders' },
          target: { schema: 'crm', table: 'customers' },
          sourceColumns: ['tenant_id', 'customer_id'],
          targetColumns: ['tenant_id', 'id'],
        },
        before: 'FULL',
        after: 'SIMPLE',
        beforeNullability: 'mixed',
        afterNullability: 'mixed',
        sources: [ref],
      },
    ]);
  });

  it('emits no diagnostics when declared match mode is unchanged', () => {
    for (const mode of ['SIMPLE', 'FULL'] as const) {
      expect(
        compareMigrationForeignKeyMatch({
          before: { complete: true, foreignKeys: [fk({ match: mode })] },
          after: { complete: true, foreignKeys: [fk({ match: mode })] },
          sources: [ref],
        }),
      ).toEqual({
        conclusive: true,
        provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
        diagnostics: [],
      });
    }
  });

  it('distinguishes explicit SIMPLE default from missing match metadata', () => {
    const missingBefore: ForeignKeyMatchDefinition = {
      name: 'orders_customer_fk',
      source: { schema: 'sales', table: 'orders' },
      target: { schema: 'crm', table: 'customers' },
      sourceColumns: ['tenant_id', 'customer_id'],
      targetColumns: ['tenant_id', 'id'],
    };

    expect(
      compareMigrationForeignKeyMatch({
        before: { complete: true, foreignKeys: [missingBefore] },
        after: { complete: true, foreignKeys: [fk({ match: 'FULL' })] },
        sources: [ref],
      }),
    ).toEqual({
      conclusive: false,
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
    });

    expect(
      compareMigrationForeignKeyMatch({
        before: { complete: true, foreignKeys: [fk({ match: 'FULL' })] },
        after: { complete: true, foreignKeys: [{ ...fk(), match: undefined }] },
        sources: [ref],
      }),
    ).toEqual({
      conclusive: false,
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
    });

    expect(
      compareMigrationForeignKeyMatch({
        before: { complete: true, foreignKeys: [missingBefore] },
        after: { complete: true, foreignKeys: [fk({ match: 'SIMPLE' })] },
        sources: [ref],
      }),
    ).toEqual({
      conclusive: false,
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
    });
  });

  it('ignores single-column foreign keys, added/removed keys, and changed targets', () => {
    const singleBefore = fk({
      name: 'single_fk',
      sourceColumns: ['customer_id'],
      targetColumns: ['id'],
      match: 'SIMPLE',
      sourceColumnNullable: [true],
    });
    const singleAfter = { ...singleBefore, match: 'FULL' as const };
    const changedTarget = fk({
      target: { schema: 'legacy', table: 'customers' },
      match: 'FULL',
    });
    const added = fk({
      name: 'invoices_fk',
      source: { schema: 'billing', table: 'invoices' },
      match: 'FULL',
    });

    expect(
      compareMigrationForeignKeyMatch({
        before: { complete: true, foreignKeys: [singleBefore, fk({ match: 'SIMPLE' })] },
        after: { complete: true, foreignKeys: [singleAfter, changedTarget, added] },
        sources: [ref],
      }),
    ).toEqual({
      conclusive: true,
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
    });
  });

  it('compares same-named constraints independently across schemas and ignores renames', () => {
    const salesBefore = fk({
      name: 'fk_customer',
      source: { schema: 'sales', table: 'orders' },
      match: 'SIMPLE',
    });
    const archiveBefore = fk({
      name: 'fk_customer',
      source: { schema: 'archive', table: 'orders' },
      match: 'SIMPLE',
    });
    const salesAfter = fk({
      name: 'renamed_sales_fk',
      source: { schema: 'sales', table: 'orders' },
      match: 'FULL',
    });
    const archiveAfter = fk({
      name: 'fk_customer',
      source: { schema: 'archive', table: 'orders' },
      match: 'SIMPLE',
    });

    const result = compareMigrationForeignKeyMatch({
      before: { complete: true, foreignKeys: [salesBefore, archiveBefore] },
      after: { complete: true, foreignKeys: [archiveAfter, salesAfter] },
      sources: [ref],
    });

    expect(result.conclusive).toBe(true);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.foreignKey.source).toEqual({ schema: 'sales', table: 'orders' });
    expect(result.diagnostics[0]?.code).toBe('foreign-key-match-tightened-simple-to-full');
  });

  it('matches consistently reordered column pairs and does not match half-swapped pairs', () => {
    const consistent = compareMigrationForeignKeyMatch({
      before: {
        complete: true,
        foreignKeys: [
          fk({
            sourceColumns: ['tenant_id', 'customer_id'],
            targetColumns: ['tenant_id', 'id'],
            sourceColumnNullable: [false, true],
            match: 'SIMPLE',
          }),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk({
            sourceColumns: ['customer_id', 'tenant_id'],
            targetColumns: ['id', 'tenant_id'],
            sourceColumnNullable: [true, false],
            match: 'FULL',
          }),
        ],
      },
      sources: [ref],
    });

    expect(consistent.conclusive).toBe(true);
    expect(consistent.diagnostics).toHaveLength(1);
    expect(consistent.diagnostics[0]?.beforeNullability).toBe('mixed');
    expect(consistent.diagnostics[0]?.afterNullability).toBe('mixed');

    const halfSwapped = compareMigrationForeignKeyMatch({
      before: { complete: true, foreignKeys: [fk({ match: 'SIMPLE' })] },
      after: {
        complete: true,
        foreignKeys: [
          fk({
            sourceColumns: ['customer_id', 'tenant_id'],
            targetColumns: ['tenant_id', 'id'],
            match: 'FULL',
          }),
        ],
      },
      sources: [ref],
    });

    expect(halfSwapped.conclusive).toBe(true);
    expect(halfSwapped.diagnostics).toEqual([]);
  });

  it('classifies mixed, all-nullable, all-not-null, and unknown column nullability accurately', () => {
    const cases: Array<{
      before?: readonly boolean[] | undefined;
      after?: readonly boolean[] | undefined;
      expectedBefore: string;
      expectedAfter: string;
    }> = [
      {
        before: [false, true],
        after: [true, false],
        expectedBefore: 'mixed',
        expectedAfter: 'mixed',
      },
      {
        before: [true, true],
        after: [false, false],
        expectedBefore: 'all-nullable',
        expectedAfter: 'all-not-null',
      },
      {
        before: undefined,
        after: [false, true],
        expectedBefore: 'unknown',
        expectedAfter: 'mixed',
      },
    ];

    for (const c of cases) {
      const result = compareMigrationForeignKeyMatch({
        before: {
          complete: true,
          foreignKeys: [fk({ match: 'SIMPLE', sourceColumnNullable: c.before })],
        },
        after: {
          complete: true,
          foreignKeys: [fk({ match: 'FULL', sourceColumnNullable: c.after })],
        },
        sources: [ref],
      });
      expect(result.diagnostics[0]?.beforeNullability).toBe(c.expectedBefore);
      expect(result.diagnostics[0]?.afterNullability).toBe(c.expectedAfter);
    }
  });

  it('produces deterministic diagnostics regardless of inventory order', () => {
    const a = fk({ name: 'a_fk', source: { schema: 'a', table: 't' }, match: 'SIMPLE' });
    const b = fk({ name: 'b_fk', source: { schema: 'b', table: 't' }, match: 'FULL' });
    const first = compareMigrationForeignKeyMatch({
      before: { complete: true, foreignKeys: [a, b] },
      after: {
        complete: true,
        foreignKeys: [
          { ...a, match: 'FULL' },
          { ...b, match: 'SIMPLE' },
        ],
      },
      sources: [ref],
    });
    const second = compareMigrationForeignKeyMatch({
      before: { complete: true, foreignKeys: [b, a] },
      after: {
        complete: true,
        foreignKeys: [
          { ...b, match: 'SIMPLE' },
          { ...a, match: 'FULL' },
        ],
      },
      sources: [ref],
    });

    expect(first).toEqual(second);
    expect(first.diagnostics.map((d) => d.foreignKey.source.schema)).toEqual(['a', 'b']);
  });

  it('returns inconclusive with no diagnostics when either inventory is incomplete', () => {
    const input = base();
    expect(
      compareMigrationForeignKeyMatch({
        ...input,
        before: { ...input.before, complete: false },
      }),
    ).toEqual({
      conclusive: false,
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
    });
    expect(
      compareMigrationForeignKeyMatch({
        ...input,
        after: { ...input.after, complete: false },
      }),
    ).toEqual({
      conclusive: false,
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
    });
  });

  it('rejects duplicate identities including reordered pairs and renamed constraints', () => {
    expect(() =>
      compareMigrationForeignKeyMatch({
        ...base(),
        before: {
          complete: true,
          foreignKeys: [
            fk({ name: 'fk_one' }),
            fk({
              name: 'fk_two',
              sourceColumns: ['customer_id', 'tenant_id'],
              targetColumns: ['id', 'tenant_id'],
            }),
          ],
        },
      }),
    ).toThrow('duplicate foreign key relationship');
  });

  it('rejects unsupported match modes', () => {
    for (const bad of ['PARTIAL', 'simple', 'full', '', 'UNKNOWN', null]) {
      expect(() =>
        compareMigrationForeignKeyMatch({
          ...base(),
          after: {
            complete: true,
            foreignKeys: [fk({ match: bad as unknown as ForeignKeyMatchMode })],
          },
        }),
      ).toThrow('invalid match mode');
    }
  });

  it('rejects malformed sources, nullability metadata, sparse arrays, and excessive bounds', () => {
    expect(() => compareMigrationForeignKeyMatch({ ...base(), sources: new Array(1) })).toThrow(
      'invalid source',
    );
    expect(() =>
      compareMigrationForeignKeyMatch({ ...base(), sources: [ref, { ...ref }] }),
    ).toThrow('invalid source');
    expect(() =>
      compareMigrationForeignKeyMatch({ ...base(), sources: [{ path: '../bad.sql', line: 1 }] }),
    ).toThrow('invalid source');
    expect(() =>
      compareMigrationForeignKeyMatch({
        ...base(),
        before: {
          complete: true,
          foreignKeys: [fk({ sourceColumnNullable: [true] })],
        },
      }),
    ).toThrow('invalid nullability');
    const sparseNullability = new Array<boolean>(2);
    sparseNullability[0] = true;
    expect(() =>
      compareMigrationForeignKeyMatch({
        ...base(),
        before: {
          complete: true,
          foreignKeys: [fk({ sourceColumnNullable: sparseNullability })],
        },
      }),
    ).toThrow('invalid nullability');
    expect(() =>
      compareMigrationForeignKeyMatch({
        ...base(),
        before: {
          complete: true,
          foreignKeys: [
            fk({
              sourceColumns: Array.from({ length: 65 }, (_, i) => `s${i}`),
              targetColumns: Array.from({ length: 65 }, (_, i) => `t${i}`),
              sourceColumnNullable: undefined,
            }),
          ],
        },
      }),
    ).toThrow('invalid foreign key columns');
    expect(() =>
      compareMigrationForeignKeyMatch({
        ...base(),
        before: {
          complete: true,
          foreignKeys: Array(10001).fill(fk()),
        },
      }),
    ).toThrow('invalid inventory');
    expect(() =>
      compareMigrationForeignKeyMatch({
        ...base(),
        before: {
          complete: true,
          foreignKeys: new Array<ForeignKeyMatchDefinition>(1),
        },
      }),
    ).toThrow('invalid foreign key');
  });
});
