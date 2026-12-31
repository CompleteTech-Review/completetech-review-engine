import { describe, expect, it } from 'vitest';
import {
  analyzeMigrationGeneratedExpressionDrift,
  type MigrationGeneratedExpressionObservation,
} from '../src/migration-generated-expression-drift.js';

const col = (schema: string, table: string, column: string, nullable = false) => ({
  schema,
  table,
  column,
  nullable,
});
const id = (schema: string, table: string, column: string) => ({ schema, table, column });
const observed = (
  schema: string,
  table: string,
  column: string,
  generation: MigrationGeneratedExpressionObservation['generation'],
  expressionDigest?: string,
  normalizationVersion?: string,
): MigrationGeneratedExpressionObservation => ({
  column: id(schema, table, column),
  generation,
  ...(expressionDigest !== undefined ? { expressionDigest } : {}),
  ...(normalizationVersion !== undefined ? { normalizationVersion } : {}),
});
const ref = { path: 'migrations/020_generated_expr.sql', line: 18 };

const base = () => ({
  before: { complete: true, columns: [col('public', 'orders', 'total')] },
  after: { complete: true, columns: [col('public', 'orders', 'total')] },
  beforeObservations: [observed('public', 'orders', 'total', 'stored', 'sha256:aaa', 'norm-v1')],
  afterObservations: [observed('public', 'orders', 'total', 'stored', 'sha256:bbb', 'norm-v1')],
  renames: [],
  sources: [ref],
});

