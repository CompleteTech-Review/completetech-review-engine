import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationCompositeNullability,
  type CompositeForeignKeyNullabilityDiagnostic,
  type MigrationCompositeNullabilityInput,
} from '../src/migration-composite-nullability.js';

type ExpectedProvenance = {
  validatorVersion: string;
  maxEvidenceLevel: string;
};

type DeterminateExpectation = {
  outcome: 'determinate';
  conclusive: true;
  provenance: ExpectedProvenance;
  diagnostics: CompositeForeignKeyNullabilityDiagnostic[];
};

type UnknownExpectation = {
  outcome: 'unknown';
  reason: string;
  conclusive: false;
  provenance: ExpectedProvenance;
  diagnostics: CompositeForeignKeyNullabilityDiagnostic[];
};

type CorpusCase = MigrationCompositeNullabilityInput & {
  id: string;
  description: string;
  expected: DeterminateExpectation | UnknownExpectation;
};

type CorpusFile = {
  version: number;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/composite-nullability-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as CorpusFile;

const expectedCaseIds = [
  'incomplete-after-inventory',
  'match-simple-sibling-with-match-full',
  'namesake-constraint-across-schemas',
  'overlapping-match-full-both-keys-completed',
  'overlapping-match-full-shared-column-tightened',
  'previously-mixed-key-with-all-nullable-sibling',
  'unknown-column-nullability-state',
];

function diagnosticKey(
  caseId: string,
  diagnostic: CompositeForeignKeyNullabilityDiagnostic,
): string {
  return JSON.stringify([
    caseId,
    diagnostic.code,
    diagnostic.table.schema,
    diagnostic.table.table,
    diagnostic.constraint,
    diagnostic.match,
    diagnostic.columns,
    diagnostic.tightenedColumns,
    diagnostic.affectedNullableColumns,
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

describe('composite nullability corpus v1', () => {
  it('replays all synthetic cases and checks exact diagnostics, sources, provenance and unknowns', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedCaseIds].sort());

    const expectedKeys: string[] = [];
    const actualKeys: string[] = [];
    const unknownCases: Array<{ id: string; reason: string; conclusive: boolean }> = [];

    for (const item of corpus.cases) {
      const input: MigrationCompositeNullabilityInput = {
        before: item.before,
        after: item.after,
        sources: item.sources,
      };
      const inputSnapshot = structuredClone(input);

      const result = compareMigrationCompositeNullability(input);
      expect(input, `${item.id}: input must not be mutated`).toEqual(inputSnapshot);
      expect(result.conclusive, `${item.id}: conclusive`).toBe(item.expected.conclusive);
      expect(result.provenance, `${item.id}: provenance`).toEqual(item.expected.provenance);
      expect(result.diagnostics, `${item.id}: diagnostics`).toEqual(item.expected.diagnostics);

      if (item.expected.outcome === 'unknown') {
        unknownCases.push({
          id: item.id,
          reason: item.expected.reason,
          conclusive: result.conclusive,
        });
        continue;
      }

      for (const diagnostic of item.expected.diagnostics) {
        expectedKeys.push(diagnosticKey(item.id, diagnostic));
      }
      for (const diagnostic of result.diagnostics) {
        actualKeys.push(diagnosticKey(item.id, diagnostic));
      }
    }

    const metrics = scoreDiagnostics(expectedKeys, actualKeys);
    console.info('Composite nullability corpus scores', { ...metrics, unknownCases });

    expect(metrics).toEqual({
      truePositives: 5,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unknownCases).toEqual([
      {
        id: 'unknown-column-nullability-state',
        reason: 'unknown column nullability',
        conclusive: false,
      },
      {
        id: 'incomplete-after-inventory',
        reason: 'incomplete inventory',
        conclusive: false,
      },
    ]);
  });

  it('prevents transitions from leaking into neighboring constraints across match mode, prior mix, and schema', () => {
    const simpleSibling = corpus.cases.find(
      ({ id }) => id === 'match-simple-sibling-with-match-full',
    )!;
    const simpleResult = compareMigrationCompositeNullability({
      before: simpleSibling.before,
      after: simpleSibling.after,
      sources: simpleSibling.sources,
    });
    expect(simpleResult.diagnostics.map((d) => d.constraint)).toEqual(['orders_customer_fk']);

    const mixedSibling = corpus.cases.find(
      ({ id }) => id === 'previously-mixed-key-with-all-nullable-sibling',
    )!;
    const mixedResult = compareMigrationCompositeNullability({
      before: mixedSibling.before,
      after: mixedSibling.after,
      sources: mixedSibling.sources,
    });
    expect(mixedResult.diagnostics.map((d) => d.constraint)).toEqual(['orders_customer_fk']);

    const namesake = corpus.cases.find(({ id }) => id === 'namesake-constraint-across-schemas')!;
    const namesakeResult = compareMigrationCompositeNullability({
      before: namesake.before,
      after: namesake.after,
      sources: namesake.sources,
    });
    expect(namesakeResult.diagnostics.map((d) => `${d.table.schema}.${d.table.table}`)).toEqual([
      'alpha.orders',
    ]);
  });

  it('fails scoring when a positive is missed, a spurious result is added, or a constraint leaks', () => {
    const determinateCases = corpus.cases.filter(
      (item): item is CorpusCase & { expected: DeterminateExpectation } =>
        item.expected.outcome === 'determinate',
    );
    const expectedKeys = determinateCases.flatMap((item) =>
      item.expected.diagnostics.map((diagnostic) => diagnosticKey(item.id, diagnostic)),
    );
    const actualKeys = determinateCases.flatMap((item) =>
      compareMigrationCompositeNullability({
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

    const leakedToNeighbor = [
      ...actualKeys,
      diagnosticKey('namesake-constraint-across-schemas', {
        code: 'composite-match-full-nullability-tightened',
        table: { schema: 'beta', table: 'orders' },
        constraint: 'orders_customer_fk',
        match: 'FULL',
        columns: ['tenant_id', 'region_id', 'customer_id'],
        tightenedColumns: ['tenant_id'],
        affectedNullableColumns: ['region_id', 'customer_id'],
        sources: [{ path: 'migrations/014_alpha_orders.sql', line: 27 }],
      }),
    ];
    expect(scoreDiagnostics(expectedKeys, leakedToNeighbor)).toEqual({
      truePositives: 5,
      falsePositives: 1,
      misses: 0,
      precision: 5 / 6,
      recall: 1,
    });
  });
});
