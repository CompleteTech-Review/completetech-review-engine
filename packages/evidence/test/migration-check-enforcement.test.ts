import { describe, expect, it } from 'vitest';
import {
  compareMigrationCheckEnforcement,
  type CheckEnforcementDefinition,
  type MigrationCheckEnforcementInput,
} from '../src/migration-check-enforcement.js';

const source = { path: 'migrations/004.sql', line: 18 };
const check = (
  schema: string,
  table: string,
  name: string,
  overrides: Partial<CheckEnforcementDefinition> = {},
): CheckEnforcementDefinition => ({
  schema,
  table,
  name,
  expressionIdentity: 'expr-v1:positive-balance',
  enforcement: 'enabled',
  validated: true,
  ...overrides,
});
const inv = (constraints: readonly CheckEnforcementDefinition[], complete = true) => ({
  complete,
  constraints,
});
const base = (): MigrationCheckEnforcementInput => ({
  before: inv([check('app', 'accounts', 'balance_ck')]),
  after: inv([check('app', 'accounts', 'balance_ck', { enforcement: 'disabled' })]),
  sources: [source],
});

describe('migration check enforcement comparison', () => {
  it('reports only a retained same-expression enabled to disabled transition', () => {
    expect(compareMigrationCheckEnforcement(base())).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      observations: [
        {
          version: '1.0.0',
          kind: 'check-enforcement-disabled',
          schema: 'app',
          table: 'accounts',
          name: 'balance_ck',
          expressionIdentity: 'expr-v1:positive-balance',
          before: 'enabled',
          after: 'disabled',
          sources: [source],
        },
      ],
    });
  });

  it('qualifies identities by schema and leaves validation-only changes separate', () => {
    const input: MigrationCheckEnforcementInput = {
      ...base(),
      before: inv([check('app', 'accounts', 'same_ck'), check('archive', 'accounts', 'same_ck')]),
      after: inv([
        check('app', 'accounts', 'same_ck', { enforcement: 'disabled' }),
        check('archive', 'accounts', 'same_ck', { validated: false }),
      ]),
    };
    expect(compareMigrationCheckEnforcement(input).observations).toHaveLength(1);
    expect(compareMigrationCheckEnforcement(input).observations[0]).toMatchObject({
      schema: 'app',
    });
  });

  it('does not infer a transition for changed expressions, missing enforcement, or incomplete inventories', () => {
    const changed: MigrationCheckEnforcementInput = {
      ...base(),
      after: inv([
        check('app', 'accounts', 'balance_ck', {
          enforcement: 'disabled',
          expressionIdentity: 'expr-v1:different',
        }),
      ]),
    };
    expect(compareMigrationCheckEnforcement(changed).observations).toEqual([]);

    const missing: MigrationCheckEnforcementInput = {
      ...base(),
      after: inv([
        {
          schema: 'app',
          table: 'accounts',
          name: 'balance_ck',
          expressionIdentity: 'expr-v1:positive-balance',
        } as CheckEnforcementDefinition,
      ]),
    };
    expect(compareMigrationCheckEnforcement(missing).observations).toEqual([]);

    const incomplete: MigrationCheckEnforcementInput = {
      ...base(),
      before: inv([check('app', 'accounts', 'balance_ck')], false),
    };
    expect(compareMigrationCheckEnforcement(incomplete).observations).toEqual([]);
  });

  it('does not report a restoration or removal', () => {
    const restored: MigrationCheckEnforcementInput = {
      ...base(),
      before: inv([check('app', 'accounts', 'balance_ck', { enforcement: 'disabled' })]),
      after: inv([check('app', 'accounts', 'balance_ck')]),
    };
    expect(compareMigrationCheckEnforcement(restored).observations).toEqual([]);
    expect(compareMigrationCheckEnforcement({ ...restored, after: inv([]) }).observations).toEqual(
      [],
    );
  });

  it('is stable under inventory and source ordering', () => {
    const input: MigrationCheckEnforcementInput = {
      ...base(),
      before: inv([check('z', 't', 'z_ck'), check('a', 't', 'a_ck')]),
      after: inv([
        check('z', 't', 'z_ck', { enforcement: 'disabled' }),
        check('a', 't', 'a_ck', { enforcement: 'disabled' }),
      ]),
      sources: [{ path: 'migrations/z.sql', line: 4 }, source],
    };
    const expected = compareMigrationCheckEnforcement(input);
    const reordered: MigrationCheckEnforcementInput = {
      ...input,
      before: inv([...input.before.constraints].reverse()),
      after: inv([...input.after.constraints].reverse()),
      sources: [...input.sources].reverse(),
    };
    expect(compareMigrationCheckEnforcement(reordered)).toEqual(expected);
  });

  it('rejects duplicate identities and malformed migration locations', () => {
    const input: MigrationCheckEnforcementInput = {
      ...base(),
      before: inv([check('app', 'accounts', 'balance_ck'), check('app', 'accounts', 'balance_ck')]),
    };
    expect(() => compareMigrationCheckEnforcement(input)).toThrow();
    for (const bad of [
      { path: '../004.sql', line: 1 },
      { path: 'migrations/004.sql', line: 0 },
      { path: 'migrations/004.sql', line: 1.5 },
      { path: 'migrations/004.sql', line: 18 },
    ]) {
      expect(() =>
        compareMigrationCheckEnforcement({ ...base(), sources: [source, bad] }),
      ).toThrow();
    }
  });
});
