import { describe, expect, it } from 'vitest';
import {
  compareMigrationTables,
  type MigrationTableLossInput,
} from '../src/migration-table-loss.js';

const table = (schema: string, name: string) => ({ schema, table: name });
const ref = { path: 'migrations/004.sql', line: 12 };

const base = (): MigrationTableLossInput => ({
  before: {
    complete: true,
    tables: [table('public', 'users'), table('audit', 'users')],
  },
  after: {
    complete: true,
    tables: [table('audit', 'users')],
  },
  renames: [],
  sources: [ref],
});

describe('migration table loss', () => {
  it('reports only missing exact schema and table tuples including zero-column tables', () => {
    const result = compareMigrationTables(base());
    expect(result).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'removed-table',
          table: table('public', 'users'),
          sources: [ref],
        },
      ],
    });
  });

  it('treats case-different schema and table names as distinct', () => {
    const result = compareMigrationTables({
      before: {
        complete: true,
        tables: [table('public', 'Users'), table('public', 'users')],
      },
      after: {
        complete: true,
        tables: [table('public', 'users')],
      },
      renames: [],
      sources: [ref],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'removed-table',
        table: table('public', 'Users'),
        sources: [ref],
      },
    ]);
  });

  it('does not report an explicitly renamed table as dropped', () => {
    const result = compareMigrationTables({
      before: {
        complete: true,
        tables: [table('public', 'accounts'), table('public', 'orders')],
      },
      after: {
        complete: true,
        tables: [table('public', 'customers'), table('public', 'orders')],
      },
      renames: [{ from: table('public', 'accounts'), to: table('public', 'customers') }],
      sources: [ref],
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('supports an explicit unambiguous cross-schema rename', () => {
    const result = compareMigrationTables({
      before: {
        complete: true,
        tables: [table('public', 'events')],
      },
      after: {
        complete: true,
        tables: [table('archive', 'events')],
      },
      renames: [{ from: table('public', 'events'), to: table('archive', 'events') }],
      sources: [ref],
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('accepts a valid one-to-one name swap without reporting either table as dropped', () => {
    const result = compareMigrationTables({
      before: {
        complete: true,
        tables: [table('public', 'alpha'), table('public', 'beta')],
      },
      after: {
        complete: true,
        tables: [table('public', 'alpha'), table('public', 'beta')],
      },
      renames: [
        { from: table('public', 'alpha'), to: table('public', 'beta') },
        { from: table('public', 'beta'), to: table('public', 'alpha') },
      ],
      sources: [ref],
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('rejects conflicting, duplicate, self, missing-endpoint and colliding rename mappings', () => {
    // Two sources mapped to the same target
    expect(() =>
      compareMigrationTables({
        before: {
          complete: true,
          tables: [table('public', 'a'), table('public', 'b')],
        },
        after: { complete: true, tables: [table('public', 'c')] },
        renames: [
          { from: table('public', 'a'), to: table('public', 'c') },
          { from: table('public', 'b'), to: table('public', 'c') },
        ],
        sources: [ref],
      }),
    ).toThrow('conflicting rename');

    // One source mapped to two targets
    expect(() =>
      compareMigrationTables({
        before: { complete: true, tables: [table('public', 'a')] },
        after: {
          complete: true,
          tables: [table('public', 'b'), table('public', 'c')],
        },
        renames: [
          { from: table('public', 'a'), to: table('public', 'b') },
          { from: table('public', 'a'), to: table('public', 'c') },
        ],
        sources: [ref],
      }),
    ).toThrow('conflicting rename');

    // Self-rename
    expect(() =>
      compareMigrationTables({
        before: { complete: true, tables: [table('public', 'a')] },
        after: { complete: true, tables: [table('public', 'a')] },
        renames: [{ from: table('public', 'a'), to: table('public', 'a') }],
        sources: [ref],
      }),
    ).toThrow('conflicting rename');

    // Rename target collides with surviving unrenamed table
    expect(() =>
      compareMigrationTables({
        before: {
          complete: true,
          tables: [table('public', 'a'), table('public', 'b')],
        },
        after: {
          complete: true,
          tables: [table('public', 'b')],
        },
        renames: [{ from: table('public', 'a'), to: table('public', 'b') }],
        sources: [ref],
      }),
    ).toThrow('conflicting rename');

    // Rename references missing source or missing target
    expect(() =>
      compareMigrationTables({
        before: { complete: true, tables: [table('public', 'a')] },
        after: { complete: true, tables: [table('public', 'b')] },
        renames: [{ from: table('public', 'missing'), to: table('public', 'b') }],
        sources: [ref],
      }),
    ).toThrow('conflicting rename');

    expect(() =>
      compareMigrationTables({
        before: { complete: true, tables: [table('public', 'a')] },
        after: { complete: true, tables: [table('public', 'b')] },
        renames: [{ from: table('public', 'a'), to: table('public', 'missing') }],
        sources: [ref],
      }),
    ).toThrow('conflicting rename');
  });

  it('distinguishes a complete empty head inventory from an incomplete head inventory', () => {
    const emptyHead = compareMigrationTables({
      before: {
        complete: true,
        tables: [table('public', 'users'), table('audit', 'events')],
      },
      after: {
        complete: true,
        tables: [],
      },
      renames: [],
      sources: [ref],
    });
    expect(emptyHead.diagnostics).toEqual([
      {
        code: 'removed-table',
        table: table('audit', 'events'),
        sources: [ref],
      },
      {
        code: 'removed-table',
        table: table('public', 'users'),
        sources: [ref],
      },
    ]);

    expect(() =>
      compareMigrationTables({
        before: {
          complete: true,
          tables: [table('public', 'users')],
        },
        after: {
          complete: false,
          tables: [],
        },
        renames: [],
        sources: [ref],
      }),
    ).toThrow('incomplete inventory');

    expect(() =>
      compareMigrationTables({
        before: {
          complete: false,
          tables: [table('public', 'users')],
        },
        after: {
          complete: true,
          tables: [table('public', 'users')],
        },
        renames: [],
        sources: [ref],
      }),
    ).toThrow('incomplete inventory');
  });

  it('produces identical sorted output for reordered rows and sources without mutating input', () => {
    const first: MigrationTableLossInput = {
      before: {
        complete: true,
        tables: [
          table('public', 'sessions'),
          table('audit', 'logs'),
          table('public', 'accounts'),
          table('billing', 'invoices'),
        ],
      },
      after: {
        complete: true,
        tables: [table('billing', 'invoices')],
      },
      renames: [],
      sources: [
        { path: 'migrations/004.sql', line: 20 },
        { path: 'migrations/002.sql', line: 3 },
      ],
    };
    const second: MigrationTableLossInput = {
      before: {
        complete: true,
        tables: [
          table('billing', 'invoices'),
          table('public', 'accounts'),
          table('audit', 'logs'),
          table('public', 'sessions'),
        ],
      },
      after: {
        complete: true,
        tables: [table('billing', 'invoices')],
      },
      renames: [],
      sources: [
        { path: 'migrations/002.sql', line: 3 },
        { path: 'migrations/004.sql', line: 20 },
      ],
    };

    const snapshot = structuredClone(first);
    const resultA = compareMigrationTables(first);
    const resultB = compareMigrationTables(second);

    expect(first).toEqual(snapshot);
    expect(resultA).toEqual(resultB);
    expect(resultA.diagnostics).toEqual([
      {
        code: 'removed-table',
        table: table('audit', 'logs'),
        sources: [
          { path: 'migrations/002.sql', line: 3 },
          { path: 'migrations/004.sql', line: 20 },
        ],
      },
      {
        code: 'removed-table',
        table: table('public', 'accounts'),
        sources: [
          { path: 'migrations/002.sql', line: 3 },
          { path: 'migrations/004.sql', line: 20 },
        ],
      },
      {
        code: 'removed-table',
        table: table('public', 'sessions'),
        sources: [
          { path: 'migrations/002.sql', line: 3 },
          { path: 'migrations/004.sql', line: 20 },
        ],
      },
    ]);
  });

  it('rejects duplicate table tuples, invalid identities, invalid sources and oversized inputs', () => {
    // Duplicate table in inventory
    expect(() =>
      compareMigrationTables({
        before: {
          complete: true,
          tables: [table('public', 'users'), table('public', 'users')],
        },
        after: { complete: true, tables: [] },
        renames: [],
        sources: [ref],
      }),
    ).toThrow('invalid inventory');

    // Blank / control / overlong identifier
    expect(() =>
      compareMigrationTables({
        before: { complete: true, tables: [table(' ', 'users')] },
        after: { complete: true, tables: [] },
        renames: [],
        sources: [ref],
      }),
    ).toThrow('invalid identity');
    expect(() =>
      compareMigrationTables({
        before: { complete: true, tables: [table('public', 'users\n')] },
        after: { complete: true, tables: [] },
        renames: [],
        sources: [ref],
      }),
    ).toThrow('invalid identity');
    expect(() =>
      compareMigrationTables({
        before: { complete: true, tables: [table('public', 'a'.repeat(257))] },
        after: { complete: true, tables: [] },
        renames: [],
        sources: [ref],
      }),
    ).toThrow('invalid identity');

    // Empty, duplicate, traversal or non-positive source references
    expect(() =>
      compareMigrationTables({
        ...base(),
        sources: [],
      }),
    ).toThrow('invalid input');
    expect(() =>
      compareMigrationTables({
        ...base(),
        sources: [ref, ref],
      }),
    ).toThrow('invalid source');
    expect(() =>
      compareMigrationTables({
        ...base(),
        sources: [{ path: '../migrations/004.sql', line: 1 }],
      }),
    ).toThrow('invalid source');
    expect(() =>
      compareMigrationTables({
        ...base(),
        sources: [{ path: 'migrations/004.sql', line: 0 }],
      }),
    ).toThrow('invalid source');

    // Oversized inventory
    expect(() =>
      compareMigrationTables({
        before: {
          complete: true,
          tables: Array.from({ length: 10001 }, (_, i) => table('public', `t${i}`)),
        },
        after: { complete: true, tables: [] },
        renames: [],
        sources: [ref],
      }),
    ).toThrow('invalid inventory');
  });
});
