import { describe, expect, it } from 'vitest';
import {
  compareMigrationCheckConstraints,
  type CheckConstraintDefinition,
  type MigrationCheckConstraintsInput,
} from '../src/migration-check-constraints.js';

const source = { path: 'migrations/003.sql', line: 21 };
const check = (
  schema: string,
  table: string,
  name: string,
  fingerprint: string,
  normalizationVersion = 'v1',
): CheckConstraintDefinition => ({ schema, table, name, fingerprint, normalizationVersion });
const inv = (constraints: readonly CheckConstraintDefinition[], complete = true) => ({
  complete,
  constraints,
});
const base = (): MigrationCheckConstraintsInput => ({
  before: inv([check('app', 'accounts', 'accounts_status_ck', 'fp-a')]),
  after: inv([check('app', 'accounts', 'accounts_status_ck', 'fp-a')]),
  sources: [source],
});

describe('migration check constraint comparison', () => {
  it('distinguishes removal, same-name expression change and addition by qualified identity', () => {
    const input: MigrationCheckConstraintsInput = {
      ...base(),
      before: inv([
        check('app', 'accounts', 'removed_ck', 'old'),
        check('app', 'accounts', 'changed_ck', 'old'),
        check('one', 'items', 'same_ck', 'one'),
      ]),
      after: inv([
        check('app', 'accounts', 'changed_ck', 'new'),
        check('app', 'accounts', 'added_ck', 'new'),
        check('two', 'items', 'same_ck', 'two'),
      ]),
    };
    expect(compareMigrationCheckConstraints(input).diagnostics).toEqual([
      {
        code: 'check-constraint-added',
        schema: 'app',
        table: 'accounts',
        name: 'added_ck',
        sources: [source],
      },
      {
        code: 'check-constraint-expression-changed',
        schema: 'app',
        table: 'accounts',
        name: 'changed_ck',
        sources: [source],
      },
      {
        code: 'check-constraint-removed',
        schema: 'app',
        table: 'accounts',
        name: 'removed_ck',
        sources: [source],
      },
      {
        code: 'check-constraint-removed',
        schema: 'one',
        table: 'items',
        name: 'same_ck',
        sources: [source],
      },
      {
        code: 'check-constraint-added',
        schema: 'two',
        table: 'items',
        name: 'same_ck',
        sources: [source],
      },
    ]);
  });

  it('does not confirm changes when either inventory is incomplete', () => {
    const input = {
      ...base(),
      before: inv([], false),
      after: inv([check('app', 'accounts', 'new_ck', 'new')]),
    };
    expect(compareMigrationCheckConstraints(input).diagnostics).toEqual([
      { code: 'check-constraint-inventory-incomplete', side: 'before', sources: [source] },
    ]);
  });

  it('limits unresolved identities to named identities they could match', () => {
    const input: MigrationCheckConstraintsInput = {
      ...base(),
      before: inv([
        check('app', 'accounts', 'gone_ck', 'old'),
        check('app', 'items', 'possibly_gone_ck', 'old'),
        { schema: 'app', table: 'items' },
      ]),
      after: inv([]),
    };
    expect(compareMigrationCheckConstraints(input).diagnostics).toEqual([
      {
        code: 'check-constraint-insufficient-evidence',
        side: 'before',
        reason: 'unresolved-identity',
        schema: 'app',
        table: 'items',
        sources: [source],
      },
      {
        code: 'check-constraint-removed',
        schema: 'app',
        table: 'accounts',
        name: 'gone_ck',
        sources: [source],
      },
    ]);
  });

  it('treats missing and incompatible fingerprints as insufficient evidence', () => {
    const input: MigrationCheckConstraintsInput = {
      ...base(),
      before: inv([
        check('app', 'accounts', 'missing_ck', ''),
        check('app', 'accounts', 'version_ck', 'a', 'v1'),
      ]),
      after: inv([
        check('app', 'accounts', 'missing_ck', 'b'),
        check('app', 'accounts', 'version_ck', 'b', 'v2'),
      ]),
    };
    expect(compareMigrationCheckConstraints(input).diagnostics).toEqual([
      {
        code: 'check-constraint-insufficient-evidence',
        side: 'before',
        reason: 'missing-fingerprint',
        schema: 'app',
        table: 'accounts',
        name: 'missing_ck',
        sources: [source],
      },
      {
        code: 'check-constraint-insufficient-evidence',
        side: 'both',
        reason: 'incompatible-fingerprint-version',
        schema: 'app',
        table: 'accounts',
        name: 'version_ck',
        sources: [source],
      },
    ]);
  });

  it('rejects contradictory duplicate identities without reporting a change for them', () => {
    const input: MigrationCheckConstraintsInput = {
      ...base(),
      before: inv([
        check('app', 'accounts', 'status_ck', 'a'),
        check('app', 'accounts', 'status_ck', 'b'),
      ]),
      after: inv([check('app', 'accounts', 'status_ck', 'a')]),
    };
    expect(compareMigrationCheckConstraints(input).diagnostics).toEqual([
      {
        code: 'check-constraint-insufficient-evidence',
        side: 'before',
        reason: 'contradictory-duplicate',
        schema: 'app',
        table: 'accounts',
        name: 'status_ck',
        sources: [source],
      },
    ]);
  });

  it('deduplicates identical duplicates and returns deterministic static_tool attribution', () => {
    const input = {
      ...base(),
      before: inv([]),
      after: inv([
        check('app', 'accounts', 'added_ck', 'new'),
        check('app', 'accounts', 'added_ck', 'new'),
      ]),
      sources: [{ path: 'migrations/z.sql', line: 3 }, source],
    };
    const result = compareMigrationCheckConstraints(input);
    expect(result).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'check-constraint-added',
          schema: 'app',
          table: 'accounts',
          name: 'added_ck',
          sources: [source, { path: 'migrations/z.sql', line: 3 }],
        },
      ],
    });
    expect(compareMigrationCheckConstraints(input)).toEqual(result);
  });
});
