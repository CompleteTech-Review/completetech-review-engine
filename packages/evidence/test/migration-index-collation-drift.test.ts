import { describe, expect, it } from 'vitest';
import {
  compareMigrationIndexCollationDrift,
  type IndexCollationDefinition,
  type IndexCollationInventory,
  type IndexCollationKey,
  type MigrationIndexCollationDriftInput,
} from '../src/migration-index-collation-drift.js';

const source = { path: 'migrations/020_index_collations.sql', line: 15 };

const key = (
  column: string,
  collation?: string | null,
  extra: Partial<IndexCollationKey> = {},
): IndexCollationKey => ({
  column,
  ...(collation !== undefined ? { collation } : {}),
  ...extra,
});

const idx = (
  schema: string,
  table: string,
  name: string,
  keys: readonly IndexCollationKey[],
  extra: Partial<IndexCollationDefinition> = {},
): IndexCollationDefinition => ({
  schema,
  table,
  name,
  keys,
  ...extra,
});

const inv = (
  indexes: readonly IndexCollationDefinition[],
  extra: Partial<Omit<IndexCollationInventory, 'indexes'>> = {},
): IndexCollationInventory => ({
  complete: true,
  indexes,
  ...extra,
});

const base = (
  overrides: Partial<MigrationIndexCollationDriftInput> = {},
): MigrationIndexCollationDriftInput => ({
  before: inv([idx('app', 'users', 'idx_users_email', [key('email', 'C')])]),
  after: inv([idx('app', 'users', 'idx_users_email', [key('email', 'C')])]),
  sources: [source],
  ...overrides,
});

