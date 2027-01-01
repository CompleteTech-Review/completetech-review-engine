import { describe, expect, it } from 'vitest';
import {
  findMigrationForeignKeyActionPaths,
  type ForeignKeyDefinition,
  type MigrationSource,
} from '../src/migration-foreign-key-action-paths.js';

const fk = (
  schema: string,
  table: string,
  constraint: string,
  parent: string,
  onDelete: ForeignKeyDefinition['onDelete'] = 'CASCADE',
): ForeignKeyDefinition => ({
  schema,
  table,
  constraint,
  columns: ['parent_id'],
  referencedSchema: schema,
  referencedTable: parent,
  referencedColumns: ['id'],
  onDelete,
  onUpdate: 'NO ACTION',
});
const source: MigrationSource = { path: 'migrations/010.sql', line: 7 };
const run = (
  before: ForeignKeyDefinition[],
  after: ForeignKeyDefinition[],
  roots = [{ schema: 'public', table: 'root' }],
) =>
  findMigrationForeignKeyActionPaths({
    before: { complete: true, foreignKeys: before },
    after: { complete: true, foreignKeys: after },
    roots,
    sources: [source],
  });

describe('migration foreign key action paths', () => {
  it('reports a retained restrictive edge newly reached by a cascade, with root and shortest witness', () => {
    const old = [fk('public', 'leaf', 'fk_guard', 'middle', 'RESTRICT')];
    const after = [...old, fk('public', 'middle', 'fk_root_middle', 'root')];
    const result = run(old, after);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'new-restrictive-delete-edge',
      root: { schema: 'public', table: 'root' },
      referenced: { schema: 'public', table: 'middle' },
      referencing: { schema: 'public', table: 'leaf' },
      action: 'RESTRICT',
      cascadePath: [
        { from: { schema: 'public', table: 'root' }, to: { schema: 'public', table: 'middle' } },
      ],
      constraint: { schema: 'public', table: 'leaf', constraint: 'fk_guard' },
      sources: [source],
    });
  });

  it('handles diamonds, cycles, parallel constraints, same names in schemas and stable shortest ties', () => {
    const edges = [
      fk('public', 'z', 'fk_z', 'root'),
      fk('public', 'a', 'fk_a', 'root'),
      fk('public', 'leaf', 'fk_leaf_z', 'z'),
      fk('public', 'leaf', 'fk_leaf_a', 'a'),
      fk('public', 'root', 'fk_cycle', 'leaf'),
      fk('public', 'leaf', 'fk_stop', 'root', 'NO ACTION'),
      fk('other', 'leaf', 'fk_stop', 'root', 'RESTRICT'),
      fk('public', 'parallel', 'fk_one', 'root'),
      fk('public', 'parallel', 'fk_two', 'root'),
    ];
    const forward = run([], edges);
    const reverse = run([], [...edges].reverse());
    expect(reverse).toEqual(forward);
    const target = forward.diagnostics.find((d) => d.constraint.constraint === 'fk_stop');
    expect(target?.action).toBe('NO ACTION');
    expect(target?.cascadePath).toHaveLength(0);
    expect(forward.diagnostics.filter((d) => d.referencing.table === 'parallel')).toHaveLength(0);
  });

  it('includes only newly reachable restrictions and does not follow non-cascade actions', () => {
    const existing = [
      fk('public', 'middle', 'fk_root', 'root'),
      fk('public', 'leaf', 'fk_guard', 'middle', 'NO ACTION'),
    ];
    expect(run(existing, existing).diagnostics).toEqual([]);
    for (const action of ['SET NULL', 'SET DEFAULT'] as const) {
      const result = run(
        [],
        [
          fk('public', 'middle', 'fk_root', 'root', action),
          fk('public', 'leaf', 'fk_guard', 'middle', 'RESTRICT'),
        ],
      );
      expect(result.diagnostics).toEqual([]);
    }
    for (const action of ['NO ACTION', 'RESTRICT'] as const) {
      expect(
        run([], [fk('public', 'middle', 'fk_root', 'root', action)]).diagnostics[0]?.action,
      ).toBe(action);
    }
  });

  it('reports unresolved roots and suppresses findings for incomplete snapshots', () => {
    const unresolved = run([], [fk('public', 'child', 'fk_other', 'elsewhere')]);
    expect(unresolved.unresolvedRoots).toEqual([{ schema: 'public', table: 'root' }]);
    expect(run([], [], [{ schema: 'public', table: 'root' }]).unresolvedRoots).toEqual([
      { schema: 'public', table: 'root' },
    ]);
    const incomplete = findMigrationForeignKeyActionPaths({
      before: { complete: false, foreignKeys: [] },
      after: { complete: true, foreignKeys: [fk('public', 'middle', 'fk_root', 'root')] },
      roots: [{ schema: 'public', table: 'root' }],
      sources: [source],
    });
    expect(incomplete).toMatchObject({ conclusive: false, diagnostics: [], unresolvedRoots: [] });
  });

  it('rejects malformed and incomplete structural inputs and enforces exact limits', () => {
    const valid = {
      before: { complete: true, foreignKeys: [] as ForeignKeyDefinition[] },
      after: { complete: true, foreignKeys: [] as ForeignKeyDefinition[] },
      roots: [{ schema: 'public', table: 'root' }],
      sources: [source],
    };
    expect(() => findMigrationForeignKeyActionPaths({ ...valid, roots: [] })).toThrow(
      'invalid input',
    );
    expect(() =>
      findMigrationForeignKeyActionPaths({ ...valid, roots: [{ schema: 'public', table: '' }] }),
    ).toThrow('invalid identity');
    expect(() =>
      findMigrationForeignKeyActionPaths({ ...valid, roots: [valid.roots[0], valid.roots[0]] }),
    ).toThrow('invalid root');
    expect(() =>
      findMigrationForeignKeyActionPaths({ ...valid, sources: [{ path: '../bad.sql', line: 1 }] }),
    ).toThrow('invalid source');
    expect(() =>
      findMigrationForeignKeyActionPaths({
        ...valid,
        after: { complete: true, foreignKeys: [fk('public', 'x', 'fk', 'y', 'unknown' as never)] },
      }),
    ).toThrow('invalid referential action');
    expect(() =>
      findMigrationForeignKeyActionPaths({
        ...valid,
        before: {
          complete: true,
          foreignKeys: [fk('public', 'x', 'fk', 'y'), fk('public', 'x', 'fk', 'z')],
        },
      }),
    ).toThrow('conflicting identity');
    expect(() =>
      findMigrationForeignKeyActionPaths({
        ...valid,
        before: { complete: true, foreignKeys: [fk('public', 'x', 'fk', 'y')] },
        after: { complete: true, foreignKeys: [fk('public', 'x', 'fk', 'z')] },
      }),
    ).toThrow('conflicting identity');
    expect(() =>
      findMigrationForeignKeyActionPaths({
        ...valid,
        after: { complete: true, foreignKeys: Array(10001).fill(fk('public', 'x', 'fk', 'y')) },
      }),
    ).toThrow('invalid inventory');
    expect(() =>
      findMigrationForeignKeyActionPaths({
        ...valid,
        roots: Array.from({ length: 1001 }, (_, i) => ({ schema: 'public', table: `r${i}` })),
      }),
    ).toThrow('invalid input');
  });

  it('accepts the exact root, source and inventory ceilings', () => {
    const roots = Array.from({ length: 1000 }, (_, i) => ({ schema: 'public', table: `r${i}` }));
    const sources = Array.from({ length: 100 }, (_, i) => ({
      path: 'migrations/010.sql',
      line: i + 1,
    }));
    const foreignKeys = Array.from({ length: 10000 }, (_, i) =>
      fk('public', `child${i}`, `fk${i}`, `parent${i}`),
    );
    const result = findMigrationForeignKeyActionPaths({
      before: { complete: true, foreignKeys: [] },
      after: { complete: true, foreignKeys },
      roots,
      sources,
    });
    expect(result.conclusive).toBe(true);
    expect(result.unresolvedRoots).toHaveLength(1000);
    expect(result.diagnostics).toEqual([]);
  });
});
