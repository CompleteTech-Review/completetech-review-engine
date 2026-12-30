import { describe, expect, it } from 'vitest';
import type { ForeignKeyDefinition } from '../src/migration-foreign-key-delta.js';
import {
  compareMigrationForeignKeyTargets,
  type ForeignKeyRename,
  type MigrationForeignKeyTargetInput,
} from '../src/migration-foreign-key-targets.js';

const ref = { path: 'migrations/009.sql', line: 14 };

const fk = (overrides: Partial<ForeignKeyDefinition> = {}): ForeignKeyDefinition => ({
  name: 'orders_customer_fk',
  source: { schema: 'sales', table: 'orders' },
  target: { schema: 'crm', table: 'customers' },
  sourceColumns: ['tenant_id', 'customer_id'],
  targetColumns: ['tenant_id', 'id'],
  ...overrides,
});

const base = (
  overrides: Partial<MigrationForeignKeyTargetInput> = {},
): MigrationForeignKeyTargetInput => ({
  before: { complete: true, foreignKeys: [fk()] },
  after: { complete: true, foreignKeys: [fk()] },
  renames: [],
  sources: [ref],
  ...overrides,
});

describe('migration foreign key targets', () => {
  it('returns no diagnostics when target relation and column pairs are unchanged', () => {
    expect(compareMigrationForeignKeyTargets(base())).toEqual({
      conclusive: true,
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
    });
  });

  it('detects redirection to a different schema with the same table name', () => {
    const afterFk = fk({ target: { schema: 'legacy', table: 'customers' } });
    const result = compareMigrationForeignKeyTargets(
      base({
        after: { complete: true, foreignKeys: [afterFk] },
        sources: [
          { path: 'migrations/010.sql', line: 4 },
          { path: 'migrations/009.sql', line: 22 },
          ref,
        ],
      }),
    );
    expect(result).toEqual({
      conclusive: true,
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'redirected-foreign-key',
          before: fk(),
          after: afterFk,
          targetChanged: true,
          mappingChanged: false,
          sources: [
            ref,
            { path: 'migrations/009.sql', line: 22 },
            { path: 'migrations/010.sql', line: 4 },
          ],
        },
      ],
    });
  });

  it('detects swapped composite target columns', () => {
    const afterFk = fk({
      sourceColumns: ['tenant_id', 'customer_id'],
      targetColumns: ['id', 'tenant_id'],
    });
    const result = compareMigrationForeignKeyTargets(
      base({ after: { complete: true, foreignKeys: [afterFk] } }),
    );
    expect(result.conclusive).toBe(true);
    expect(result.diagnostics).toEqual([
      {
        code: 'redirected-foreign-key',
        before: fk(),
        after: afterFk,
        targetChanged: false,
        mappingChanged: true,
        sources: [ref],
      },
    ]);
  });

  it('detects simultaneous target relation and column mapping changes', () => {
    const afterFk = fk({
      target: { schema: 'crm', table: 'accounts' },
      sourceColumns: ['tenant_id', 'customer_id'],
      targetColumns: ['org_id', 'account_id'],
    });
    const result = compareMigrationForeignKeyTargets(
      base({ after: { complete: true, foreignKeys: [afterFk] } }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'redirected-foreign-key',
        before: fk(),
        after: afterFk,
        targetChanged: true,
        mappingChanged: true,
        sources: [ref],
      },
    ]);
  });

  it('accepts consistent pair reordering independent of declaration order', () => {
    const afterFk = fk({
      sourceColumns: ['customer_id', 'tenant_id'],
      targetColumns: ['id', 'tenant_id'],
    });
    expect(
      compareMigrationForeignKeyTargets(
        base({ after: { complete: true, foreignKeys: [afterFk] } }),
      ),
    ).toEqual({
      conclusive: true,
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
    });
  });

  it('follows a trusted constraint rename and reports both unchanged and redirected targets', () => {
    const rename: ForeignKeyRename = {
      from: { source: { schema: 'sales', table: 'orders' }, name: 'orders_customer_fk' },
      to: { source: { schema: 'sales', table: 'orders' }, name: 'orders_customer_v2_fk' },
    };

    const unchanged = fk({ name: 'orders_customer_v2_fk' });
    expect(
      compareMigrationForeignKeyTargets(
        base({ after: { complete: true, foreignKeys: [unchanged] }, renames: [rename] }),
      ),
    ).toEqual({
      conclusive: true,
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
    });

    const redirected = fk({
      name: 'orders_customer_v2_fk',
      target: { schema: 'billing', table: 'customers' },
    });
    expect(
      compareMigrationForeignKeyTargets(
        base({ after: { complete: true, foreignKeys: [redirected] }, renames: [rename] }),
      ),
    ).toEqual({
      conclusive: true,
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'redirected-foreign-key',
          before: fk(),
          after: redirected,
          renamedTo: rename.to,
          targetChanged: true,
          mappingChanged: false,
          sources: [ref],
        },
      ],
    });
  });

  it('distinguishes source constraints with the same name in different schemas', () => {
    const salesFk = fk({ source: { schema: 'sales', table: 'orders' } });
    const archiveFk = fk({
      source: { schema: 'archive', table: 'orders' },
      target: { schema: 'archive', table: 'customers' },
    });
    const archiveRedirected = fk({
      source: { schema: 'archive', table: 'orders' },
      target: { schema: 'legacy', table: 'customers' },
    });
    const result = compareMigrationForeignKeyTargets(
      base({
        before: { complete: true, foreignKeys: [salesFk, archiveFk] },
        after: { complete: true, foreignKeys: [salesFk, archiveRedirected] },
      }),
    );
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.before.source.schema).toBe('archive');
    expect(result.diagnostics[0]?.after.target).toEqual({ schema: 'legacy', table: 'customers' });
  });

  it('ignores extra action or validation properties and removed or added constraints', () => {
    const withExtras = {
      ...fk(),
      onDelete: 'CASCADE',
      onUpdate: 'RESTRICT',
      validated: false,
    } as ForeignKeyDefinition;
    const added = fk({
      name: 'orders_region_fk',
      sourceColumns: ['region_id'],
      targetColumns: ['id'],
    });
    expect(
      compareMigrationForeignKeyTargets(
        base({
          before: { complete: true, foreignKeys: [fk(), fk({ name: 'removed_fk' })] },
          after: { complete: true, foreignKeys: [withExtras, added] },
        }),
      ),
    ).toEqual({
      conclusive: true,
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
    });
  });

  it('returns inconclusive with uncertainty when either inventory is incomplete', () => {
    const redirected = fk({ target: { schema: 'legacy', table: 'customers' } });
    const beforeIncomplete = compareMigrationForeignKeyTargets(
      base({
        before: { complete: false, foreignKeys: [fk()] },
        after: { complete: true, foreignKeys: [redirected] },
      }),
    );
    expect(beforeIncomplete).toEqual({
      conclusive: false,
      uncertainty: 'incomplete-inventory',
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
    });

    const afterIncomplete = compareMigrationForeignKeyTargets(
      base({
        before: { complete: true, foreignKeys: [fk()] },
        after: { complete: false, foreignKeys: [redirected] },
      }),
    );
    expect(afterIncomplete).toEqual({
      conclusive: false,
      uncertainty: 'incomplete-inventory',
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
    });
  });

  it('rejects missing rename endpoints when both inventories are complete', () => {
    const missingFrom: ForeignKeyRename = {
      from: { source: { schema: 'sales', table: 'orders' }, name: 'absent_before_fk' },
      to: { source: { schema: 'sales', table: 'orders' }, name: 'orders_customer_fk' },
    };
    expect(() => compareMigrationForeignKeyTargets(base({ renames: [missingFrom] }))).toThrow(
      'missing rename endpoint',
    );

    const missingTo: ForeignKeyRename = {
      from: { source: { schema: 'sales', table: 'orders' }, name: 'orders_customer_fk' },
      to: { source: { schema: 'sales', table: 'orders' }, name: 'absent_after_fk' },
    };
    expect(() => compareMigrationForeignKeyTargets(base({ renames: [missingTo] }))).toThrow(
      'missing rename endpoint',
    );
  });

  it('does not fail on missing rename endpoints when an inventory is incomplete', () => {
    const missingTo: ForeignKeyRename = {
      from: { source: { schema: 'sales', table: 'orders' }, name: 'orders_customer_fk' },
      to: { source: { schema: 'sales', table: 'orders' }, name: 'absent_after_fk' },
    };
    expect(
      compareMigrationForeignKeyTargets(
        base({
          after: { complete: false, foreignKeys: [] },
          renames: [missingTo],
        }),
      ),
    ).toEqual({
      conclusive: false,
      uncertainty: 'incomplete-inventory',
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
    });
  });

  it('rejects ambiguous rename mappings and duplicate source identities', () => {
    const selfRename: ForeignKeyRename = {
      from: { source: { schema: 'sales', table: 'orders' }, name: 'orders_customer_fk' },
      to: { source: { schema: 'sales', table: 'orders' }, name: 'orders_customer_fk' },
    };
    expect(() => compareMigrationForeignKeyTargets(base({ renames: [selfRename] }))).toThrow(
      'ambiguous rename mapping',
    );

    const duplicateTarget = fk({ name: 'orders_customer_v2_fk' });
    expect(() =>
      compareMigrationForeignKeyTargets(
        base({
          before: { complete: true, foreignKeys: [fk(), duplicateTarget] },
          after: { complete: true, foreignKeys: [fk(), duplicateTarget] },
          renames: [
            {
              from: { source: { schema: 'sales', table: 'orders' }, name: 'orders_customer_fk' },
              to: { source: { schema: 'sales', table: 'orders' }, name: 'orders_customer_v2_fk' },
            },
          ],
        }),
      ),
    ).toThrow('ambiguous rename mapping');

    expect(() =>
      compareMigrationForeignKeyTargets(
        base({
          before: {
            complete: true,
            foreignKeys: [fk(), fk({ target: { schema: 'other', table: 'customers' } })],
          },
        }),
      ),
    ).toThrow('duplicate foreign key identity');
  });

  it('rejects duplicate rename sources or targets', () => {
    const otherBefore = fk({ name: 'orders_region_fk' });
    const otherAfter = fk({ name: 'orders_region_v2_fk' });
    const renamed = fk({ name: 'orders_customer_v2_fk' });

    expect(() =>
      compareMigrationForeignKeyTargets(
        base({
          before: { complete: true, foreignKeys: [fk(), otherBefore] },
          after: { complete: true, foreignKeys: [renamed, otherAfter] },
          renames: [
            {
              from: { source: { schema: 'sales', table: 'orders' }, name: 'orders_customer_fk' },
              to: { source: { schema: 'sales', table: 'orders' }, name: 'orders_customer_v2_fk' },
            },
            {
              from: { source: { schema: 'sales', table: 'orders' }, name: 'orders_customer_fk' },
              to: { source: { schema: 'sales', table: 'orders' }, name: 'orders_region_v2_fk' },
            },
          ],
        }),
      ),
    ).toThrow('ambiguous rename mapping');

    expect(() =>
      compareMigrationForeignKeyTargets(
        base({
          before: { complete: true, foreignKeys: [fk(), otherBefore] },
          after: { complete: true, foreignKeys: [renamed, otherAfter] },
          renames: [
            {
              from: { source: { schema: 'sales', table: 'orders' }, name: 'orders_customer_fk' },
              to: { source: { schema: 'sales', table: 'orders' }, name: 'orders_customer_v2_fk' },
            },
            {
              from: { source: { schema: 'sales', table: 'orders' }, name: 'orders_region_fk' },
              to: { source: { schema: 'sales', table: 'orders' }, name: 'orders_customer_v2_fk' },
            },
          ],
        }),
      ),
    ).toThrow('ambiguous rename mapping');
  });

  it('rejects invalid bounds, sparse arrays, malformed columns, and bad source locations', () => {
    expect(() => compareMigrationForeignKeyTargets(base({ sources: [] }))).toThrow('invalid input');
    expect(() => compareMigrationForeignKeyTargets(base({ sources: new Array(1) }))).toThrow(
      'invalid source',
    );
    expect(() =>
      compareMigrationForeignKeyTargets(base({ sources: [{ path: '../escape.sql', line: 1 }] })),
    ).toThrow('invalid source');
    expect(() => compareMigrationForeignKeyTargets(base({ sources: [ref, ref] }))).toThrow(
      'invalid source',
    );
    expect(() => compareMigrationForeignKeyTargets(base({ renames: new Array(1) }))).toThrow(
      'invalid rename',
    );
    expect(() =>
      compareMigrationForeignKeyTargets(
        base({ renames: Array(10001).fill(null) as unknown as ForeignKeyRename[] }),
      ),
    ).toThrow('invalid input');
    expect(() =>
      compareMigrationForeignKeyTargets(
        base({ before: { complete: true, foreignKeys: Array(10001).fill(fk()) } }),
      ),
    ).toThrow('invalid inventory');
    expect(() =>
      compareMigrationForeignKeyTargets(
        base({
          before: {
            complete: true,
            foreignKeys: [fk({ sourceColumns: ['a'], targetColumns: ['a', 'b'] })],
          },
        }),
      ),
    ).toThrow('invalid foreign key columns');
    expect(() =>
      compareMigrationForeignKeyTargets(
        base({
          before: {
            complete: true,
            foreignKeys: [fk({ sourceColumns: ['a', 'a'], targetColumns: ['x', 'y'] })],
          },
        }),
      ),
    ).toThrow('duplicate foreign key column');
    expect(() =>
      compareMigrationForeignKeyTargets(
        base({
          before: {
            complete: true,
            foreignKeys: [fk({ sourceColumns: new Array(1), targetColumns: ['id'] })],
          },
        }),
      ),
    ).toThrow('invalid foreign key');
  });

  it('orders diagnostics deterministically by source constraint identity', () => {
    const first = fk({ source: { schema: 'sales', table: 'orders' }, name: 'a_fk' });
    const second = fk({ source: { schema: 'sales', table: 'orders' }, name: 'b_fk' });
    const result = compareMigrationForeignKeyTargets(
      base({
        before: { complete: true, foreignKeys: [second, first] },
        after: {
          complete: true,
          foreignKeys: [
            fk({ ...second, target: { schema: 'other', table: 'customers' } }),
            fk({ ...first, target: { schema: 'other', table: 'customers' } }),
          ],
        },
      }),
    );
    expect(result.diagnostics.map((d) => d.before.name)).toEqual(['a_fk', 'b_fk']);
  });
});
