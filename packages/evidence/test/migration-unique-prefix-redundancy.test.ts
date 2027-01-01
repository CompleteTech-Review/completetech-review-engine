import { describe, expect, it } from 'vitest';
import {
  compareMigrationUniquePrefixRedundancy,
  type MigrationUniquePrefixRedundancyInput,
  type UniquePrefixIndexDefinition,
  type UniquePrefixInventory,
} from '../src/migration-unique-prefix-redundancy.js';

const source = { path: 'migrations/021_indexes.sql', line: 8 };
const tables = [{ schema: 'app', table: 'accounts' }];
const key = (column: string, collation: string | null = null) => ({
  column,
  collation,
  operatorClass: 'text_ops',
  direction: 'asc' as const,
  nulls: 'last' as const,
});
const idx = (
  name: string,
  keys: NonNullable<UniquePrefixIndexDefinition['keys']>,
  extra: Partial<UniquePrefixIndexDefinition> = {},
): UniquePrefixIndexDefinition => ({
  schema: 'app',
  table: 'accounts',
  name,
  unique: false,
  method: 'btree',
  predicate: 'unconditional',
  keys,
  ...extra,
});
const inv = (
  indexes: readonly UniquePrefixIndexDefinition[],
  schemaTables = tables,
  complete = true,
): UniquePrefixInventory => ({ complete, tables: schemaTables, indexes });
const base = (
  overrides: Partial<MigrationUniquePrefixRedundancyInput> = {},
): MigrationUniquePrefixRedundancyInput => ({
  before: inv([idx('email_uq', [key('email')], { unique: true })]),
  after: inv([
    idx('email_uq', [key('email')], { unique: true }),
    idx('email_covering', [key('email'), key('created_at')], { includedColumns: ['status'] }),
  ]),
  sources: [source],
  ...overrides,
});

