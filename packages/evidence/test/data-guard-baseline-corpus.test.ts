import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationColumns,
  type MigrationColumnDiagnostic,
  type MigrationColumnInput,
} from '../src/migration-column-delta.js';

type ComparableCase = {
  id: string;
  description: string;
  outcome: 'diagnostics' | 'clean';
  input: MigrationColumnInput;
  expected: MigrationColumnDiagnostic[];
};

type RejectedCase = {
  id: string;
  description: string;
  outcome: 'reject';
  expectedError: string;
  input: MigrationColumnInput;
};

type CorpusCase = ComparableCase | RejectedCase;

const corpusDir = fileURLToPath(
  new URL('../../../fixtures/evaluation/data-guard-baseline-v1/', import.meta.url),
);

const requiredFiles = [
  'additions-and-relaxed.json',
  'ambiguous-rename.json',
  'corrected-revision.json',
  'dropped-column.json',
  'harmless-rename.json',
  'multi-schema-mixed.json',
  'tightened-rename.json',
];

function scopedKey(diagnostic: Pick<MigrationColumnDiagnostic, 'code' | 'column'>): string {
  return JSON.stringify([
    diagnostic.code,
    diagnostic.column.schema,
    diagnostic.column.table,
    diagnostic.column.column,
  ]);
}

// Match labels one to one by fully scoped column and diagnostic code.
function scoreKeys(actual: readonly string[], expected: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const key of actual) {
    const index = remaining.indexOf(key);
    if (index === -1) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function validateFileList(actualFiles: readonly string[], expectedFiles: readonly string[]): void {
  const sortedActual = [...actualFiles].sort();
  const sortedExpected = [...expectedFiles].sort();
  if (sortedActual.length === 0) {
    throw new Error('corpus is empty');
  }
  const missing = sortedExpected.filter((name) => !sortedActual.includes(name));
  const unexpected = sortedActual.filter((name) => !sortedExpected.includes(name));
  if (missing.length > 0 || unexpected.length > 0) {
    throw new Error(
      `corpus file mismatch: missing=[${missing.join(', ')}] unexpected=[${unexpected.join(', ')}]`,
    );
  }
}

function loadCases(): CorpusCase[] {
  const files = readdirSync(corpusDir)
    .filter((name) => name.endsWith('.json'))
    .sort();
  validateFileList(files, requiredFiles);
  const cases = files.map(
    (name) => JSON.parse(readFileSync(`${corpusDir}/${name}`, 'utf8')) as CorpusCase,
  );
  const ids = cases.map((item) => item.id);
  expect(new Set(ids).size).toBe(cases.length);
  for (const item of cases) {
    expect(item.id).toBeTruthy();
    if (item.outcome === 'reject') {
      expect(item.expectedError).toBeTruthy();
    } else {
      expect(Array.isArray(item.expected)).toBe(true);
    }
  }
  return cases;
}

describe('DataGuard baseline corpus v1', () => {
  it('evaluates every case against independent labels and verifies provenance separately', () => {
    const cases = loadCases();
    let totalTruePositives = 0;
    let totalExtras = 0;
    let totalMisses = 0;
    let cleanCases = 0;
    let diagnosticCases = 0;
    let rejectedCases = 0;

    for (const item of cases) {
      const snapshot = structuredClone(item.input);

      if (item.outcome === 'reject') {
        expect(() => compareMigrationColumns(item.input), item.id).toThrow(item.expectedError);
        expect(item.input, `${item.id}: input mutated`).toEqual(snapshot);
        rejectedCases++;
        continue;
      }

      const result = compareMigrationColumns(item.input);
      expect(item.input, `${item.id}: input mutated`).toEqual(snapshot);

      // Verify provenance separately from diagnostic scoring.
      expect(result.provenance, `${item.id}: provenance`).toEqual({
        validatorVersion: '1.0.0',
        maxEvidenceLevel: 'static_tool',
      });

      const caseScore = scoreKeys(result.diagnostics.map(scopedKey), item.expected.map(scopedKey));
      expect(caseScore.extras, `${item.id}: extra diagnostics`).toBe(0);
      expect(caseScore.misses, `${item.id}: missed diagnostics`).toBe(0);
      expect(result.diagnostics, `${item.id}: full diagnostic payload`).toEqual(item.expected);

      totalTruePositives += caseScore.truePositives;
      totalExtras += caseScore.extras;
      totalMisses += caseScore.misses;

      if (item.outcome === 'clean') {
        expect(item.expected, `${item.id}: clean case must expect zero diagnostics`).toHaveLength(
          0,
        );
        expect(
          result.diagnostics,
          `${item.id}: clean case must emit zero diagnostics`,
        ).toHaveLength(0);
        cleanCases++;
      } else {
        expect(
          item.expected.length,
          `${item.id}: diagnostic case must expect labels`,
        ).toBeGreaterThan(0);
        diagnosticCases++;
      }
    }

    const totalActual = totalTruePositives + totalExtras;
    const totalExpected = totalTruePositives + totalMisses;
    const summary = {
      corpusCases: cases.length,
      diagnosticCases,
      cleanCases,
      rejectedCases,
      truePositives: totalTruePositives,
      extras: totalExtras,
      misses: totalMisses,
      precision: totalActual ? totalTruePositives / totalActual : null,
      recall: totalExpected ? totalTruePositives / totalExpected : null,
    };
    console.info('data-guard baseline corpus summary', summary);

    expect(summary).toEqual({
      corpusCases: 7,
      diagnosticCases: 3,
      cleanCases: 3,
      rejectedCases: 1,
      truePositives: 4,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('rejects missing or unexpected corpus files', () => {
    expect(() => validateFileList(requiredFiles.slice(1), requiredFiles)).toThrow(
      'corpus file mismatch: missing=[additions-and-relaxed.json]',
    );
    expect(() => validateFileList([...requiredFiles, 'stray.json'], requiredFiles)).toThrow(
      'corpus file mismatch: missing=[] unexpected=[stray.json]',
    );
    expect(() => validateFileList([], requiredFiles)).toThrow('corpus is empty');
  });

  it('fails when a label code or schema changes and consumes each label at most once', () => {
    const item = loadCases().find(
      (candidate): candidate is ComparableCase => candidate.id === 'dropped-column',
    );
    expect(item).toBeDefined();
    const observed = compareMigrationColumns(item!.input).diagnostics.map(scopedKey);
    const expected = item!.expected.map(scopedKey);

    const wrongCode = item!.expected.map((d) => scopedKey({ ...d, code: 'tightened-nullability' }));
    expect(scoreKeys(observed, wrongCode)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });

    const wrongSchema = item!.expected.map((d) =>
      scopedKey({ ...d, column: { ...d.column, schema: 'audit' } }),
    );
    expect(scoreKeys(observed, wrongSchema)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });

    expect(scoreKeys([...observed, ...observed], expected)).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
  });
});
