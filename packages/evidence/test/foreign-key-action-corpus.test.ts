import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationForeignKeyActions,
  type MigrationForeignKeyDiagnostic,
  type MigrationForeignKeyInput,
} from '../src/migration-foreign-key-actions.js';

type ExpectedProvenance = {
  validatorVersion: string;
  maxEvidenceLevel: string;
};

type DeterminateExpectation = {
  outcome: 'determinate';
  provenance: ExpectedProvenance;
  diagnostics: MigrationForeignKeyDiagnostic[];
};

type UnknownExpectation = {
  outcome: 'unknown';
  reason: string;
};

type CorpusCase = MigrationForeignKeyInput & {
  id: string;
  description: string;
  expected: DeterminateExpectation | UnknownExpectation;
};

type CorpusFile = {
  version: number;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/foreign-key-action-corpus-v1/corpus.json', import.meta.url),
);

const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as CorpusFile;

const expectedCaseIds = [
  'incomplete-after-inventory',
  'incomplete-before-inventory',
  'on-delete-only-change',
  'on-update-only-change',
  'shared-constraint-name-across-schemas',
  'simultaneous-on-delete-and-on-update',
  'swapped-composite-key-order',
  'unchanged-constraint-moved-line',
];

function diagnosticKey(caseId: string, diagnostic: MigrationForeignKeyDiagnostic): string {
  return JSON.stringify([
    caseId,
    diagnostic.code,
    diagnostic.foreignKey.schema,
    diagnostic.foreignKey.table,
    diagnostic.foreignKey.constraint,
    diagnostic.foreignKey.columns,
    diagnostic.foreignKey.referencedSchema,
    diagnostic.foreignKey.referencedTable,
    diagnostic.foreignKey.referencedColumns,
    diagnostic.before,
    diagnostic.after,
    diagnostic.sources.map((source) => [source.path, source.line]),
  ]);
}

function scoreDiagnostics(expected: readonly string[], actual: readonly string[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = unmatched.indexOf(item);
    if (index < 0) continue;
    unmatched.splice(index, 1);
    truePositives++;
  }
  const falsePositives = actual.length - truePositives;
  const misses = unmatched.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

describe('foreign key action corpus v1', () => {
  it('replays all synthetic cases and checks exact diagnostics, provenance and unknowns', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedCaseIds].sort());

    const expectedKeys: string[] = [];
    const actualKeys: string[] = [];
    const unknownCases: Array<{ id: string; reason: string }> = [];

    for (const item of corpus.cases) {
      const input: MigrationForeignKeyInput = {
        before: item.before,
        after: item.after,
        sources: item.sources,
      };
      const inputSnapshot = structuredClone(input);

      if (item.expected.outcome === 'unknown') {
        expect(() => compareMigrationForeignKeyActions(input), item.id).toThrow(
          item.expected.reason,
        );
        expect(input, `${item.id}: input must not be mutated`).toEqual(inputSnapshot);
        unknownCases.push({ id: item.id, reason: item.expected.reason });
        continue;
      }

      const result = compareMigrationForeignKeyActions(input);
      expect(input, `${item.id}: input must not be mutated`).toEqual(inputSnapshot);
      expect(result.provenance, `${item.id}: provenance`).toEqual(item.expected.provenance);
      expect(result.diagnostics, `${item.id}: diagnostics`).toEqual(item.expected.diagnostics);

      for (const diagnostic of item.expected.diagnostics) {
        expectedKeys.push(diagnosticKey(item.id, diagnostic));
      }
      for (const diagnostic of result.diagnostics) {
        actualKeys.push(diagnosticKey(item.id, diagnostic));
      }
    }

    const metrics = scoreDiagnostics(expectedKeys, actualKeys);
    console.info('Foreign key action corpus scores', { ...metrics, unknownCases });

    expect(metrics).toEqual({
      truePositives: 5,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unknownCases).toEqual([
      { id: 'swapped-composite-key-order', reason: 'conflicting identity' },
      { id: 'incomplete-before-inventory', reason: 'incomplete inventory' },
      { id: 'incomplete-after-inventory', reason: 'incomplete inventory' },
    ]);
  });

  it('fails scoring when a positive is missed or a spurious result is introduced', () => {
    const determinateCases = corpus.cases.filter(
      (item): item is CorpusCase & { expected: DeterminateExpectation } =>
        item.expected.outcome === 'determinate',
    );
    const expectedKeys = determinateCases.flatMap((item) =>
      item.expected.diagnostics.map((diagnostic) => diagnosticKey(item.id, diagnostic)),
    );
    const actualKeys = determinateCases.flatMap((item) =>
      compareMigrationForeignKeyActions({
        before: item.before,
        after: item.after,
        sources: item.sources,
      }).diagnostics.map((diagnostic) => diagnosticKey(item.id, diagnostic)),
    );

    const missedPositive = actualKeys.slice(1);
    expect(scoreDiagnostics(expectedKeys, missedPositive)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 1,
      precision: 1,
      recall: 0.8,
    });

    const spuriousResult = [
      ...actualKeys,
      diagnosticKey('unchanged-constraint-moved-line', {
        code: 'changed-on-delete-action',
        foreignKey: {
          schema: 'app',
          table: 'sessions',
          constraint: 'fk_user',
          columns: ['user_id'],
          referencedSchema: 'app',
          referencedTable: 'users',
          referencedColumns: ['id'],
        },
        before: 'RESTRICT',
        after: 'CASCADE',
        sources: [{ path: 'migrations/006_reorder_ddl.sql', line: 48 }],
      }),
    ];
    expect(scoreDiagnostics(expectedKeys, spuriousResult)).toEqual({
      truePositives: 5,
      falsePositives: 1,
      misses: 0,
      precision: 5 / 6,
      recall: 1,
    });
  });
});