describe('migration unique prefix redundancy', () => {
  it('reports a newly added ordinary index with its unique lookup and trailing keys', () => {
    expect(compareMigrationUniquePrefixRedundancy(base()).diagnostics).toEqual([
      {
        code: 'index-unique-prefix-redundancy',
        schema: 'app',
        table: 'accounts',
        candidate: { name: 'email_covering', trailingColumns: ['created_at'] },
        uniqueLookup: { name: 'email_uq', columns: ['email'] },
        sources: [source],
      },
    ]);
  });

  it('requires the full unique key at the ordered beginning and compatible comparison semantics', () => {
    const unique = idx('uq', [key('tenant'), key('email')], { unique: true });
    const cases = [
      idx('reversed', [key('email'), key('tenant'), key('id')]),
      idx('different-collation', [key('tenant'), key('email', 'app.casefold'), key('id')]),
      idx('different-opclass', [
        key('tenant'),
        { ...key('email'), operatorClass: 'text_pattern_ops' },
      ]),
      idx('different-method', [key('tenant'), key('email')], { method: 'hash' }),
      idx('short', [key('tenant')]),
    ];
    expect(
      compareMigrationUniquePrefixRedundancy(
        base({ before: inv([unique]), after: inv([unique, ...cases]) }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('ignores partial candidates and partial unique indexes, and treats included columns as non-key data', () => {
    const partialUnique = idx('partial_uq', [key('email')], { unique: true, predicate: 'partial' });
    const partialCandidate = idx('partial_candidate', [key('email'), key('id')], {
      predicate: 'partial',
    });
    const covered = idx('covered', [key('email')], { includedColumns: ['status'] });
    const unique = idx('uq', [key('email')], { unique: true });
    expect(
      compareMigrationUniquePrefixRedundancy(
        base({
          before: inv([unique]),
          after: inv([partialUnique, partialCandidate, unique, covered]),
        }),
      ).diagnostics,
    ).toHaveLength(1);
    expect(
      compareMigrationUniquePrefixRedundancy(
        base({ before: inv([]), after: inv([partialUnique, partialCandidate]) }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('qualifies duplicate index names by schema and sorts results independent of inventory order', () => {
    const otherTables = [...tables, { schema: 'other', table: 'accounts' }];
    const entries = [
      idx('same-candidate', [key('email'), key('id')], { schema: 'other' }),
      idx('other-uq', [key('email')], { schema: 'other', unique: true }),
      idx('same-candidate', [key('email'), key('id')]),
      idx('app-uq', [key('email')], { unique: true }),
    ];
    const beforeEntries = [entries[1]!, entries[3]!];
    const result = compareMigrationUniquePrefixRedundancy(
      base({ before: inv(beforeEntries, otherTables), after: inv(entries, otherTables) }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'index-unique-prefix-redundancy',
        schema: 'app',
        table: 'accounts',
        candidate: { name: 'same-candidate', trailingColumns: ['id'] },
        uniqueLookup: { name: 'app-uq', columns: ['email'] },
        sources: [source],
      },
      {
        code: 'index-unique-prefix-redundancy',
        schema: 'other',
        table: 'accounts',
        candidate: { name: 'same-candidate', trailingColumns: ['id'] },
        uniqueLookup: { name: 'other-uq', columns: ['email'] },
        sources: [source],
      },
    ]);
    expect(
      compareMigrationUniquePrefixRedundancy(
        base({
          before: inv(beforeEntries, otherTables),
          after: inv([...entries].reverse(), otherTables),
        }),
      ).diagnostics,
    ).toEqual(result.diagnostics);
  });

  it('limits findings to retained tables and suppresses matching when inventories are incomplete', () => {
    const addedTable = [{ schema: 'new', table: 'accounts' }];
    expect(
      compareMigrationUniquePrefixRedundancy(
        base({
          before: inv([], addedTable),
          after: inv(
            [
              idx('uq', [key('email')], { unique: true }),
              idx('candidate', [key('email'), key('id')]),
            ],
            addedTable,
          ),
        }),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compareMigrationUniquePrefixRedundancy(base({ before: inv([], tables, false) })).diagnostics,
    ).toEqual([{ code: 'unique-prefix-inventory-incomplete', side: 'before', sources: [source] }]);
  });

  it('reports malformed supported metadata as inconclusive and rejects invalid bounds and sources', () => {
    const unique = idx('email_uq', [key('email')], { unique: true });
    const result = compareMigrationUniquePrefixRedundancy(
      base({ before: inv([unique]), after: inv([unique, idx('bad', [{ column: 'email' }])]) }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'unique-prefix-inconclusive',
        side: 'after',
        reason: 'missing-metadata',
        schema: 'app',
        table: 'accounts',
        name: 'bad',
        sources: [source],
      },
    ]);
    expect(() => compareMigrationUniquePrefixRedundancy(base({ sources: [] }))).toThrow(
      'invalid sources',
    );
    expect(() =>
      compareMigrationUniquePrefixRedundancy(
        base({ before: inv([], tables, true), after: inv([], [...tables, ...tables]) }),
      ),
    ).toThrow('invalid inventory');
  });

  it('accepts exact inventory and source limits and rejects the next item', () => {
    const sources = Array.from({ length: 100 }, (_, i) => ({
      path: `migrations/${i}.sql`,
      line: 1,
    }));
    const indexes = Array.from({ length: 10_000 }, (_, i) => idx(`candidate_${i}`, [key('email')]));
    expect(
      compareMigrationUniquePrefixRedundancy(
        base({ before: inv([]), after: inv(indexes), sources }),
      ).diagnostics,
    ).toEqual([]);
    expect(() =>
      compareMigrationUniquePrefixRedundancy(
        base({ before: inv([]), after: inv([...indexes, idx('over_limit', [key('email')])]) }),
      ),
    ).toThrow('invalid inventory');
    expect(() =>
      compareMigrationUniquePrefixRedundancy(
        base({ sources: [...sources, { path: 'migrations/100.sql', line: 1 }] }),
      ),
    ).toThrow('invalid sources');
  });
});