describe('migration generated expression drift', () => {
  it('flags changed expressions on stored and virtual retained columns with static_tool ceiling', () => {
    const stored = analyzeMigrationGeneratedExpressionDrift(base());
    expect(stored).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'generated-expression-changed',
          column: id('public', 'orders', 'total'),
          beforeGeneration: 'stored',
          afterGeneration: 'stored',
          sources: [ref],
        },
      ],
    });

    const virtualInput = base();
    virtualInput.beforeObservations = [
      observed('public', 'orders', 'total', 'virtual', 'sha256:111', 'norm-v1'),
    ];
    virtualInput.afterObservations = [
      observed('public', 'orders', 'total', 'virtual', 'sha256:222', 'norm-v1'),
    ];
    expect(analyzeMigrationGeneratedExpressionDrift(virtualInput)).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'generated-expression-changed',
          column: id('public', 'orders', 'total'),
          beforeGeneration: 'virtual',
          afterGeneration: 'virtual',
          sources: [ref],
        },
      ],
    });
  });

  it('ignores identical digests after an explicit rename and reports changed digests with renamedTo', () => {
    const unchangedRenamed = analyzeMigrationGeneratedExpressionDrift({
      before: { complete: true, columns: [col('public', 'orders', 'old_total')] },
      after: { complete: true, columns: [col('public', 'orders', 'new_total')] },
      beforeObservations: [
        observed('public', 'orders', 'old_total', 'stored', 'sha256:same', 'norm-v1'),
      ],
      afterObservations: [
        observed('public', 'orders', 'new_total', 'stored', 'sha256:same', 'norm-v1'),
      ],
      renames: [
        { from: id('public', 'orders', 'old_total'), to: id('public', 'orders', 'new_total') },
      ],
      sources: [ref],
    });
    expect(unchangedRenamed.diagnostics).toEqual([]);

    const changedRenamed = analyzeMigrationGeneratedExpressionDrift({
      before: { complete: true, columns: [col('public', 'orders', 'old_total')] },
      after: { complete: true, columns: [col('public', 'orders', 'new_total')] },
      beforeObservations: [
        observed('public', 'orders', 'old_total', 'virtual', 'sha256:before', 'norm-v1'),
      ],
      afterObservations: [
        observed('public', 'orders', 'new_total', 'virtual', 'sha256:after', 'norm-v1'),
      ],
      renames: [
        { from: id('public', 'orders', 'old_total'), to: id('public', 'orders', 'new_total') },
      ],
      sources: [ref],
    });
    expect(changedRenamed.diagnostics).toEqual([
      {
        code: 'generated-expression-changed',
        column: id('public', 'orders', 'old_total'),
        renamedTo: id('public', 'orders', 'new_total'),
        beforeGeneration: 'virtual',
        afterGeneration: 'virtual',
        sources: [ref],
      },
    ]);
  });

  it('reports a changed dependency expression on an unchanged storage mode column', () => {
    const result = analyzeMigrationGeneratedExpressionDrift({
      before: {
        complete: true,
        columns: [
          col('public', 'invoices', 'tax_amount'),
          col('public', 'invoices', 'grand_total'),
        ],
      },
      after: {
        complete: true,
        columns: [
          col('public', 'invoices', 'tax_amount'),
          col('public', 'invoices', 'grand_total'),
        ],
      },
      beforeObservations: [
        observed('public', 'invoices', 'tax_amount', 'none'),
        observed('public', 'invoices', 'grand_total', 'stored', 'sha256:dep-v1', 'norm-v1'),
      ],
      afterObservations: [
        observed('public', 'invoices', 'tax_amount', 'none'),
        observed('public', 'invoices', 'grand_total', 'stored', 'sha256:dep-v2', 'norm-v1'),
      ],
      renames: [],
      sources: [{ path: 'migrations/021_dependency_expr.sql', line: 7 }],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'generated-expression-changed',
        column: id('public', 'invoices', 'grand_total'),
        beforeGeneration: 'stored',
        afterGeneration: 'stored',
        sources: [{ path: 'migrations/021_dependency_expr.sql', line: 7 }],
      },
    ]);
  });

  it('keeps same-named columns in distinct schemas separate', () => {
    const result = analyzeMigrationGeneratedExpressionDrift({
      before: {
        complete: true,
        columns: [col('public', 'orders', 'total'), col('billing', 'orders', 'total')],
      },
      after: {
        complete: true,
        columns: [col('public', 'orders', 'total'), col('billing', 'orders', 'total')],
      },
      beforeObservations: [
        observed('public', 'orders', 'total', 'stored', 'sha256:pub-1', 'norm-v1'),
        observed('billing', 'orders', 'total', 'stored', 'sha256:bill-1', 'norm-v1'),
      ],
      afterObservations: [
        observed('public', 'orders', 'total', 'stored', 'sha256:pub-2', 'norm-v1'),
        observed('billing', 'orders', 'total', 'stored', 'sha256:bill-1', 'norm-v1'),
      ],
      renames: [],
      sources: [ref],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'generated-expression-changed',
        column: id('public', 'orders', 'total'),
        beforeGeneration: 'stored',
        afterGeneration: 'stored',
        sources: [ref],
      },
    ]);
  });

  it('keeps unknown modes, missing observations, missing digests and incompatible versions inconclusive', () => {
    const result = analyzeMigrationGeneratedExpressionDrift({
      before: {
        complete: true,
        columns: [
          col('public', 'orders', 'unknown_mode'),
          col('public', 'orders', 'missing_before'),
          col('public', 'orders', 'missing_after'),
          col('public', 'orders', 'missing_digest'),
          col('public', 'orders', 'missing_version'),
          col('public', 'orders', 'version_mismatch'),
        ],
      },
      after: {
        complete: true,
        columns: [
          col('public', 'orders', 'unknown_mode'),
          col('public', 'orders', 'missing_before'),
          col('public', 'orders', 'missing_after'),
          col('public', 'orders', 'missing_digest'),
          col('public', 'orders', 'missing_version'),
          col('public', 'orders', 'version_mismatch'),
        ],
      },
      beforeObservations: [
        observed('public', 'orders', 'unknown_mode', 'unknown', 'sha256:a', 'norm-v1'),
        observed('public', 'orders', 'missing_after', 'stored', 'sha256:a', 'norm-v1'),
        observed('public', 'orders', 'missing_digest', 'stored', undefined, 'norm-v1'),
        observed('public', 'orders', 'missing_version', 'virtual', 'sha256:a'),
        observed('public', 'orders', 'version_mismatch', 'stored', 'sha256:a', 'norm-v1'),
      ],
      afterObservations: [
        observed('public', 'orders', 'unknown_mode', 'stored', 'sha256:a', 'norm-v1'),
        observed('public', 'orders', 'missing_before', 'stored', 'sha256:a', 'norm-v1'),
        observed('public', 'orders', 'missing_digest', 'stored', 'sha256:b', 'norm-v1'),
        observed('public', 'orders', 'missing_version', 'virtual', 'sha256:b', 'norm-v1'),
        observed('public', 'orders', 'version_mismatch', 'stored', 'sha256:a', 'norm-v2'),
      ],
      renames: [],
      sources: [ref],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'generated-expression-unknown',
        column: id('public', 'orders', 'missing_after'),
        beforeGeneration: 'stored',
        afterGeneration: 'unknown',
        reason: 'missing-observation',
        sources: [ref],
      },
      {
        code: 'generated-expression-unknown',
        column: id('public', 'orders', 'missing_before'),
        beforeGeneration: 'unknown',
        afterGeneration: 'stored',
        reason: 'missing-observation',
        sources: [ref],
      },
      {
        code: 'generated-expression-unknown',
        column: id('public', 'orders', 'missing_digest'),
        beforeGeneration: 'stored',
        afterGeneration: 'stored',
        reason: 'missing-expression-digest',
        sources: [ref],
      },
      {
        code: 'generated-expression-unknown',
        column: id('public', 'orders', 'missing_version'),
        beforeGeneration: 'virtual',
        afterGeneration: 'virtual',
        reason: 'missing-normalization-version',
        sources: [ref],
      },
      {
        code: 'generated-expression-unknown',
        column: id('public', 'orders', 'unknown_mode'),
        beforeGeneration: 'unknown',
        afterGeneration: 'stored',
        reason: 'unknown-mode',
        sources: [ref],
      },
      {
        code: 'generated-expression-unknown',
        column: id('public', 'orders', 'version_mismatch'),
        beforeGeneration: 'stored',
        afterGeneration: 'stored',
        reason: 'incompatible-normalization-version',
        sources: [ref],
      },
    ]);
  });

  it('skips storage mode transitions, ordinary columns, added columns and removed columns', () => {
    const result = analyzeMigrationGeneratedExpressionDrift({
      before: {
        complete: true,
        columns: [
          col('public', 'orders', 'ordinary'),
          col('public', 'orders', 'became_gen'),
          col('public', 'orders', 'switched_mode'),
          col('public', 'orders', 'dropped_gen'),
          col('public', 'orders', 'removed'),
        ],
      },
      after: {
        complete: true,
        columns: [
          col('public', 'orders', 'ordinary'),
          col('public', 'orders', 'became_gen'),
          col('public', 'orders', 'switched_mode'),
          col('public', 'orders', 'dropped_gen'),
          col('public', 'orders', 'added'),
        ],
      },
      beforeObservations: [
        observed('public', 'orders', 'ordinary', 'none'),
        observed('public', 'orders', 'became_gen', 'none'),
        observed('public', 'orders', 'switched_mode', 'stored', 'sha256:a', 'norm-v1'),
        observed('public', 'orders', 'dropped_gen', 'virtual', 'sha256:a', 'norm-v1'),
        observed('public', 'orders', 'removed', 'stored', 'sha256:a', 'norm-v1'),
      ],
      afterObservations: [
        observed('public', 'orders', 'ordinary', 'none'),
        observed('public', 'orders', 'became_gen', 'stored', 'sha256:b', 'norm-v1'),
        observed('public', 'orders', 'switched_mode', 'virtual', 'sha256:b', 'norm-v1'),
        observed('public', 'orders', 'dropped_gen', 'none'),
        observed('public', 'orders', 'added', 'stored', 'sha256:b', 'norm-v1'),
      ],
      renames: [],
      sources: [ref],
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('does not infer equivalence from formatting and never leaks raw SQL or mutates input', () => {
    const rawInput = {
      ...base(),
      beforeObservations: [
        {
          column: id('public', 'orders', 'total'),
          generation: 'stored' as const,
          expressionDigest: 'sha256:ABC',
          normalizationVersion: 'norm-v1',
          expression: 'price * quantity',
        },
      ],
      afterObservations: [
        {
          column: id('public', 'orders', 'total'),
          generation: 'stored' as const,
          expressionDigest: 'sha256:abc',
          normalizationVersion: 'norm-v1',
          expression: 'PRICE * QUANTITY',
        },
      ],
      sources: [ref, { path: 'migrations/001_init.sql', line: 4 }],
    };
    const snapshot = structuredClone(rawInput);
    const result = analyzeMigrationGeneratedExpressionDrift(rawInput);
    expect(rawInput).toEqual(snapshot);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('price * quantity');
    expect(serialized).not.toContain('PRICE * QUANTITY');
    expect(serialized).not.toContain('sha256:ABC');
    expect(serialized).not.toContain('sha256:abc');
    expect(result.diagnostics).toEqual([
      {
        code: 'generated-expression-changed',
        column: id('public', 'orders', 'total'),
        beforeGeneration: 'stored',
        afterGeneration: 'stored',
        sources: [{ path: 'migrations/001_init.sql', line: 4 }, ref],
      },
    ]);
  });

  it('rejects incomplete inventories, conflicting renames and duplicate entries', () => {
    const input = base();
    expect(() =>
      analyzeMigrationGeneratedExpressionDrift({
        ...input,
        before: { complete: false, columns: input.before.columns },
      }),
    ).toThrow('incomplete inventory');

    expect(() =>
      analyzeMigrationGeneratedExpressionDrift({
        ...input,
        after: { complete: false, columns: input.after.columns },
      }),
    ).toThrow('incomplete inventory');

    expect(() =>
      analyzeMigrationGeneratedExpressionDrift({
        ...input,
        before: { complete: true, columns: [...input.before.columns, input.before.columns[0]!] },
      }),
    ).toThrow('duplicate inventory column');

    expect(() =>
      analyzeMigrationGeneratedExpressionDrift({
        ...input,
        beforeObservations: [...input.beforeObservations, input.beforeObservations[0]!],
      }),
    ).toThrow('duplicate observation');

    expect(() =>
      analyzeMigrationGeneratedExpressionDrift({
        ...input,
        afterObservations: [...input.afterObservations, input.afterObservations[0]!],
      }),
    ).toThrow('duplicate observation');

    expect(() =>
      analyzeMigrationGeneratedExpressionDrift({
        before: {
          complete: true,
          columns: [col('public', 'orders', 'a'), col('public', 'orders', 'b')],
        },
        after: { complete: true, columns: [col('public', 'orders', 'x')] },
        beforeObservations: [],
        afterObservations: [],
        renames: [
          { from: id('public', 'orders', 'a'), to: id('public', 'orders', 'x') },
          { from: id('public', 'orders', 'b'), to: id('public', 'orders', 'x') },
        ],
        sources: [ref],
      }),
    ).toThrow('conflicting rename');

    expect(() =>
      analyzeMigrationGeneratedExpressionDrift({
        before: { complete: true, columns: [col('public', 'orders', 'a')] },
        after: { complete: true, columns: [col('billing', 'orders', 'b')] },
        beforeObservations: [],
        afterObservations: [],
        renames: [{ from: id('public', 'orders', 'a'), to: id('billing', 'orders', 'b') }],
        sources: [ref],
      }),
    ).toThrow('conflicting rename');

    expect(() =>
      analyzeMigrationGeneratedExpressionDrift({
        before: {
          complete: true,
          columns: [col('public', 'orders', 'a'), col('public', 'orders', 'b')],
        },
        after: { complete: true, columns: [col('public', 'orders', 'b')] },
        beforeObservations: [],
        afterObservations: [],
        renames: [{ from: id('public', 'orders', 'a'), to: id('public', 'orders', 'b') }],
        sources: [ref],
      }),
    ).toThrow('conflicting rename');
  });

  it('rejects malformed digests, versions, missing sources and oversized inventories', () => {
    const input = base();
    expect(() =>
      analyzeMigrationGeneratedExpressionDrift({
        ...input,
        beforeObservations: [observed('public', 'orders', 'total', 'stored', '   ', 'norm-v1')],
      }),
    ).toThrow('invalid observation');

    expect(() =>
      analyzeMigrationGeneratedExpressionDrift({
        ...input,
        afterObservations: [observed('public', 'orders', 'total', 'stored', 'sha256:b', '')],
      }),
    ).toThrow('invalid observation');

    expect(() => analyzeMigrationGeneratedExpressionDrift({ ...input, sources: [] })).toThrow(
      'invalid input',
    );

    expect(() =>
      analyzeMigrationGeneratedExpressionDrift({
        ...input,
        before: {
          complete: true,
          columns: Array.from({ length: 10001 }, (_, i) => col('public', 'orders', `c_${i}`)),
        },
      }),
    ).toThrow('invalid inventory');
  });
});