describe('migration index collation drift', () => {
  it('returns no findings and static_tool provenance when effective collations match', () => {
    const result = compareMigrationIndexCollationDrift(base());
    expect(result).toEqual({
      provenance: {
        validatorVersion: '1.0.0',
        maxEvidenceLevel: 'static_tool',
      },
      diagnostics: [],
    });
  });

  it('detects explicit index override changes and multi-column drift per position', () => {
    const result = compareMigrationIndexCollationDrift(
      base({
        before: inv([
          idx('app', 'users', 'idx_users_name_email', [
            key('last_name', 'en_US.utf8', { origin: 'column' }),
            key('first_name', 'C', { origin: 'explicit' }),
            key('tenant_id', null, { isText: false }),
          ]),
        ]),
        after: inv([
          idx('app', 'users', 'idx_users_name_email', [
            key('last_name', 'C', { origin: 'explicit' }),
            key('first_name', 'en_US.utf8', { origin: 'explicit' }),
            key('tenant_id', null, { isText: false }),
          ]),
        ]),
      }),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'index-key-collation-changed',
        schema: 'app',
        table: 'users',
        name: 'idx_users_name_email',
        position: 0,
        column: 'last_name',
        before: { name: 'en_US.utf8', origin: 'column' },
        after: { name: 'C', origin: 'explicit' },
        sources: [source],
      },
      {
        code: 'index-key-collation-changed',
        schema: 'app',
        table: 'users',
        name: 'idx_users_name_email',
        position: 1,
        column: 'first_name',
        before: { name: 'C', origin: 'explicit' },
        after: { name: 'en_US.utf8', origin: 'explicit' },
        sources: [source],
      },
    ]);
  });

  it('compares exact collation identifiers without guessing locale equivalence', () => {
    const result = compareMigrationIndexCollationDrift(
      base({
        before: inv([idx('app', 'users', 'idx_users_email', [key('email', 'en-US')])]),
        after: inv([idx('app', 'users', 'idx_users_email', [key('email', 'en_US')])]),
      }),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'index-key-collation-changed',
        schema: 'app',
        table: 'users',
        name: 'idx_users_email',
        position: 0,
        column: 'email',
        before: { name: 'en-US', origin: 'explicit' },
        after: { name: 'en_US', origin: 'explicit' },
        sources: [source],
      },
    ]);
  });

  it('excludes included columns from collation comparison', () => {
    const result = compareMigrationIndexCollationDrift(
      base({
        before: inv([
          idx('app', 'users', 'idx_users_email', [key('email', 'C')], {
            includedColumns: ['display_name'],
          }),
        ]),
        after: inv([
          idx('app', 'users', 'idx_users_email', [key('email', 'C')], {
            includedColumns: ['display_name', 'bio'],
          }),
        ]),
      }),
    );

    expect(result.diagnostics).toEqual([]);
  });

  it('distinguishes unknown metadata from a known default collation', () => {
    const unknownVsKnownDefault = compareMigrationIndexCollationDrift(
      base({
        before: inv([idx('app', 'users', 'idx_users_email', [key('email')])]),
        after: inv([idx('app', 'users', 'idx_users_email', [key('email', null)])], {
          defaultCollation: 'pg_catalog."default"',
        }),
      }),
    );

    expect(unknownVsKnownDefault.diagnostics).toEqual([
      {
        code: 'index-collation-inconclusive',
        side: 'before',
        reason: 'unknown-collation',
        schema: 'app',
        table: 'users',
        name: 'idx_users_email',
        position: 0,
        column: 'email',
        after: { name: 'pg_catalog."default"', origin: 'default' },
        sources: [source],
      },
    ]);

    const explicitOriginUnknown = compareMigrationIndexCollationDrift(
      base({
        before: inv(
          [idx('app', 'users', 'idx_users_email', [key('email', null, { origin: 'unknown' })])],
          { defaultCollation: 'pg_catalog."default"' },
        ),
        after: inv([idx('app', 'users', 'idx_users_email', [key('email', 'C')])], {
          defaultCollation: 'pg_catalog."default"',
        }),
      }),
    );

    expect(explicitOriginUnknown.diagnostics).toEqual([
      {
        code: 'index-collation-inconclusive',
        side: 'before',
        reason: 'unknown-collation',
        schema: 'app',
        table: 'users',
        name: 'idx_users_email',
        position: 0,
        column: 'email',
        after: { name: 'C', origin: 'explicit' },
        sources: [source],
      },
    ]);

    const defaultToExplicit = compareMigrationIndexCollationDrift(
      base({
        before: inv([idx('app', 'users', 'idx_users_email', [key('email')])], {
          defaultCollation: 'pg_catalog."default"',
        }),
        after: inv([idx('app', 'users', 'idx_users_email', [key('email', 'C')])], {
          defaultCollation: 'pg_catalog."default"',
        }),
      }),
    );

    expect(defaultToExplicit.diagnostics).toEqual([
      {
        code: 'index-key-collation-changed',
        schema: 'app',
        table: 'users',
        name: 'idx_users_email',
        position: 0,
        column: 'email',
        before: { name: 'pg_catalog."default"', origin: 'default' },
        after: { name: 'C', origin: 'explicit' },
        sources: [source],
      },
    ]);

    const bothUnknown = compareMigrationIndexCollationDrift(
      base({
        before: inv([idx('app', 'users', 'idx_users_email', [key('email')])]),
        after: inv([idx('app', 'users', 'idx_users_email', [key('email')])]),
      }),
    );

    expect(bothUnknown.diagnostics).toEqual([
      {
        code: 'index-collation-inconclusive',
        side: 'both',
        reason: 'unknown-collation',
        schema: 'app',
        table: 'users',
        name: 'idx_users_email',
        position: 0,
        column: 'email',
        sources: [source],
      },
    ]);
  });

  it('leaves reordered or changed key identities inconclusive instead of misaligning collations', () => {
    const reordered = compareMigrationIndexCollationDrift(
      base({
        before: inv([
          idx('app', 'users', 'idx_users_names', [
            key('last_name', 'en_US'),
            key('first_name', 'C'),
          ]),
        ]),
        after: inv([
          idx('app', 'users', 'idx_users_names', [
            key('first_name', 'C'),
            key('last_name', 'en_US'),
          ]),
        ]),
      }),
    );

    expect(reordered.diagnostics).toEqual([
      {
        code: 'index-collation-inconclusive',
        side: 'both',
        reason: 'key-order-changed',
        schema: 'app',
        table: 'users',
        name: 'idx_users_names',
        sources: [source],
      },
    ]);
  });

  it('matches renamed indexes via explicit mappings and flags ambiguous renames', () => {
    const renamed = compareMigrationIndexCollationDrift(
      base({
        before: inv([idx('app', 'users', 'idx_old', [key('email', 'en_US')])]),
        after: inv([idx('app', 'users', 'idx_new', [key('email', 'C')])]),
        renames: [{ schema: 'app', table: 'users', from: 'idx_old', to: 'idx_new' }],
      }),
    );

    expect(renamed.diagnostics).toEqual([
      {
        code: 'index-key-collation-changed',
        schema: 'app',
        table: 'users',
        name: 'idx_old',
        afterName: 'idx_new',
        position: 0,
        column: 'email',
        before: { name: 'en_US', origin: 'explicit' },
        after: { name: 'C', origin: 'explicit' },
        sources: [source],
      },
    ]);

    const ambiguous = compareMigrationIndexCollationDrift(
      base({
        before: inv([
          idx('app', 'users', 'idx_a', [key('email', 'en_US')]),
          idx('app', 'users', 'idx_b', [key('email', 'en_US')]),
        ]),
        after: inv([idx('app', 'users', 'idx_target', [key('email', 'C')])]),
        renames: [
          { schema: 'app', table: 'users', from: 'idx_a', to: 'idx_target' },
          { schema: 'app', table: 'users', from: 'idx_b', to: 'idx_target' },
        ],
      }),
    );

    expect(ambiguous.diagnostics).toEqual([
      {
        code: 'index-collation-inconclusive',
        side: 'both',
        reason: 'ambiguous-rename',
        schema: 'app',
        table: 'users',
        name: 'idx_a',
        sources: [source],
      },
      {
        code: 'index-collation-inconclusive',
        side: 'both',
        reason: 'ambiguous-rename',
        schema: 'app',
        table: 'users',
        name: 'idx_b',
        sources: [source],
      },
      {
        code: 'index-collation-inconclusive',
        side: 'both',
        reason: 'ambiguous-rename',
        schema: 'app',
        table: 'users',
        name: 'idx_target',
        sources: [source],
      },
    ]);
  });

  it('distinguishes duplicate index names across schemas', () => {
    const result = compareMigrationIndexCollationDrift(
      base({
        before: inv([
          idx('alpha', 'users', 'idx_email', [key('email', 'C')]),
          idx('beta', 'users', 'idx_email', [key('email', 'en_US')]),
        ]),
        after: inv([
          idx('alpha', 'users', 'idx_email', [key('email', 'C')]),
          idx('beta', 'users', 'idx_email', [key('email', 'C')]),
        ]),
      }),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'index-key-collation-changed',
        schema: 'beta',
        table: 'users',
        name: 'idx_email',
        position: 0,
        column: 'email',
        before: { name: 'en_US', origin: 'explicit' },
        after: { name: 'C', origin: 'explicit' },
        sources: [source],
      },
    ]);
  });

  it('leaves expressions, incomplete metadata, duplicate identities and incomplete inventories inconclusive', () => {
    const incomplete = compareMigrationIndexCollationDrift(
      base({
        before: inv([idx('app', 'users', 'idx_users_email', [key('email', 'en_US')])], {
          complete: false,
        }),
        after: inv([idx('app', 'users', 'idx_users_email', [key('email', 'C')])]),
      }),
    );

    expect(incomplete.diagnostics).toEqual([
      {
        code: 'index-collation-inventory-incomplete',
        side: 'before',
        sources: [source],
      },
    ]);

    const inconclusive = compareMigrationIndexCollationDrift(
      base({
        before: inv([
          idx('app', 'users', 'idx_expr', [key('email', 'C')], { expressions: ['lower(email)'] }),
          idx('app', 'users', 'idx_dup', [key('email', 'C')]),
          idx('app', 'users', 'idx_dup', [key('email', 'en_US')]),
          { schema: 'app', table: 'users', name: 'idx_no_keys' },
          { table: 'users', name: 'idx_no_schema', keys: [key('email', 'C')] },
        ]),
        after: inv([
          idx('app', 'users', 'idx_expr', [key('email', 'en_US')]),
          idx('app', 'users', 'idx_dup', [key('email', 'C')]),
          idx('app', 'users', 'idx_no_keys', [key('email', 'C')]),
          idx('app', 'users', 'idx_no_schema', [key('email', 'C')]),
        ]),
      }),
    );

    expect(inconclusive.diagnostics).toEqual([
      {
        code: 'index-collation-inconclusive',
        side: 'before',
        reason: 'missing-metadata',
        table: 'users',
        name: 'idx_no_schema',
        sources: [source],
      },
      {
        code: 'index-collation-inconclusive',
        side: 'before',
        reason: 'ambiguous-identity',
        schema: 'app',
        table: 'users',
        name: 'idx_dup',
        sources: [source],
      },
      {
        code: 'index-collation-inconclusive',
        side: 'before',
        reason: 'expression-key',
        schema: 'app',
        table: 'users',
        name: 'idx_expr',
        sources: [source],
      },
      {
        code: 'index-collation-inconclusive',
        side: 'before',
        reason: 'missing-metadata',
        schema: 'app',
        table: 'users',
        name: 'idx_no_keys',
        sources: [source],
      },
    ]);
  });

  it('rejects malformed sources and inventories and does not mutate inputs', () => {
    expect(() =>
      compareMigrationIndexCollationDrift({
        ...base(),
        sources: [{ path: '../escape.sql', line: 1 }],
      }),
    ).toThrow('invalid source');

    expect(() =>
      compareMigrationIndexCollationDrift({
        ...base(),
        sources: [],
      }),
    ).toThrow('invalid sources');

    const input = base({
      sources: [
        { path: 'migrations/030_second.sql', line: 4 },
        { path: 'migrations/020_first.sql', line: 9 },
      ],
    });
    const snapshot = JSON.stringify(input);
    const result = compareMigrationIndexCollationDrift(input);
    expect(JSON.stringify(input)).toBe(snapshot);
    expect(result.diagnostics).toEqual([]);
  });
});
