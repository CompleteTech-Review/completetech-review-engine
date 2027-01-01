import { describe, expect, it } from 'vitest';
import {
  analyzeMigrationDefaultTextCapacity,
  type DefaultTextColumn,
  type DefaultTextObservation,
} from '../src/migration-default-text-capacity.js';

const id = (schema: string, table: string, column: string) => ({ schema, table, column });
const col = (column: string, length: number | null, unit = 'characters'): DefaultTextColumn => ({
  ...id('public', 'settings', column),
  family: 'character',
  length,
  unit,
});
const literal = (column: string, text: string): DefaultTextObservation => ({
  column: id('public', 'settings', column),
  kind: 'text-literal',
  text,
});
const computed = (column: string): DefaultTextObservation => ({
  column: id('public', 'settings', column),
  kind: 'computed',
});
const source = { path: 'migrations/005.sql', line: 17 };
const input = (
  beforeColumns: DefaultTextColumn[],
  afterColumns: DefaultTextColumn[],
  beforeDefaults: DefaultTextObservation[],
  afterDefaults: DefaultTextObservation[],
) => ({
  before: { complete: true, columns: beforeColumns },
  after: { complete: true, columns: afterColumns },
  beforeDefaults,
  afterDefaults,
  sources: [source],
});

describe('migration default text capacity', () => {
  it('reports narrowed capacity and a longer replacement literal only when the new text no longer fits', () => {
    const result = analyzeMigrationDefaultTextCapacity(
      input(
        [col('narrowed', 12), col('replacement', 8), col('repaired', 4)],
        [col('narrowed', 5), col('replacement', 8), col('repaired', 16)],
        [
          literal('narrowed', 'welcome'),
          literal('replacement', 'ready'),
          literal('repaired', 'old'),
        ],
        [
          literal('narrowed', 'welcome'),
          literal('replacement', 'configuration'),
          literal('repaired', 'longer-value'),
        ],
      ),
    );
    expect(result).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'default-text-capacity-exceeded',
          column: id('public', 'settings', 'narrowed'),
          beforeLength: 7,
          beforeCapacity: 12,
          afterLength: 7,
          afterCapacity: 5,
          unit: 'characters',
          sources: [source],
        },
        {
          code: 'default-text-capacity-exceeded',
          column: id('public', 'settings', 'replacement'),
          beforeLength: 5,
          beforeCapacity: 8,
          afterLength: 13,
          afterCapacity: 8,
          unit: 'characters',
          sources: [source],
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('welcome');
    expect(JSON.stringify(result)).not.toContain('configuration');
  });

  it('counts supplementary characters and combining sequences as Unicode code points without normalization', () => {
    const result = analyzeMigrationDefaultTextCapacity(
      input(
        [col('emoji', 2), col('combining', 2)],
        [col('emoji', 1), col('combining', 1)],
        [literal('emoji', '🙂x'), literal('combining', 'e\u0301')],
        [literal('emoji', '🙂x'), literal('combining', 'e\u0301')],
      ),
    );
    expect(
      result.diagnostics.map(({ column, beforeLength, afterLength }) => ({
        name: column.column,
        beforeLength,
        afterLength,
      })),
    ).toEqual([
      { name: 'combining', beforeLength: 2, afterLength: 2 },
      { name: 'emoji', beforeLength: 2, afterLength: 2 },
    ]);
  });

  it('keeps exact fits, byte-based columns and repaired capacity silent', () => {
    const result = analyzeMigrationDefaultTextCapacity(
      input(
        [col('fits', 3), col('bytes', 12, 'bytes'), col('repaired', 3)],
        [col('fits', 3), col('bytes', 2), col('repaired', 12)],
        [literal('fits', 'abc'), literal('bytes', 'long text'), literal('repaired', 'old')],
        [literal('fits', 'abc'), literal('bytes', 'long text'), literal('repaired', 'longer text')],
      ),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps uncertain prior literal or capacity evidence inconclusive and ignores computed after defaults', () => {
    const result = analyzeMigrationDefaultTextCapacity(
      input(
        [col('unknown_default', 8), col('unknown_capacity', null), col('computed', 2)],
        [col('unknown_default', 4), col('unknown_capacity', 4), col('computed', 1)],
        [computed('unknown_default'), literal('unknown_capacity', 'ok'), literal('computed', 'x')],
        [
          literal('unknown_default', 'longer'),
          literal('unknown_capacity', 'longer'),
          computed('computed'),
        ],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'default-text-capacity-inconclusive',
        column: id('public', 'settings', 'unknown_capacity'),
        afterLength: 6,
        afterCapacity: 4,
        unit: 'characters',
        reason: 'prior-capacity-unknown',
        sources: [source],
      },
      {
        code: 'default-text-capacity-inconclusive',
        column: id('public', 'settings', 'unknown_default'),
        afterLength: 6,
        afterCapacity: 4,
        unit: 'characters',
        reason: 'prior-literal-unknown',
        sources: [source],
      },
    ]);
  });

  it('requires complete unambiguous inventories and bounded source references', () => {
    const value = input(
      [col('name', 8)],
      [col('name', 4)],
      [literal('name', 'okay')],
      [literal('name', 'longer')],
    );
    expect(() =>
      analyzeMigrationDefaultTextCapacity({
        ...value,
        after: { ...value.after, complete: false },
      }),
    ).toThrow('incomplete inventory');
    expect(() =>
      analyzeMigrationDefaultTextCapacity({
        ...value,
        before: { complete: true, columns: [col('name', 8), col('name', 9)] },
      }),
    ).toThrow('invalid inventory');
    expect(() =>
      analyzeMigrationDefaultTextCapacity({
        ...value,
        sources: [{ path: '../migration.sql', line: 1 }],
      }),
    ).toThrow('invalid source');
  });
});
