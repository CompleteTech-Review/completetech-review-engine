import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareMigrationForeignKeyActions } from '../src/migration-foreign-key-actions.js';
import { compareMigrationForeignKeyValidation } from '../src/migration-foreign-key-validation.js';

type Diagnostic = { code: string; [key: string]: unknown };
interface Case {
  id: string;
  before: Parameters<typeof compareMigrationForeignKeyValidation>[0]['before'];
  after: Parameters<typeof compareMigrationForeignKeyValidation>[0]['after'];
  sources: Parameters<typeof compareMigrationForeignKeyValidation>[0]['sources'];
  expected: Diagnostic[];
  expectedConclusive?: boolean;
  actionBefore?: { onDelete: 'NO ACTION' | 'CASCADE'; onUpdate: 'NO ACTION' | 'CASCADE' };
  actionAfter?: { onDelete: 'NO ACTION' | 'CASCADE'; onUpdate: 'NO ACTION' | 'CASCADE' };
}
interface Corpus {
  version: number;
  cases: Case[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/foreign-key-validation-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function score(actual: readonly Diagnostic[], expected: readonly Diagnostic[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(diagnostic));
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id)).toEqual([
    'retained-composite-validation-loss',
    'unvalidated-control-and-changed-bindings',
    'correction-revalidates-constraint',
    'missing-validation-metadata',
    'incomplete-inventory-is-inconclusive',
    'action-change-is-not-validation-evidence',
  ]);
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

function evaluate(item: Case) {
  return compareMigrationForeignKeyValidation({
    before: item.before,
    after: item.after,
    sources: item.sources,
  });
}

describe('DataGuard foreign key validation corpus v1', () => {
  it('replays the independently labeled cases with exact one-to-one diagnostic matching', () => {
    const corpus = loadCorpus();
    const complete = { truePositives: 0, extras: 0, misses: 0, comparisons: 0 };
    let inconclusiveCases = 0;

    for (const item of corpus.cases) {
      const result = evaluate(item);
      const conclusive = item.expectedConclusive ?? true;
      expect(result.conclusive, `${item.id}: conclusive`).toBe(conclusive);
      const measured = score(result.diagnostics, item.expected);
      expect(measured.extras, `${item.id}: extra diagnostics`).toBe(0);
      expect(measured.misses, `${item.id}: missing diagnostics`).toBe(0);
      if (conclusive) {
        complete.truePositives += measured.truePositives;
        complete.extras += measured.extras;
        complete.misses += measured.misses;
        complete.comparisons++;
      } else {
        inconclusiveCases++;
        expect(result.diagnostics).toEqual([]);
      }
    }

    const precision = complete.truePositives / (complete.truePositives + complete.extras);
    const recall = complete.truePositives / (complete.truePositives + complete.misses);
    console.info('DataGuard foreign key validation complete-comparison scores', {
      ...complete,
      precision,
      recall,
      inconclusiveCases,
    });
    expect(complete).toEqual({ truePositives: 4, extras: 0, misses: 0, comparisons: 5 });
    expect(inconclusiveCases).toBe(1);
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('counts a mutated expected identity as one miss and one extra', () => {
    const item = loadCorpus().cases[0]!;
    const actual = evaluate(item).diagnostics;
    const expected = item.expected.map((diagnostic, index) =>
      index === 0
        ? {
            ...diagnostic,
            foreignKey: { ...(diagnostic.foreignKey as object), table: 'wrong_table' },
          }
        : diagnostic,
    );
    expect(score(actual, expected)).toEqual({ truePositives: 2, extras: 1, misses: 1 });
  });

  it('keeps unknown metadata distinct and does not substitute action changes for validation evidence', () => {
    const corpus = loadCorpus();
    const unknown = corpus.cases.find(({ id }) => id === 'missing-validation-metadata')!;
    expect(evaluate(unknown).diagnostics.map(({ code }) => code)).toEqual([
      'foreign-key-validation-unknown',
    ]);

    const actionOnly = corpus.cases.find(
      ({ id }) => id === 'action-change-is-not-validation-evidence',
    )!;
    expect(evaluate(actionOnly).diagnostics).toEqual([]);
    const entry = actionOnly.before.constraints[0]!;
    const actions = compareMigrationForeignKeyActions({
      before: {
        complete: true,
        foreignKeys: [
          {
            schema: entry.schema,
            table: entry.table,
            constraint: entry.name,
            columns: entry.sourceColumns,
            referencedSchema: entry.target.schema,
            referencedTable: entry.target.table,
            referencedColumns: entry.targetColumns,
            ...actionOnly.actionBefore!,
          },
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          {
            schema: entry.schema,
            table: entry.table,
            constraint: entry.name,
            columns: entry.sourceColumns,
            referencedSchema: entry.target.schema,
            referencedTable: entry.target.table,
            referencedColumns: entry.targetColumns,
            ...actionOnly.actionAfter!,
          },
        ],
      },
      sources: actionOnly.sources,
    });
    expect(actions.diagnostics.map(({ code }) => code)).toEqual(['changed-on-delete-action']);
  });
});
