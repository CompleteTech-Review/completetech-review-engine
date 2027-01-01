import { describe, expect, it } from 'vitest';
import {
  DBT_SOURCE_TEST_COLUMN_RETARGET_VERSION,
  detectDbtSourceTestColumnRetarget,
  type DbtGenericTestAttachment,
  type DbtSourceColumnClassification,
  type DbtSourceEntry,
} from '../src/dbt-source-test-column-retarget.js';

const src = (package_name: string, source_name: string, table_name: string): DbtSourceEntry => ({
  unique_id: `source.${package_name}.${source_name}.${table_name}`,
  package_name,
  source_name,
  table_name,
});

const test = (
  unique_id: string,
  test_kind: string,
  attached_node: string | null,
  column_name: string | null,
  options: { scope?: 'source' | 'model' | 'unknown'; enabled?: boolean } = {},
): DbtGenericTestAttachment => ({
  unique_id,
  test_kind,
  attached_node,
  column_name,
  scope: options.scope ?? 'source',
  enabled: options.enabled ?? true,
});

const classify = (
  source_id: string,
  column_name: string,
  classification = 'pii',
): DbtSourceColumnClassification => ({
  source_id,
  column_name,
  classification,
});

describe('detectDbtSourceTestColumnRetarget', () => {
  it('detects a retained source generic test retargeted to another column', () => {
    const users = src('analytics', 'raw', 'users');
    const result = detectDbtSourceTestColumnRetarget({
      before: {
        sources: [users],
        tests: [test('test.analytics.not_null_users_email', 'not_null', users.unique_id, 'email')],
      },
      after: {
        sources: [users],
        tests: [
          test('test.analytics.not_null_users_email', 'not_null', users.unique_id, 'created_at'),
        ],
      },
      classifications: [classify(users.unique_id, 'email', 'pii')],
    });

    expect(result.validatorVersion).toBe(DBT_SOURCE_TEST_COLUMN_RETARGET_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.truncated).toBe(false);
    expect(result.diagnostics).toEqual([]);
    expect(result.findings).toEqual([
      {
        code: 'retargeted-column-coverage-loss',
        test_id: 'test.analytics.not_null_users_email',
        test_kind: 'not_null',
        source_id: users.unique_id,
        previous_column: 'email',
        new_column: 'created_at',
        classification: 'pii',
        status: 'retargeted-active',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps disabled retargeted tests distinct from active retargets', () => {
    const users = src('analytics', 'raw', 'users');
    const result = detectDbtSourceTestColumnRetarget({
      before: {
        sources: [users],
        tests: [
          test('test.analytics.not_null_users_email', 'not_null', users.unique_id, 'email'),
          test('test.analytics.unique_users_ssn', 'unique', users.unique_id, 'ssn'),
        ],
      },
      after: {
        sources: [users],
        tests: [
          test('test.analytics.not_null_users_email', 'not_null', users.unique_id, 'label', {
            enabled: false,
          }),
          test('test.analytics.unique_users_ssn', 'unique', users.unique_id, 'label', {
            enabled: true,
          }),
        ],
      },
      classifications: [
        classify(users.unique_id, 'email', 'pii'),
        classify(users.unique_id, 'ssn', 'restricted'),
      ],
    });

    expect(result.findings).toEqual([
      {
        code: 'retargeted-column-coverage-loss',
        test_id: 'test.analytics.not_null_users_email',
        test_kind: 'not_null',
        source_id: users.unique_id,
        previous_column: 'email',
        new_column: 'label',
        classification: 'pii',
        status: 'retargeted-disabled',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'retargeted-column-coverage-loss',
        test_id: 'test.analytics.unique_users_ssn',
        test_kind: 'unique',
        source_id: users.unique_id,
        previous_column: 'ssn',
        new_column: 'label',
        classification: 'restricted',
        status: 'retargeted-active',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps two same-named sources in separate packages isolated', () => {
    const pkgAUsers = src('pkg_a', 'raw', 'users');
    const pkgBUsers = src('pkg_b', 'raw', 'users');
    const result = detectDbtSourceTestColumnRetarget({
      before: {
        sources: [pkgAUsers, pkgBUsers],
        tests: [
          test('test.pkg_a.not_null_users_email', 'not_null', pkgAUsers.unique_id, 'email'),
          test('test.pkg_b.not_null_users_email', 'not_null', pkgBUsers.unique_id, 'email'),
        ],
      },
      after: {
        sources: [pkgAUsers, pkgBUsers],
        tests: [
          test('test.pkg_a.not_null_users_email', 'not_null', pkgAUsers.unique_id, 'other'),
          test('test.pkg_b.not_null_users_email', 'not_null', pkgBUsers.unique_id, 'email'),
        ],
      },
      classifications: [
        classify(pkgAUsers.unique_id, 'email', 'pii'),
        classify(pkgBUsers.unique_id, 'email', 'pii'),
      ],
    });

    expect(result.findings).toEqual([
      {
        code: 'retargeted-column-coverage-loss',
        test_id: 'test.pkg_a.not_null_users_email',
        test_kind: 'not_null',
        source_id: pkgAUsers.unique_id,
        previous_column: 'email',
        new_column: 'other',
        classification: 'pii',
        status: 'retargeted-active',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('preserves aggregate coverage across column swaps and equivalent replacements', () => {
    const users = src('analytics', 'raw', 'users');
    const swap = detectDbtSourceTestColumnRetarget({
      before: {
        sources: [users],
        tests: [
          test('test.analytics.not_null_a', 'not_null', users.unique_id, 'email'),
          test('test.analytics.not_null_b', 'not_null', users.unique_id, 'phone'),
        ],
      },
      after: {
        sources: [users],
        tests: [
          test('test.analytics.not_null_a', 'not_null', users.unique_id, 'phone'),
          test('test.analytics.not_null_b', 'not_null', users.unique_id, 'email'),
        ],
      },
      classifications: [
        classify(users.unique_id, 'email', 'pii'),
        classify(users.unique_id, 'phone', 'pii'),
      ],
    });
    expect(swap.findings).toEqual([]);

    const replacement = detectDbtSourceTestColumnRetarget({
      before: {
        sources: [users],
        tests: [test('test.analytics.old', 'not_null', users.unique_id, 'email')],
      },
      after: {
        sources: [users],
        tests: [
          test('test.analytics.old', 'not_null', users.unique_id, 'note'),
          test('test.analytics.replacement', 'not_null', users.unique_id, 'email'),
        ],
      },
      classifications: [classify(users.unique_id, 'email', 'pii')],
    });
    expect(replacement.findings).toEqual([]);
  });

  it('preserves original protection when a second enabled test remains on the column', () => {
    const users = src('analytics', 'raw', 'users');
    const protectedResult = detectDbtSourceTestColumnRetarget({
      before: {
        sources: [users],
        tests: [
          test('test.analytics.email_1', 'not_null', users.unique_id, 'email'),
          test('test.analytics.email_2', 'not_null', users.unique_id, 'email'),
        ],
      },
      after: {
        sources: [users],
        tests: [
          test('test.analytics.email_1', 'not_null', users.unique_id, 'note'),
          test('test.analytics.email_2', 'not_null', users.unique_id, 'email'),
        ],
      },
      classifications: [classify(users.unique_id, 'email', 'pii')],
    });
    expect(protectedResult.findings).toEqual([]);

    const disabledBackup = detectDbtSourceTestColumnRetarget({
      before: {
        sources: [users],
        tests: [
          test('test.analytics.email_1', 'not_null', users.unique_id, 'email'),
          test('test.analytics.email_2', 'not_null', users.unique_id, 'email'),
        ],
      },
      after: {
        sources: [users],
        tests: [
          test('test.analytics.email_1', 'not_null', users.unique_id, 'note'),
          test('test.analytics.email_2', 'not_null', users.unique_id, 'email', { enabled: false }),
        ],
      },
      classifications: [classify(users.unique_id, 'email', 'pii')],
    });
    expect(disabledBackup.findings).toHaveLength(1);
    expect(disabledBackup.findings[0]?.test_id).toBe('test.analytics.email_1');
  });

  it('reports missing attachment metadata and unresolved sources without false findings', () => {
    const users = src('analytics', 'raw', 'users');
    const result = detectDbtSourceTestColumnRetarget({
      before: {
        sources: [users],
        tests: [
          test('test.analytics.missing_col', 'not_null', users.unique_id, null),
          test('test.analytics.unknown_scope', 'not_null', users.unique_id, 'email', {
            scope: 'unknown',
          }),
          test('test.analytics.dangling', 'not_null', 'source.analytics.raw.ghost', 'email'),
        ],
      },
      after: {
        sources: [users],
        tests: [
          test('test.analytics.missing_col', 'not_null', users.unique_id, 'other'),
          test('test.analytics.unknown_scope', 'not_null', users.unique_id, 'other', {
            scope: 'source',
          }),
          test('test.analytics.dangling', 'not_null', 'source.analytics.raw.ghost', 'other'),
        ],
      },
      classifications: [classify(users.unique_id, 'email', 'pii')],
    });

    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-attachment-metadata',
        side: 'before',
        test_id: 'test.analytics.missing_col',
      },
      {
        code: 'missing-attachment-metadata',
        side: 'before',
        test_id: 'test.analytics.unknown_scope',
      },
      {
        code: 'unresolved-source',
        side: 'after',
        test_id: 'test.analytics.dangling',
        source_id: 'source.analytics.raw.ghost',
      },
      {
        code: 'unresolved-source',
        side: 'before',
        test_id: 'test.analytics.dangling',
        source_id: 'source.analytics.raw.ghost',
      },
    ]);
  });

  it('ignores model-level tests and unclassified source columns', () => {
    const users = src('analytics', 'raw', 'users');
    const result = detectDbtSourceTestColumnRetarget({
      before: {
        sources: [users],
        tests: [
          test('test.analytics.model_test', 'unique', 'model.analytics.stg_users', 'email', {
            scope: 'model',
          }),
          test('test.analytics.unclassified', 'not_null', users.unique_id, 'nickname'),
        ],
      },
      after: {
        sources: [users],
        tests: [
          test('test.analytics.model_test', 'unique', 'model.analytics.stg_users', 'id', {
            scope: 'model',
          }),
          test('test.analytics.unclassified', 'not_null', users.unique_id, 'bio'),
        ],
      },
      classifications: [classify(users.unique_id, 'email', 'pii')],
    });

    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('rejects ambiguous duplicate identities and mismatched source unique_ids', () => {
    const users = src('analytics', 'raw', 'users');
    expect(() =>
      detectDbtSourceTestColumnRetarget({
        before: { sources: [users, users], tests: [] },
        after: { sources: [users], tests: [] },
        classifications: [],
      }),
    ).toThrow('invalid dbt source test column retarget input');

    expect(() =>
      detectDbtSourceTestColumnRetarget({
        before: {
          sources: [users],
          tests: [
            test('test.analytics.dup', 'not_null', users.unique_id, 'email'),
            test('test.analytics.dup', 'not_null', users.unique_id, 'phone'),
          ],
        },
        after: { sources: [users], tests: [] },
        classifications: [],
      }),
    ).toThrow('invalid dbt source test column retarget input');

    expect(() =>
      detectDbtSourceTestColumnRetarget({
        before: { sources: [users], tests: [] },
        after: { sources: [users], tests: [] },
        classifications: [
          classify(users.unique_id, 'email', 'pii'),
          classify(users.unique_id, 'email', 'restricted'),
        ],
      }),
    ).toThrow('invalid dbt source test column retarget input');

    expect(() =>
      detectDbtSourceTestColumnRetarget({
        before: {
          sources: [
            {
              unique_id: 'source.other.raw.users',
              package_name: 'analytics',
              source_name: 'raw',
              table_name: 'users',
            },
          ],
          tests: [],
        },
        after: { sources: [], tests: [] },
        classifications: [],
      }),
    ).toThrow('invalid dbt source test column retarget input');
  });

  it('sorts findings deterministically and bounds oversized inputs and outputs', () => {
    const users = src('analytics', 'raw', 'users');
    const orders = src('analytics', 'raw', 'orders');
    const sorted = detectDbtSourceTestColumnRetarget({
      before: {
        sources: [orders, users],
        tests: [
          test('test.analytics.z', 'unique', users.unique_id, 'email'),
          test('test.analytics.a', 'not_null', orders.unique_id, 'customer_email'),
        ],
      },
      after: {
        sources: [orders, users],
        tests: [
          test('test.analytics.z', 'unique', users.unique_id, 'x'),
          test('test.analytics.a', 'not_null', orders.unique_id, 'y'),
        ],
      },
      classifications: [
        classify(users.unique_id, 'email', 'pii'),
        classify(orders.unique_id, 'customer_email', 'pii'),
      ],
    });
    expect(sorted.findings.map((finding) => finding.source_id)).toEqual([
      orders.unique_id,
      users.unique_id,
    ]);

    const manyTestsBefore = Array.from({ length: 1_050 }, (_, index) =>
      test(`test.analytics.t_${index}`, 'not_null', users.unique_id, `col_${index}`),
    );
    const manyTestsAfter = Array.from({ length: 1_050 }, (_, index) =>
      test(`test.analytics.t_${index}`, 'not_null', users.unique_id, `new_col_${index}`),
    );
    const manyClasses = Array.from({ length: 1_050 }, (_, index) =>
      classify(users.unique_id, `col_${index}`, 'pii'),
    );
    const capped = detectDbtSourceTestColumnRetarget({
      before: { sources: [users], tests: manyTestsBefore },
      after: { sources: [users], tests: manyTestsAfter },
      classifications: manyClasses,
    });
    expect(capped.findings).toHaveLength(1_000);
    expect(capped.truncated).toBe(true);

    expect(() =>
      detectDbtSourceTestColumnRetarget({
        before: {
          sources: [users],
          tests: Array.from({ length: 5_001 }, (_, index) =>
            test(`test.analytics.t_${index}`, 'not_null', users.unique_id, 'email'),
          ),
        },
        after: { sources: [users], tests: [] },
        classifications: [],
      }),
    ).toThrow('invalid dbt source test column retarget input');
  });
});
