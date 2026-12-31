import { describe, expect, it } from 'vitest';
import {
  analyzeMigrationColumnDefaultExpression,
  type MigrationColumnDefaultObservation,
} from '../src/migration-column-default-expression.js';

const col = (schema: string, table: string, column: string, nullable = false) => ({
  schema,
  table,
  column,
  nullable,
});
const id = (schema: string, table: string, column: string) => ({ schema, table, column });
const present = (
  schema: string,
  table: string,
  column: string,
  kind: NonNullable<MigrationColumnDefaultObservation['kind']>,
  canonicalId: string,
): MigrationColumnDefaultObservation => ({
  column: id(schema, table, column),
  defaultState: 'present',
  kind,
  canonicalId,
});
const nonPresent = (
  schema: string,
  table: string,
  column: string,
  defaultState: Exclude<MigrationColumnDefaultObservation['defaultState'], 'present'>,
): MigrationColumnDefaultObservation => ({
  column: id(schema, table, column),
  defaultState,
});
const ref = { path: 'migrations/004.sql', line: 12 };

const base = () => ({
  before: {
    complete: true,
    columns: [col('public', 'orders', 'status'), col('audit', 'orders', 'status')],
  },
  after: {
    complete: true,
    columns: [col('public', 'orders', 'status'), col('audit', 'orders', 'status')],
  },
  beforeObservations: [
    present('public', 'orders', 'status', 'constant', 'const:text:pending'),
    present('audit', 'orders', 'status', 'constant', 'const:text:pending'),
  ],
  afterObservations: [
    present('public', 'orders', 'status', 'constant', 'const:text:pending'),
    present('audit', 'orders', 'status', 'constant', 'const:text:pending'),
  ],
  renames: [],
  sources: [ref],
});

