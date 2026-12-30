import { describe, expect, it } from 'vitest';
import {
  analyzeMigrationDefaultLoss,
  type MigrationDefaultObservation,
} from '../src/migration-default-loss.js';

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
  defaultState: MigrationDefaultObservation['defaultState'],
  generation: MigrationDefaultObservation['generation'] = 'ordinary',
): MigrationDefaultObservation => ({ column: id(schema, table, column), defaultState, generation });
const ref = { path: 'migrations/003.sql', line: 9 };
const base = () => ({
  before: { complete: true, columns: [col('public', 'users', 'id'), col('audit', 'users', 'id')] },
  after: { complete: true, columns: [col('public', 'users', 'id'), col('audit', 'users', 'id')] },
  beforeObservations: [
    observed('public', 'users', 'id', 'present'),
    observed('audit', 'users', 'id', 'present'),
  ],
  afterObservations: [
    observed('public', 'users', 'id', 'absent'),
    observed('audit', 'users', 'id', 'present'),
  ],
  renames: [],
  sources: [ref],
});

describe('migration default loss', () => {
  it('flags only a confirmed loss on a surviving required column with full schema identity', () => {
    const result = analyzeMigrationDefaultLoss(base());
    expect(result).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'default-lost',
          column: id('public', 'users', 'id'),
          beforeDefault: 'present',
          afterDefault: 'absent',
          sources: [ref],
        },
      ],
    });
  });

  it('keeps unresolved after default observations inconclusive', () => {
    const input = base();
    input.afterObservations[0] = observed('public', 'users', 'id', 'unknown');
    expect(analyzeMigrationDefaultLoss(input).diagnostics).toEqual([
      {
        code: 'default-loss-inconclusive',
        column: id('public', 'users', 'id'),
        beforeDefault: 'present',
        afterDefault: 'unknown',
        sources: [ref],
      },
    ]);
  });

  it('follows only explicit one-to-one renames', () => {
    const result = analyzeMigrationDefaultLoss({
      before: { complete: true, columns: [col('public', 'users', 'old')] },
      after: { complete: true, columns: [col('public', 'users', 'new')] },
      beforeObservations: [observed('public', 'users', 'old', 'present')],
      afterObservations: [observed('public', 'users', 'new', 'absent')],
      renames: [{ from: id('public', 'users', 'old'), to: id('public', 'users', 'new') }],
      sources: [ref],
    });
    expect(result.diagnostics[0]).toMatchObject({
      code: 'default-lost',
      column: id('public', 'users', 'old'),
      renamedTo: id('public', 'users', 'new'),
    });
  });

  it('ignores nullable columns, unchanged or unknown prior defaults, and generated or unknown generation', () => {
    const input = {
      before: {
        complete: true,
        columns: [
          col('public', 'users', 'nullable', true),
          col('public', 'users', 'same'),
          col('public', 'users', 'no_prior'),
          col('public', 'users', 'generated'),
          col('public', 'users', 'identity'),
          col('public', 'users', 'generation_unknown'),
        ],
      },
      after: {
        complete: true,
        columns: [
          col('public', 'users', 'nullable', true),
          col('public', 'users', 'same'),
          col('public', 'users', 'no_prior'),
          col('public', 'users', 'generated'),
          col('public', 'users', 'identity'),
          col('public', 'users', 'generation_unknown'),
        ],
      },
      beforeObservations: [
        observed('public', 'users', 'nullable', 'present'),
        observed('public', 'users', 'same', 'present'),
        observed('public', 'users', 'no_prior', 'unknown'),
        observed('public', 'users', 'generated', 'present', 'generated'),
        observed('public', 'users', 'identity', 'present', 'identity'),
        observed('public', 'users', 'generation_unknown', 'present', 'unknown'),
      ],
      afterObservations: [
        observed('public', 'users', 'nullable', 'absent'),
        observed('public', 'users', 'same', 'present'),
        observed('public', 'users', 'no_prior', 'absent'),
        observed('public', 'users', 'generated', 'absent', 'generated'),
        observed('public', 'users', 'identity', 'absent', 'identity'),
        observed('public', 'users', 'generation_unknown', 'absent', 'unknown'),
      ],
      renames: [],
      sources: [ref],
    };
    expect(analyzeMigrationDefaultLoss(input).diagnostics).toEqual([]);
  });

  it('rejects incomplete inventories, duplicate observations, and conflicting rename identities', () => {
    const input = base();
    expect(() =>
      analyzeMigrationDefaultLoss({
        ...input,
        before: { ...input.before, complete: false },
      }),
    ).toThrow('incomplete inventory');
    expect(() =>
      analyzeMigrationDefaultLoss({
        ...input,
        beforeObservations: [...input.beforeObservations, input.beforeObservations[0]!],
      }),
    ).toThrow('conflicting observation');
    expect(() =>
      analyzeMigrationDefaultLoss({
        ...input,
        before: {
          complete: true,
          columns: [col('public', 'users', 'a'), col('public', 'users', 'b')],
        },
        after: { complete: true, columns: [col('public', 'users', 'x')] },
        renames: [
          { from: id('public', 'users', 'a'), to: id('public', 'users', 'x') },
          { from: id('public', 'users', 'b'), to: id('public', 'users', 'x') },
        ],
      }),
    ).toThrow('conflicting rename');
  });

  it('does not mutate input and sorts diagnostics and source locations deterministically', () => {
    const input = base();
    input.before.columns.push(col('public', 'users', 'email'));
    input.after.columns.push(col('public', 'users', 'email'));
    input.beforeObservations.push(observed('public', 'users', 'email', 'present'));
    input.afterObservations.push(observed('public', 'users', 'email', 'absent'));
    input.sources.push({ path: 'migrations/002.sql', line: 4 });
    const copy = structuredClone(input);
    const result = analyzeMigrationDefaultLoss(input);
    expect(input).toEqual(copy);
    expect(result.diagnostics.map((entry) => entry.column.column)).toEqual(['email', 'id']);
    expect(result.diagnostics[0]?.sources).toEqual([{ path: 'migrations/002.sql', line: 4 }, ref]);
  });
});
