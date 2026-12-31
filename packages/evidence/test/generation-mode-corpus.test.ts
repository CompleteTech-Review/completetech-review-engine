import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  analyzeMigrationGeneratedColumns,
  type MigrationGeneratedColumnInput,
  type MigrationGeneratedColumnDiagnostic,
} from '../src/migration-generated-columns.js';

type DiagnosticLabel = Pick<
  MigrationGeneratedColumnDiagnostic,
  'code' | 'column' | 'renamedTo' | 'beforeGeneration' | 'afterGeneration'
>;
type Label = {
  diagnostics?: DiagnosticLabel[];
  sourceAttribution?: MigrationGeneratedColumnInput['sources'];
  scorable?: boolean;
  unavailableReason?: string;
  rejected?: string;
};
type CorpusCase = MigrationGeneratedColumnInput & {
  id: string;
  description: string;
  labels: Label;
};
const corpus = JSON.parse(
  readFileSync(
    new URL('../../../fixtures/evaluation/generation-mode-corpus-v1/corpus.json', import.meta.url),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

function diagnosticKey(value: DiagnosticLabel): string {
  return JSON.stringify([
    value.code,
    value.column.schema,
    value.column.table,
    value.column.column,
    value.renamedTo?.schema ?? null,
    value.renamedTo?.table ?? null,
    value.renamedTo?.column ?? null,
    value.beforeGeneration,
    value.afterGeneration,
  ]);
}

function oneToOneMatch(
  expected: readonly DiagnosticLabel[],
  observed: readonly DiagnosticLabel[],
): boolean {
  const remaining = new Map<string, number>();
  for (const item of expected) {
    const key = diagnosticKey(item);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  for (const item of observed) {
    const key = diagnosticKey(item);
    const count = remaining.get(key) ?? 0;
    if (count === 0) return false;
    if (count === 1) remaining.delete(key);
    else remaining.set(key, count - 1);
  }
  return remaining.size === 0;
}

const expectedCaseIds = [
  'writable-to-generated',
  'generated-storage-mode-change',
  'explicit-column-rename',
  'pure-column-rename',
  'similar-replacement-without-rename',
  'same-column-name-distinct-schemas',
  'missing-generation-observation',
  'explicit-unknown-generation-mode',
  'duplicate-observation-rejected',
  'incomplete-before-inventory-rejected',
  'incomplete-after-inventory-rejected',
];

describe('migration generated column fictional corpus', () => {
  it('covers the authored cases, matches diagnostics one to one, and checks source attribution', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedCaseIds].sort());

    for (const example of corpus.cases) {
      if (example.labels.rejected) {
        expect(() => analyzeMigrationGeneratedColumns(example), example.id).toThrow(
          example.labels.rejected,
        );
        continue;
      }

      const result = analyzeMigrationGeneratedColumns(example);
      for (const diagnostic of result.diagnostics) {
        expect(diagnostic.sources, `${example.id}: source attribution`).toEqual(
          example.labels.sourceAttribution,
        );
      }
      const observed = result.diagnostics.map(({ sources: _sources, ...diagnostic }) => diagnostic);
      expect(
        oneToOneMatch(example.labels.diagnostics ?? [], observed),
        `${example.id}: independently labeled diagnostics must match exactly once`,
      ).toBe(true);
    }
  });

  it('rejects a wrong label and scores only known generation modes', () => {
    const positive = corpus.cases.find(({ id }) => id === 'explicit-column-rename')!;
    const result = analyzeMigrationGeneratedColumns(positive);
    const observed = result.diagnostics.map(({ sources: _sources, ...diagnostic }) => diagnostic);
    expect(oneToOneMatch([], observed)).toBe(false);
    expect(
      oneToOneMatch(positive.labels.diagnostics ?? [], [
        {
          ...positive.labels.diagnostics![0]!,
          renamedTo: { schema: 'app', table: 'invoices', column: 'wrong_name' },
        },
      ]),
    ).toBe(false);

    const measured = corpus.cases.filter(
      ({ labels }) => labels.scorable === true && !labels.rejected,
    );
    const unavailable = corpus.cases.filter(({ labels }) => labels.scorable === false);
    const rejected = corpus.cases.filter(({ labels }) => Boolean(labels.rejected));
    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    for (const example of measured) {
      const actual = analyzeMigrationGeneratedColumns(example).diagnostics.map(
        ({ sources: _sources, ...diagnostic }) => diagnostic,
      );
      const expected = example.labels.diagnostics ?? [];
      const remaining = new Map<string, number>();
      for (const item of expected) {
        const key = diagnosticKey(item);
        remaining.set(key, (remaining.get(key) ?? 0) + 1);
      }
      for (const item of actual) {
        const key = diagnosticKey(item);
        const count = remaining.get(key) ?? 0;
        if (count > 0) {
          truePositives++;
          if (count === 1) remaining.delete(key);
          else remaining.set(key, count - 1);
        } else falsePositives++;
      }
      falseNegatives += [...remaining.values()].reduce((sum, count) => sum + count, 0);
    }

    expect({
      precision: truePositives / (truePositives + falsePositives),
      recall: truePositives / (truePositives + falseNegatives),
      truePositives,
      falsePositives,
      falseNegatives,
      unavailableCases: unavailable.map(({ id, labels }) => ({
        id,
        reason: labels.unavailableReason,
      })),
      rejectedCases: rejected.map(({ id }) => id),
    }).toEqual({
      precision: 1,
      recall: 1,
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      unavailableCases: [
        { id: 'missing-generation-observation', reason: 'missing generation observation' },
        { id: 'explicit-unknown-generation-mode', reason: 'explicit unknown generation mode' },
      ],
      rejectedCases: [
        'duplicate-observation-rejected',
        'incomplete-before-inventory-rejected',
        'incomplete-after-inventory-rejected',
      ],
    });
  });
});
