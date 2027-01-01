import { describe, expect, it } from 'vitest';
import {
  compareMigrationCheckValidation,
  type CheckValidationDefinition,
  type MigrationCheckValidationInput,
} from '../src/migration-check-validation.js';

const source = { path: 'migrations/011.sql', line: 27 };
const check = (
  schema: string,
  table: string,
  name: string,
  overrides: Partial<CheckValidationDefinition> = {},
): CheckValidationDefinition => ({
  schema,
  table,
  name,
  definitionIdentity: 'check-v1:positive-balance',
  enforcement: 'enabled',
  validation: 'validated',
  ...overrides,
});
const inv = (constraints: readonly CheckValidationDefinition[], complete = true) => ({
  complete,
  constraints,
});
const base = (): MigrationCheckValidationInput => ({
  before: inv([check('app', 'accounts', 'balance_ck')]),
  after: inv([check('app', 'accounts', 'balance_ck', { validation: 'unvalidated' })]),
  sources: [source],
});

describe('migration CHECK validation comparison', () => {
  it('reports validation loss only for a retained identical definition', () => {
    const input: MigrationCheckValidationInput = {
      ...base(),
      after: inv([
        check('app', 'accounts', 'balance_ck', {
          validation: 'unvalidated',
          enforcement: 'enabled',
        }),
      ]),
    };
    expect(compareMigrationCheckValidation(input)).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'check-validation-lost',
          schema: 'app',
          table: 'accounts',
          name: 'balance_ck',
          definitionIdentity: 'check-v1:positive-balance',
          sources: [source],
        },
      ],
    });
  });

  it('qualifies identical names by schema and permits validation to be regained', () => {
    const input: MigrationCheckValidationInput = {
      ...base(),
      before: inv([check('app', 'accounts', 'same_ck'), check('archive', 'accounts', 'same_ck')]),
      after: inv([
        check('app', 'accounts', 'same_ck', { validation: 'unvalidated' }),
        check('archive', 'accounts', 'same_ck'),
      ]),
    };
    expect(compareMigrationCheckValidation(input).diagnostics).toMatchObject([
      { code: 'check-validation-lost', schema: 'app' },
    ]);
    const regained: MigrationCheckValidationInput = {
      ...input,
      before: inv([check('app', 'accounts', 'same_ck', { validation: 'unvalidated' })]),
      after: inv([check('app', 'accounts', 'same_ck')]),
    };
    expect(compareMigrationCheckValidation(regained).diagnostics).toEqual([]);
  });

  it('keeps replaced definitions and unresolved validation distinct from regression', () => {
    const replaced: MigrationCheckValidationInput = {
      ...base(),
      after: inv([
        check('app', 'accounts', 'balance_ck', {
          definitionIdentity: 'check-v1:nonnegative',
          validation: 'unvalidated',
        }),
      ]),
    };
    expect(compareMigrationCheckValidation(replaced).diagnostics).toEqual([
      {
        code: 'check-definition-replaced',
        schema: 'app',
        table: 'accounts',
        name: 'balance_ck',
        beforeDefinitionIdentity: 'check-v1:positive-balance',
        afterDefinitionIdentity: 'check-v1:nonnegative',
        sources: [source],
      },
    ]);
    const unknown: MigrationCheckValidationInput = {
      ...base(),
      after: inv([check('app', 'accounts', 'balance_ck', { validation: 'unknown' })]),
    };
    expect(compareMigrationCheckValidation(unknown).diagnostics).toMatchObject([
      { code: 'check-validation-unknown', validation: 'after' },
    ]);
  });

  it('reports incomplete catalogs without claiming regression', () => {
    const input: MigrationCheckValidationInput = {
      ...base(),
      after: inv([check('app', 'accounts', 'balance_ck', { validation: 'unvalidated' })], false),
    };
    expect(compareMigrationCheckValidation(input).diagnostics).toEqual([
      { code: 'check-validation-inventory-incomplete', side: 'after', sources: [source] },
    ]);
  });

  it('rejects duplicate qualified identities and malformed evidence', () => {
    const input: MigrationCheckValidationInput = {
      ...base(),
      before: inv([check('app', 'accounts', 'same'), check('app', 'accounts', 'same')]),
    };
    expect(() => compareMigrationCheckValidation(input)).toThrow();
    expect(() => compareMigrationCheckValidation({ ...base(), sources: [] })).toThrow();
    expect(() =>
      compareMigrationCheckValidation({
        ...base(),
        before: inv([check('app', 'accounts', 'same', { definitionIdentity: '' })]),
      }),
    ).toThrow();
  });

  it('returns deterministic diagnostics and source coordinates', () => {
    const input: MigrationCheckValidationInput = {
      ...base(),
      before: inv([check('z', 't', 'z_ck'), check('a', 't', 'a_ck')]),
      after: inv([
        check('z', 't', 'z_ck', { validation: 'unvalidated' }),
        check('a', 't', 'a_ck', { validation: 'unvalidated' }),
      ]),
      sources: [{ path: 'migrations/z.sql', line: 8 }, source],
    };
    const result = compareMigrationCheckValidation(input);
    expect(
      compareMigrationCheckValidation({
        ...input,
        before: inv([...input.before.constraints].reverse()),
        after: inv([...input.after.constraints].reverse()),
        sources: [...input.sources].reverse(),
      }),
    ).toEqual(result);
    expect(
      result.diagnostics
        .filter((diagnostic) => diagnostic.code === 'check-validation-lost')
        .map((diagnostic) => diagnostic.schema),
    ).toEqual(['a', 'z']);
  });
});
