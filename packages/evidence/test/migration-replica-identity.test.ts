import { describe, expect, it } from 'vitest';
import {
  compareMigrationReplicaIdentity,
  type MigrationReplicaIdentityObservation,
  type MigrationSource,
} from '../src/migration-replica-identity.js';

const source: MigrationSource = { path: 'migrations/004.sql', line: 23 };
const observation = (
  schema: string,
  table: string,
  mode: MigrationReplicaIdentityObservation['mode'],
  identityColumns?: readonly string[],
): MigrationReplicaIdentityObservation => ({
  schema,
  table,
  mode,
  ...(identityColumns ? { identityColumns } : {}),
});
const compare = (
  before: readonly MigrationReplicaIdentityObservation[],
  after: readonly MigrationReplicaIdentityObservation[],
) =>
  compareMigrationReplicaIdentity({
    before: { complete: true, tables: before },
    after: { complete: true, tables: after },
    sources: [source],
  });

describe('migration replica identity', () => {
  it('treats a resolved default primary key as equivalent to the same explicit index key', () => {
    expect(
      compare(
        [observation('public', 'events', 'default', ['tenant_id', 'id'])],
        [observation('public', 'events', 'index', ['tenant_id', 'id'])],
      ).diagnostics,
    ).toEqual([]);
  });

  it('reports a move to NOTHING and a default identity whose usable key was removed', () => {
    expect(
      compare(
        [
          observation('public', 'events', 'index', ['id']),
          observation('public', 'orders', 'default', ['id']),
        ],
        [observation('public', 'events', 'nothing'), observation('public', 'orders', 'default')],
      ).diagnostics.map(({ code, table }) => ({ code, ...table })),
    ).toEqual([
      { code: 'moved-to-nothing', schema: 'public', table: 'events' },
      { code: 'lost-usable-key', schema: 'public', table: 'orders' },
    ]);
  });

  it('reports changed identified columns but matches tables by schema and table', () => {
    const result = compare(
      [observation('a', 'events', 'index', ['id']), observation('b', 'events', 'index', ['id'])],
      [
        observation('b', 'events', 'index', ['id']),
        observation('a', 'events', 'index', ['tenant_id', 'id']),
      ],
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-identity-columns',
        table: { schema: 'a', table: 'events' },
        before: ['id'],
        after: ['tenant_id', 'id'],
        sources: [source],
      },
    ]);
  });

  it('distinguishes FULL from unresolved DEFAULT and leaves unchanged FULL alone', () => {
    expect(
      compare(
        [
          observation('public', 'full_table', 'full'),
          observation('public', 'unknown_table', 'default'),
        ],
        [
          observation('public', 'full_table', 'full'),
          observation('public', 'unknown_table', 'full'),
        ],
      ).diagnostics,
    ).toEqual([
      {
        code: 'changed-identity-mode',
        table: { schema: 'public', table: 'unknown_table' },
        before: 'default',
        after: 'full',
        sources: [source],
      },
    ]);
  });

  it('sorts diagnostics and sources independently of catalog and source order', () => {
    const a = { path: 'migrations/001.sql', line: 9 };
    const b = { path: 'migrations/002.sql', line: 2 };
    const input = {
      before: {
        complete: true,
        tables: [
          observation('z', 'events', 'index', ['id']),
          observation('a', 'events', 'index', ['id']),
        ],
      },
      after: {
        complete: true,
        tables: [observation('z', 'events', 'nothing'), observation('a', 'events', 'nothing')],
      },
      sources: [b, a],
    };
    const result = compareMigrationReplicaIdentity(input);
    expect(result.diagnostics.map((item) => item.table.schema)).toEqual(['a', 'z']);
    expect(result.diagnostics[0]?.sources).toEqual([a, b]);
    expect(
      compareMigrationReplicaIdentity({
        ...input,
        before: { ...input.before, tables: [...input.before.tables].reverse() },
        after: { ...input.after, tables: [...input.after.tables].reverse() },
        sources: [a, b],
      }),
    ).toEqual(result);
  });

  it('rejects incomplete or ambiguous inventories and malformed identity columns', () => {
    const entry = observation('public', 'events', 'index', ['id']);
    expect(() =>
      compareMigrationReplicaIdentity({
        before: { complete: false, tables: [entry] },
        after: { complete: true, tables: [entry] },
        sources: [source],
      }),
    ).toThrow('incomplete inventory');
    expect(() => compare([entry, entry], [entry])).toThrow('conflicting identity');
    expect(() =>
      compare([entry], [observation('public', 'events', 'index', ['id', 'id'])]),
    ).toThrow('invalid identity');
    expect(() => compare([observation('public', 'events', 'default', [])], [entry])).toThrow(
      'invalid identity',
    );
    expect(() => compare([observation('public', 'events', 'full', ['id'])], [entry])).toThrow(
      'invalid identity',
    );
  });

  it('enforces deterministic inventory and source bounds', () => {
    const entry = observation('public', 'events', 'full');
    expect(() =>
      compareMigrationReplicaIdentity({
        before: {
          complete: true,
          tables: Array.from({ length: 10001 }, (_, i) => observation('public', `t${i}`, 'full')),
        },
        after: { complete: true, tables: [] },
        sources: [source],
      }),
    ).toThrow('invalid inventory');
    expect(() =>
      compareMigrationReplicaIdentity({
        before: { complete: true, tables: [entry] },
        after: { complete: true, tables: [entry] },
        sources: Array.from({ length: 101 }, (_, i) => ({
          path: 'migrations/004.sql',
          line: i + 1,
        })),
      }),
    ).toThrow('invalid input');
  });
});