describe('migration column default expression drift', () => {
  it('reports a default changing from a constant to a function with static_tool provenance', () => {
    const input = base();
    input.afterObservations[0] = present(
      'public',
      'orders',
      'status',
      'function',
      'fn:pg_catalog.now:v1',
    );
    const result = analyzeMigrationColumnDefaultExpression(input);
    expect(result).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'default-expression-changed',
          column: id('public', 'orders', 'status'),
          beforeKind: 'constant',
          afterKind: 'function',
          beforeCanonicalId: 'const:text:pending',
          afterCanonicalId: 'fn:pg_catalog.now:v1',
          sources: [ref],
        },
      ],
    });
  });

  it('reports a changed constant default on a retained nullable or required column', () => {
    const input = {
      before: {
        complete: true,
        columns: [col('public', 'orders', 'retries', true), col('public', 'orders', 'state')],
      },
      after: {
        complete: true,
        columns: [col('public', 'orders', 'retries', true), col('public', 'orders', 'state')],
      },
      beforeObservations: [
        present('public', 'orders', 'retries', 'constant', 'const:int:0'),
        present('public', 'orders', 'state', 'constant', 'const:text:open'),
      ],
      afterObservations: [
        present('public', 'orders', 'retries', 'constant', 'const:int:3'),
        present('public', 'orders', 'state', 'constant', 'const:text:queued'),
      ],
      renames: [],
      sources: [ref],
    };
    const result = analyzeMigrationColumnDefaultExpression(input);
    expect(result.diagnostics).toEqual([
      {
        code: 'default-expression-changed',
        column: id('public', 'orders', 'retries'),
        beforeKind: 'constant',
        afterKind: 'constant',
        beforeCanonicalId: 'const:int:0',
        afterCanonicalId: 'const:int:3',
        sources: [ref],
      },
      {
        code: 'default-expression-changed',
        column: id('public', 'orders', 'state'),
        beforeKind: 'constant',
        afterKind: 'constant',
        beforeCanonicalId: 'const:text:open',
        afterCanonicalId: 'const:text:queued',
        sources: [ref],
      },
    ]);
  });

  it('treats identical canonical identity as stable regardless of display formatting and never exposes raw expressions', () => {
    const input = base();
    const withExtra = {
      ...input,
      beforeObservations: [
        {
          ...present('public', 'orders', 'status', 'constant', 'const:text:pending'),
          rawExpression: "'pending'::text",
        } as MigrationColumnDefaultObservation,
        {
          ...present('audit', 'orders', 'status', 'function', 'fn:uuid_v4:v1'),
          rawExpression: 'gen_random_uuid()',
        } as MigrationColumnDefaultObservation,
      ],
      afterObservations: [
        {
          ...present('public', 'orders', 'status', 'constant', 'const:text:pending'),
          rawExpression: "  'pending' ",
        } as MigrationColumnDefaultObservation,
        {
          ...present('audit', 'orders', 'status', 'function', 'fn:uuid_v4:v2'),
          rawExpression: 'public.gen_random_uuid()',
        } as MigrationColumnDefaultObservation,
      ],
    };
    const result = analyzeMigrationColumnDefaultExpression(withExtra);
    expect(result.diagnostics).toEqual([
      {
        code: 'default-expression-changed',
        column: id('audit', 'orders', 'status'),
        beforeKind: 'function',
        afterKind: 'function',
        beforeCanonicalId: 'fn:uuid_v4:v1',
        afterCanonicalId: 'fn:uuid_v4:v2',
        sources: [ref],
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('rawExpression');
    expect(JSON.stringify(result)).not.toContain('gen_random_uuid');
    expect(JSON.stringify(result)).not.toContain("'pending'");
  });

  it('distinguishes same table name in two schemas', () => {
    const input = base();
    input.afterObservations[1] = present('audit', 'orders', 'status', 'constant', 'const:text:new');
    const result = analyzeMigrationColumnDefaultExpression(input);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.column).toEqual(id('audit', 'orders', 'status'));
  });

  it('follows explicit one-to-one renames within the same schema and table', () => {
    const result = analyzeMigrationColumnDefaultExpression({
      before: { complete: true, columns: [col('public', 'orders', 'old_status')] },
      after: { complete: true, columns: [col('public', 'orders', 'new_status')] },
      beforeObservations: [
        present('public', 'orders', 'old_status', 'constant', 'const:text:draft'),
      ],
      afterObservations: [
        present('public', 'orders', 'new_status', 'constant', 'const:text:pending'),
      ],
      renames: [
        { from: id('public', 'orders', 'old_status'), to: id('public', 'orders', 'new_status') },
      ],
      sources: [ref],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'default-expression-changed',
        column: id('public', 'orders', 'old_status'),
        renamedTo: id('public', 'orders', 'new_status'),
        beforeKind: 'constant',
        afterKind: 'constant',
        beforeCanonicalId: 'const:text:draft',
        afterCanonicalId: 'const:text:pending',
        sources: [ref],
      },
    ]);
  });

  it('ignores removed defaults, explicit NULL, missing metadata, dropped columns, and added columns', () => {
    const result = analyzeMigrationColumnDefaultExpression({
      before: {
        complete: true,
        columns: [
          col('public', 'orders', 'removed_default'),
          col('public', 'orders', 'to_null'),
          col('public', 'orders', 'from_null'),
          col('public', 'orders', 'unknown_after'),
          col('public', 'orders', 'omitted_after'),
          col('public', 'orders', 'dropped_col'),
        ],
      },
      after: {
        complete: true,
        columns: [
          col('public', 'orders', 'removed_default'),
          col('public', 'orders', 'to_null'),
          col('public', 'orders', 'from_null'),
          col('public', 'orders', 'unknown_after'),
          col('public', 'orders', 'omitted_after'),
          col('public', 'orders', 'added_col'),
        ],
      },
      beforeObservations: [
        present('public', 'orders', 'removed_default', 'constant', 'const:text:a'),
        present('public', 'orders', 'to_null', 'constant', 'const:text:a'),
        nonPresent('public', 'orders', 'from_null', 'explicit-null'),
        present('public', 'orders', 'unknown_after', 'constant', 'const:text:a'),
        present('public', 'orders', 'omitted_after', 'constant', 'const:text:a'),
        present('public', 'orders', 'dropped_col', 'constant', 'const:text:a'),
      ],
      afterObservations: [
        nonPresent('public', 'orders', 'removed_default', 'absent'),
        nonPresent('public', 'orders', 'to_null', 'explicit-null'),
        present('public', 'orders', 'from_null', 'constant', 'const:text:a'),
        nonPresent('public', 'orders', 'unknown_after', 'unknown'),
        present('public', 'orders', 'added_col', 'constant', 'const:text:b'),
      ],
      renames: [],
      sources: [ref],
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('rejects incomplete inventories, ambiguous renames, invalid observations, and invalid sources before returning static_tool', () => {
    const input = base();
    expect(() =>
      analyzeMigrationColumnDefaultExpression({
        ...input,
        before: { ...input.before, complete: false },
      }),
    ).toThrow('incomplete inventory');
    expect(() =>
      analyzeMigrationColumnDefaultExpression({
        ...input,
        after: { ...input.after, complete: false },
      }),
    ).toThrow('incomplete inventory');

    expect(() =>
      analyzeMigrationColumnDefaultExpression({
        ...input,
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
      }),
    ).toThrow('conflicting rename');

    expect(() =>
      analyzeMigrationColumnDefaultExpression({
        ...input,
        renames: [{ from: id('public', 'orders', 'status'), to: id('audit', 'orders', 'status') }],
      }),
    ).toThrow('conflicting rename');

    expect(() =>
      analyzeMigrationColumnDefaultExpression({
        ...input,
        beforeObservations: [
          {
            column: id('public', 'orders', 'status'),
            defaultState: 'explicit-null',
            canonicalId: 'const:null',
          },
        ],
      }),
    ).toThrow('invalid observation');

    expect(() =>
      analyzeMigrationColumnDefaultExpression({
        ...input,
        beforeObservations: [
          {
            column: id('public', 'orders', 'status'),
            defaultState: 'present',
            kind: 'constant',
          },
        ],
      }),
    ).toThrow('invalid observation');

    expect(() =>
      analyzeMigrationColumnDefaultExpression({
        ...input,
        sources: [],
      }),
    ).toThrow('invalid input');

    expect(() =>
      analyzeMigrationColumnDefaultExpression({
        ...input,
        sources: [{ path: '../escape.sql', line: 1 }],
      }),
    ).toThrow('invalid source');
  });

  it('does not mutate input and sorts diagnostics and source references deterministically', () => {
    const input = base();
    input.before.columns.push(col('public', 'orders', 'alpha'));
    input.after.columns.push(col('public', 'orders', 'alpha'));
    input.beforeObservations.push(present('public', 'orders', 'alpha', 'constant', 'const:int:1'));
    input.afterObservations.push(present('public', 'orders', 'alpha', 'constant', 'const:int:2'));
    input.afterObservations[0] = present(
      'public',
      'orders',
      'status',
      'constant',
      'const:text:done',
    );
    input.sources.push({ path: 'migrations/002.sql', line: 3 });

    const copy = structuredClone(input);
    const result = analyzeMigrationColumnDefaultExpression(input);
    expect(input).toEqual(copy);
    expect(result.diagnostics.map((entry) => entry.column.column)).toEqual(['alpha', 'status']);
    expect(result.diagnostics[0]?.sources).toEqual([{ path: 'migrations/002.sql', line: 3 }, ref]);
  });
});
