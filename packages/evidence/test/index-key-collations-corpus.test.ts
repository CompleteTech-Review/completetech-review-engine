import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationColumnCollations,
  type MigrationColumnCollationInput,
} from '../src/migration-column-collation.js';
import {
  compareMigrationIndexCollationDrift,
  type MigrationIndexCollationDriftDiagnostic as Diagnostic,
  type MigrationIndexCollationDriftInput,
} from '../src/migration-index-collation-drift.js';

interface CorpusCase {
  id: string;
  kind: 'seeded' | 'clean' | 'inconclusive';
  input: MigrationIndexCollationDriftInput;
  tableColumns?: Omit<MigrationColumnCollationInput, 'sources'>;
  expected: Diagnostic[];
}

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/index-key-collations-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

const isChange = (diagnostic: Diagnostic) => diagnostic.code === 'index-key-collation-changed';

function replay({ id, input, expected }: CorpusCase) {
  return { id, expected, ...compareMigrationIndexCollationDrift(input) };
}

function score(results: readonly ReturnType<typeof replay>[]) {
  let truePositives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;

  for (const { diagnostics, expected } of results) {
    const remaining = expected.filter(isChange);
    for (const change of diagnostics.filter(isChange)) {
      const match = remaining.findIndex((label) => isDeepStrictEqual(label, change));
      if (match === -1) {
        falsePositives++;
      } else {
        remaining.splice(match, 1);
        truePositives++;
      }
    }
    falseNegatives += remaining.length;
  }

  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: truePositives / (truePositives + falsePositives),
    recall: truePositives / (truePositives + falseNegatives),
  };
}

describe('DataGuard index key collations corpus v1', () => {
  const results = corpus.cases.map(replay);
  const swap = results.find(({ id }) => id === 'swapped-text-collations')!;

  it('covers the exact seeded, clean and inconclusive comparisons', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id, kind }) => [id, kind])).toEqual([
      ['swapped-text-collations', 'seeded'],
      ['override-after-non-text-key', 'seeded'],
      ['renamed-index-with-unknown-sibling', 'seeded'],
      ['equivalent-explicit-overrides', 'clean'],
      ['non-text-metadata-only', 'clean'],
      ['table-column-only', 'clean'],
      ['unresolved-collations', 'inconclusive'],
      ['reordered-columns', 'inconclusive'],
    ]);

    for (const { id, kind, input, expected } of corpus.cases) {
      expect(expected.some(isChange), id).toBe(kind === 'seeded');
      expect(expected.length === 0, id).toBe(kind === 'clean');
      for (const inventory of [input.before, input.after]) {
        expect(inventory.indexes.length, id).toBeGreaterThan(0);
        for (const index of inventory.indexes) {
          expect(index.keys?.length, id).toBeGreaterThan(1);
        }
      }
    }
  });

  it('swaps two text positions while retaining column order and collation multiplicities', () => {
    const { input } = corpus.cases.find(({ id }) => id === 'swapped-text-collations')!;
    const before = input.before.indexes[0]!.keys!;
    const after = input.after.indexes[0]!.keys!;
    expect(after.map((key) => key.column)).toEqual(before.map((key) => key.column));
    const names = before.map((key) => key.collation);
    expect(names[0]).not.toBe(names[2]);
    expect(after.map((key) => key.collation)).toEqual([names[2], names[1], names[0]]);
  });

  it.each(results)(
    'checks exact diagnostics and sources for $id',
    ({ diagnostics, provenance, expected }) => {
      expect(provenance).toEqual({
        validatorVersion: '1.0.0',
        maxEvidenceLevel: 'static_tool',
      });
      expect(diagnostics).toStrictEqual(expected);
    },
  );

  it('keeps a table column change outside index scoring', () => {
    const { input, tableColumns } = corpus.cases.find(({ id }) => id === 'table-column-only')!;
    const result = compareMigrationColumnCollations({ ...tableColumns!, sources: input.sources });
    expect(result.diagnostics).toMatchObject([
      {
        code: 'column-collation-changed',
        column: { schema: 'catalog', table: 'books', column: 'title' },
      },
    ]);
    expect(input.after.indexes).toEqual(input.before.indexes);
  });

  it('measures precision and recall for confirmed index key changes only', () => {
    const metrics = score(results);
    console.info('DataGuard index key collation scores', metrics);
    expect(metrics).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts a wrong key position as one extra and one miss on the swap', () => {
    const expected = swap.expected.map((label, index) =>
      index === 0 ? { ...label, position: 1 } : label,
    );
    expect(score([{ ...swap, expected }])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it('counts a duplicate observation as an extra without losing recall', () => {
    const diagnostics = [...swap.diagnostics, swap.diagnostics[0]!];
    expect(score([{ ...swap, diagnostics }])).toEqual({
      truePositives: 2,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 2 / 3,
      recall: 1,
    });
  });
});
