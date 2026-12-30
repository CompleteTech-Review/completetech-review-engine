import { describe, expect, it } from 'vitest';
import {
  compareMigrationIdentityColumns,
  type IdentityGeneration,
} from '../src/migration-identity-columns.js';
import type { MigrationSource } from '../src/migration-column-delta.js';

const col = (schema: string, table: string, column: string, identity: IdentityGeneration) => ({
  schema,
  table,
  column,
  identity,
});

const ref = { path: 'migrations/001.sql', line: 10 };

const inputOf = (
  before: readonly ReturnType<typeof col>[],
  after: readonly ReturnType<typeof col>[],
  sources: readonly MigrationSource[] = [ref],
) => ({
  before: { complete: true, columns: before },
  after: { complete: true, columns: after },
  sources,
});

describe('migration identity columns', () => {
  it('distinguishes all explicit identity transitions including unchanged values', () => {
    const result = compareMigrationIdentityColumns(
      inputOf(
        [
          col('public', 't', 'always_to_always', 'always'),
          col('public', 't', 'always_to_by_default', 'always'),
          col('public', 't', 'always_to_none', 'always'),
          col('public', 't', 'by_default_to_always', 'by_default'),
          col('public', 't', 'by_default_to_by_default', 'by_default'),
          col('public', 't', 'by_default_to_none', 'by_default'),
          col('public', 't', 'none_to_always', 'none'),
          col('public', 't', 'none_to_by_default', 'none'),
          col('public', 't', 'none_to_none', 'none'),
        ],
        [
          col('public', 't', 'always_to_always', 'always'),
          col('public', 't', 'always_to_by_default', 'by_default'),
          col('public', 't', 'always_to_none', 'none'),
          col('public', 't', 'by_default_to_always', 'always'),
          col('public', 't', 'by_default_to_by_default', 'by_default'),
          col('public', 't', 'by_default_to_none', 'none'),
          col('public', 't', 'none_to_always', 'always'),
          col('public', 't', 'none_to_by_default', 'by_default'),
          col('public', 't', 'none_to_none', 'none'),
        ],
      ),
    );

    expect(result.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
    expect(result.inconclusive).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'identity-changed-to-by-default',
        column: { schema: 'public', table: 't', column: 'always_to_by_default' },
        before: 'always',
        after: 'by_default',
        sources: [ref],
      },
      {
        code: 'identity-generation-lost',
        column: { schema: 'public', table: 't', column: 'always_to_none' },
        before: 'always',
        after: 'none',
        sources: [ref],
      },
      {
        code: 'identity-changed-to-always',
        column: { schema: 'public', table: 't', column: 'by_default_to_always' },
        before: 'by_default',
        after: 'always',
        sources: [ref],
      },
      {
        code: 'identity-generation-lost',
        column: { schema: 'public', table: 't', column: 'by_default_to_none' },
        before: 'by_default',
        after: 'none',
        sources: [ref],
      },
      {
        code: 'identity-generation-added',
        column: { schema: 'public', table: 't', column: 'none_to_always' },
        before: 'none',
        after: 'always',
        sources: [ref],
      },
      {
        code: 'identity-generation-added',
        column: { schema: 'public', table: 't', column: 'none_to_by_default' },
        before: 'none',
        after: 'by_default',
        sources: [ref],
      },
    ]);
  });

  it('keeps same-named columns in different schemas and tables distinct', () => {
    const result = compareMigrationIdentityColumns(
      inputOf(
        [
          col('a', 'users', 'id', 'by_default'),
          col('b', 'users', 'id', 'by_default'),
          col('a', 'orders', 'id', 'always'),
        ],
        [
          col('a', 'users', 'id', 'always'),
          col('b', 'users', 'id', 'by_default'),
          col('a', 'orders', 'id', 'none'),
        ],
      ),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'identity-generation-lost',
        column: { schema: 'a', table: 'orders', column: 'id' },
        before: 'always',
        after: 'none',
        sources: [ref],
      },
      {
        code: 'identity-changed-to-always',
        column: { schema: 'a', table: 'users', column: 'id' },
        before: 'by_default',
        after: 'always',
        sources: [ref],
      },
    ]);
  });

  it('ignores added and dropped columns', () => {
    const result = compareMigrationIdentityColumns(
      inputOf(
        [col('public', 'users', 'dropped_id', 'always')],
        [col('public', 'users', 'added_id', 'by_default')],
      ),
    );

    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('produces identical output regardless of input order and does not mutate input', () => {
    const other = { path: 'migrations/002.sql', line: 3 };
    const input = inputOf(
      [col('b', 'users', 'id', 'always'), col('a', 'users', 'id', 'by_default')],
      [col('a', 'users', 'id', 'always'), col('b', 'users', 'id', 'none')],
      [other, ref],
    );
    const snapshot = structuredClone(input);

    const first = compareMigrationIdentityColumns(input);
    const second = compareMigrationIdentityColumns({
      before: { complete: true, columns: [...input.before.columns].reverse() },
      after: { complete: true, columns: [...input.after.columns].reverse() },
      sources: [ref, other],
    });

    expect(input).toEqual(snapshot);
    expect(first).toEqual(second);
    expect(first.diagnostics[0]?.sources).toEqual([ref, other]);
  });

  it('emits inconclusive instead of definitive diagnostics for unknown generation', () => {
    const result = compareMigrationIdentityColumns(
      inputOf(
        [
          col('public', 'users', 'a', 'unknown'),
          col('public', 'users', 'b', 'by_default'),
          col('public', 'users', 'c', 'unknown'),
          col('public', 'users', 'd', 'by_default'),
          col('public', 'users', 'dropped_unknown', 'unknown'),
        ],
        [
          col('public', 'users', 'a', 'always'),
          col('public', 'users', 'b', 'unknown'),
          col('public', 'users', 'c', 'unknown'),
          col('public', 'users', 'd', 'none'),
          col('public', 'users', 'added_unknown', 'unknown'),
        ],
      ),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'identity-generation-lost',
        column: { schema: 'public', table: 'users', column: 'd' },
        before: 'by_default',
        after: 'none',
        sources: [ref],
      },
    ]);
    expect(result.inconclusive).toEqual([
      {
        code: 'inconclusive',
        reason: 'unknown-identity-generation',
        column: { schema: 'public', table: 'users', column: 'a' },
      },
      {
        code: 'inconclusive',
        reason: 'unknown-identity-generation',
        column: { schema: 'public', table: 'users', column: 'b' },
      },
      {
        code: 'inconclusive',
        reason: 'unknown-identity-generation',
        column: { schema: 'public', table: 'users', column: 'c' },
      },
    ]);
  });

  it('rejects incomplete inventories and duplicate columns', () => {
    const one = col('public', 'users', 'id', 'by_default');
    expect(() =>
      compareMigrationIdentityColumns({
        before: { complete: false, columns: [one] },
        after: { complete: true, columns: [one] },
        sources: [ref],
      }),
    ).toThrow('incomplete inventory');

    expect(() =>
      compareMigrationIdentityColumns({
        before: { complete: true, columns: [one] },
        after: { complete: false, columns: [one] },
        sources: [ref],
      }),
    ).toThrow('incomplete inventory');

    expect(() => compareMigrationIdentityColumns(inputOf([one, { ...one }], [one]))).toThrow(
      'invalid inventory',
    );
    expect(() => compareMigrationIdentityColumns(inputOf([one], [one, { ...one }]))).toThrow(
      'invalid inventory',
    );
  });

  it('rejects invalid source locations', () => {
    const one = col('public', 'users', 'id', 'by_default');
    expect(() => compareMigrationIdentityColumns(inputOf([one], [one], []))).toThrow(
      'invalid source',
    );
    expect(() =>
      compareMigrationIdentityColumns(inputOf([one], [one], new Array<MigrationSource>(1))),
    ).toThrow('invalid source');
    expect(() => compareMigrationIdentityColumns(inputOf([one], [one], [ref, { ...ref }]))).toThrow(
      'invalid source',
    );
    for (const path of [
      '',
      '.',
      'migrations/',
      'migrations/.',
      'migrations//001.sql',
      './001.sql',
      'migrations/../001.sql',
      'migrations/bad space.sql',
      `${'a'.repeat(513)}.sql`,
    ]) {
      expect(() =>
        compareMigrationIdentityColumns(inputOf([one], [one], [{ path, line: 1 }])),
      ).toThrow('invalid source');
    }
    for (const line of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() =>
        compareMigrationIdentityColumns(inputOf([one], [one], [{ path: ref.path, line }])),
      ).toThrow('invalid source');
    }
  });

  it('enforces size limits, sparse column arrays, and valid metadata', () => {
    const one = col('public', 'users', 'id', 'by_default');
    expect(() =>
      compareMigrationIdentityColumns(
        inputOf(
          Array.from({ length: 10001 }, (_, i) => col('public', 't', `c${i}`, 'none')),
          [],
        ),
      ),
    ).toThrow('invalid inventory');

    const tooManySources = Array.from({ length: 101 }, (_, i) => ({
      path: ref.path,
      line: i + 1,
    }));
    expect(() => compareMigrationIdentityColumns(inputOf([one], [one], tooManySources))).toThrow(
      'invalid source',
    );

    expect(() =>
      compareMigrationIdentityColumns(inputOf([col('public', 't', 'a'.repeat(257), 'none')], [])),
    ).toThrow('invalid identity');

    expect(() =>
      compareMigrationIdentityColumns(inputOf([col('public', 't', 'bad\nname', 'none')], [])),
    ).toThrow('invalid identity');

    expect(() =>
      compareMigrationIdentityColumns(inputOf(new Array<ReturnType<typeof col>>(1), [])),
    ).toThrow('invalid identity');

    expect(() =>
      compareMigrationIdentityColumns(
        inputOf([{ ...one, identity: 'serial' as IdentityGeneration }], [one]),
      ),
    ).toThrow('invalid identity generation');
  });
});
