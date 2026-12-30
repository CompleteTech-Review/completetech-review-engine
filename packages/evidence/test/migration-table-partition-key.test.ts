import { describe, expect, it } from 'vitest';
import {
  compareMigrationTablePartitionKey,
  type MigrationTablePartitionKeyTable,
} from '../src/migration-table-partition-key.js';

const source = { path: 'migrations/021.sql', line: 9 };
const table = (
  schema: string,
  name: string,
  partitioning?: unknown,
): MigrationTablePartitionKeyTable => ({
  schema,
  table: name,
  ...(partitioning === undefined ? {} : { partitioning }),
});
const partition = (
  strategy: string,
  columns: readonly unknown[],
  extra: Record<string, unknown> = {},
) => ({ strategy, columns, ...extra });
const compare = (
  before: MigrationTablePartitionKeyTable[],
  after: MigrationTablePartitionKeyTable[],
) =>
  compareMigrationTablePartitionKey({
    before: { complete: true, tables: before },
    after: { complete: true, tables: after },
    sources: [source],
  });

describe('migration table partition key', () => {
  it('reports ordered column swaps and a strategy change even when columns are identical', () => {
    const result = compare(
      [table('app', 'events', partition('range', ['tenant_id', 'created_at']))],
      [table('app', 'events', partition('hash', ['created_at', 'tenant_id']))],
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'partition-columns-changed',
        schema: 'app',
        table: 'events',
        strategy: 'hash',
        beforeColumns: ['tenant_id', 'created_at'],
        afterColumns: ['created_at', 'tenant_id'],
        sources: [source],
      },
      {
        code: 'partition-strategy-changed',
        schema: 'app',
        table: 'events',
        beforeStrategy: 'range',
        afterStrategy: 'hash',
        sources: [source],
      },
    ]);
  });

  it('reports strategy changes without requiring a column change', () => {
    expect(
      compare(
        [table('app', 'events', partition('range', ['id']))],
        [table('app', 'events', partition('list', ['id']))],
      ).diagnostics,
    ).toEqual([
      {
        code: 'partition-strategy-changed',
        schema: 'app',
        table: 'events',
        beforeStrategy: 'range',
        afterStrategy: 'list',
        sources: [source],
      },
    ]);
  });

  it('does not treat a child partition addition as a parent routing change', () => {
    const result = compare(
      [table('app', 'events', partition('range', ['created_at']))],
      [table('app', 'events', partition('range', ['created_at']))],
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('uses schema and relation together as identity', () => {
    expect(
      compare(
        [
          table('one', 'events', partition('range', ['id'])),
          table('two', 'events', partition('range', ['id'])),
        ],
        [
          table('one', 'events', partition('list', ['id'])),
          table('two', 'events', partition('hash', ['id'])),
        ],
      ).diagnostics.map((item) => [
        item.schema,
        item.code === 'partition-strategy-changed' ? item.afterStrategy : item.strategy,
      ]),
    ).toEqual([
      ['one', 'list'],
      ['two', 'hash'],
    ]);
  });

  it('keeps conversion findings separate from missing table observations', () => {
    const result = compare(
      [
        table('app', 'became_plain', partition('range', ['id'])),
        table('app', 'removed', partition('range', ['id'])),
      ],
      [table('app', 'became_plain')],
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'partitioning-removed',
        schema: 'app',
        table: 'became_plain',
        strategy: 'range',
        columns: ['id'],
        sources: [source],
      },
    ]);
    expect(result.inconclusive).toContainEqual({
      code: 'inconclusive',
      reason: 'missing-table-observation',
      side: 'after',
      schema: 'app',
      table: 'removed',
      sources: [source],
    });
  });

  it('marks expression and unknown-key declarations inconclusive', () => {
    const result = compare(
      [
        table('app', 'expression', partition('range', ['id'])),
        table('app', 'unknown', partition('hash', ['id'])),
      ],
      [
        table('app', 'expression', partition('range', [], { expressions: ['lower(id)'] })),
        table('app', 'unknown', partition('hash', ['id'], { modulus: 4 })),
      ],
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toHaveLength(4);
    expect(
      result.inconclusive.every((item) => item.reason === 'unsupported-partition-declaration'),
    ).toBe(true);
  });

  it('marks duplicate identities and incomplete inventories inconclusive', () => {
    const duplicate = compare(
      [
        table('app', 'events', partition('range', ['id'])),
        table('app', 'events', partition('list', ['id'])),
      ],
      [],
    );
    expect(duplicate.inconclusive).toContainEqual({
      code: 'inconclusive',
      reason: 'duplicate-table-identity',
      side: 'before',
      schema: 'app',
      table: 'events',
      sources: [source],
    });
    const incomplete = compareMigrationTablePartitionKey({
      before: { complete: false, tables: [] },
      after: { complete: true, tables: [] },
      sources: [source],
    });
    expect(incomplete.inconclusive).toEqual([
      { code: 'inconclusive', reason: 'incomplete-inventory', side: 'before', sources: [source] },
    ]);
  });

  it('reports partitioning added and rejects malformed inputs', () => {
    expect(
      compare([table('app', 'events')], [table('app', 'events', partition('list', ['kind']))])
        .diagnostics[0],
    ).toEqual({
      code: 'partitioning-added',
      schema: 'app',
      table: 'events',
      strategy: 'list',
      columns: ['kind'],
      sources: [source],
    });
    expect(
      compare(
        [table('app', 'events', partition('range', ['id']))],
        [table('app', 'events', partition('range', ['id']))],
      ).diagnostics,
    ).toEqual([]);
  });
});
