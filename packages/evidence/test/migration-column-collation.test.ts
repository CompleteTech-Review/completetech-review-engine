import { describe, expect, it } from 'vitest';
import {
  compareMigrationColumnCollations,
  type MigrationColumnCollationInput,
  type TextColumnCollation,
} from '../src/migration-column-collation.js';

const col = (
  schema: string,
  table: string,
  column: string,
  collation?: string | null,
): TextColumnCollation =>
  collation === undefined ? { schema, table, column } : { schema, table, column, collation };

const source = { path: 'migrations/002.sql', line: 12 };

const snapshot = (
  columns: readonly TextColumnCollation[],
  defaultCollation?: string | null,
  complete = true,
) => ({
  complete,
  ...(defaultCollation === undefined ? {} : { defaultCollation }),
  columns,
});

const input = (
  before: MigrationColumnCollationInput['before'],
  after: MigrationColumnCollationInput['after'],
  sources = [source],
): MigrationColumnCollationInput => ({ before, after, sources });

describe('migration column collation', () => {
  it('reports known collation changes and stays silent for identical explicit or resolved values', () => {
    const result = compareMigrationColumnCollations(
      input(
        snapshot(
          [
            col('app', 'users', 'name', 'C'),
            col('app', 'users', 'email', 'en_US.UTF-8'),
            col('app', 'users', 'note'),
            col('app', 'users', 'tag', 'C'),
          ],
          'en_US.UTF-8',
        ),
        snapshot(
          [
            col('app', 'users', 'name', 'en_US.UTF-8'),
            col('app', 'users', 'email'),
            col('app', 'users', 'note', 'en_US.UTF-8'),
            col('app', 'users', 'tag', 'C'),
          ],
          'en_US.UTF-8',
        ),
      ),
    );

    expect(result.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'column-collation-changed',
        column: { schema: 'app', table: 'users', column: 'name' },
        before: { name: 'C', origin: 'explicit' },
        after: { name: 'en_US.UTF-8', origin: 'explicit' },
        sources: [source],
      },
    ]);
  });

  it('reports a changed inherited default across every inheriting column without affecting explicit overrides', () => {
    const result = compareMigrationColumnCollations(
      input(
        snapshot(
          [
            col('public', 'accounts', 'label'),
            col('public', 'accounts', 'slug', null),
            col('public', 'accounts', 'code', 'C'),
          ],
          'C',
        ),
        snapshot(
          [
            col('public', 'accounts', 'label'),
            col('public', 'accounts', 'slug', null),
            col('public', 'accounts', 'code', 'C'),
          ],
          'en_US.UTF-8',
        ),
      ),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'column-collation-changed',
        column: { schema: 'public', table: 'accounts', column: 'label' },
        before: { name: 'C', origin: 'inherited' },
        after: { name: 'en_US.UTF-8', origin: 'inherited' },
        sources: [source],
      },
      {
        code: 'column-collation-changed',
        column: { schema: 'public', table: 'accounts', column: 'slug' },
        before: { name: 'C', origin: 'inherited' },
        after: { name: 'en_US.UTF-8', origin: 'inherited' },
        sources: [source],
      },
    ]);
  });

  it('matches schema, table and column exactly and does not guess equivalence from names', () => {
    const result = compareMigrationColumnCollations(
      input(
        snapshot([
          col('One', 'Users', 'name', 'utf8'),
          col('one', 'Users', 'name', 'en_US.UTF-8'),
          col('one', 'users', 'name', 'en-US'),
        ]),
        snapshot([
          col('One', 'Users', 'name', 'UTF-8'),
          col('one', 'Users', 'name', 'en_US.utf8'),
          col('one', 'users', 'name', 'en_US'),
        ]),
      ),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'column-collation-changed',
        column: { schema: 'One', table: 'Users', column: 'name' },
        before: { name: 'utf8', origin: 'explicit' },
        after: { name: 'UTF-8', origin: 'explicit' },
        sources: [source],
      },
      {
        code: 'column-collation-changed',
        column: { schema: 'one', table: 'Users', column: 'name' },
        before: { name: 'en_US.UTF-8', origin: 'explicit' },
        after: { name: 'en_US.utf8', origin: 'explicit' },
        sources: [source],
      },
      {
        code: 'column-collation-changed',
        column: { schema: 'one', table: 'users', column: 'name' },
        before: { name: 'en-US', origin: 'explicit' },
        after: { name: 'en_US', origin: 'explicit' },
        sources: [source],
      },
    ]);
  });

  it('keeps unresolved inherited defaults distinct from known values', () => {
    const result = compareMigrationColumnCollations(
      input(
        snapshot([
          col('app', 'items', 'a'),
          col('app', 'items', 'b', 'C'),
          col('app', 'items', 'c'),
        ]),
        snapshot(
          [col('app', 'items', 'a', 'C'), col('app', 'items', 'b'), col('app', 'items', 'c')],
          null,
        ),
      ),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'column-collation-unresolved',
        column: { schema: 'app', table: 'items', column: 'a' },
        side: 'before',
        after: { name: 'C', origin: 'explicit' },
        sources: [source],
      },
      {
        code: 'column-collation-unresolved',
        column: { schema: 'app', table: 'items', column: 'b' },
        side: 'after',
        before: { name: 'C', origin: 'explicit' },
        sources: [source],
      },
      {
        code: 'column-collation-unresolved',
        column: { schema: 'app', table: 'items', column: 'c' },
        side: 'both',
        sources: [source],
      },
    ]);
  });

  it('ignores unrelated additions and removals across snapshots', () => {
    const result = compareMigrationColumnCollations(
      input(
        snapshot([col('app', 'users', 'kept', 'C'), col('app', 'users', 'removed', 'C')]),
        snapshot([col('app', 'users', 'kept', 'C'), col('app', 'users', 'added', 'POSIX')]),
      ),
    );

    expect(result.diagnostics).toEqual([]);
  });

  it('produces identical sorted diagnostics and sources for shuffled inventories without mutating input', () => {
    const sources = [
      { path: 'migrations/003.sql', line: 9 },
      { path: 'migrations/001.sql', line: 4 },
      { path: 'migrations/001.sql', line: 2 },
    ];
    const firstBefore = [col('b', 't', 'c', 'C'), col('a', 't', 'z', 'C'), col('a', 't', 'a', 'C')];
    const firstAfter = [
      col('a', 't', 'z', 'POSIX'),
      col('b', 't', 'c', 'POSIX'),
      col('a', 't', 'a', 'POSIX'),
    ];
    const secondBefore = [...firstBefore].reverse();
    const secondAfter = [...firstAfter].reverse();
    const reversedSources = [...sources].reverse();

    const beforeSnapshotCopy = structuredClone(firstBefore);
    const sourcesCopy = structuredClone(sources);

    const first = compareMigrationColumnCollations(
      input(snapshot(firstBefore), snapshot(firstAfter), sources),
    );
    const second = compareMigrationColumnCollations(
      input(snapshot(secondBefore), snapshot(secondAfter), reversedSources),
    );

    expect(first).toEqual(second);
    expect(first.diagnostics.map((item) => item.column)).toEqual([
      { schema: 'a', table: 't', column: 'a' },
      { schema: 'a', table: 't', column: 'z' },
      { schema: 'b', table: 't', column: 'c' },
    ]);
    expect(first.diagnostics[0]?.sources).toEqual([
      { path: 'migrations/001.sql', line: 2 },
      { path: 'migrations/001.sql', line: 4 },
      { path: 'migrations/003.sql', line: 9 },
    ]);
    expect(firstBefore).toEqual(beforeSnapshotCopy);
    expect(sources).toEqual(sourcesCopy);
  });

  it('rejects duplicate identifiers, incomplete snapshots, malformed values and oversized inputs', () => {
    expect(() =>
      compareMigrationColumnCollations(
        input(
          snapshot([col('app', 'users', 'name', 'C'), col('app', 'users', 'name', 'POSIX')]),
          snapshot([col('app', 'users', 'name', 'C')]),
        ),
      ),
    ).toThrow('invalid inventory');

    expect(() =>
      compareMigrationColumnCollations(
        input(
          snapshot([col('app', 'users', 'name', 'C')], undefined, false),
          snapshot([col('app', 'users', 'name', 'C')]),
        ),
      ),
    ).toThrow('incomplete inventory');

    expect(() =>
      compareMigrationColumnCollations(
        input(snapshot([col('app', 'users', 'name', '   ')]), snapshot([])),
      ),
    ).toThrow('invalid inventory');

    expect(() =>
      compareMigrationColumnCollations(
        input(snapshot([col('app', 'users', 'name', 'C')], 'bad\ncollation'), snapshot([])),
      ),
    ).toThrow('invalid inventory');

    expect(() =>
      compareMigrationColumnCollations(
        input(snapshot([]), snapshot([]), [{ path: '../secret.sql', line: 1 }]),
      ),
    ).toThrow('invalid source');

    expect(() =>
      compareMigrationColumnCollations(input(snapshot([]), snapshot([]), [source, source])),
    ).toThrow('invalid source');

    const oversized = Array.from({ length: 10001 }, (_, i) => col('app', 't', `c${i}`, 'C'));
    expect(() =>
      compareMigrationColumnCollations(input(snapshot(oversized), snapshot([]))),
    ).toThrow('invalid inventory');
  });
});
