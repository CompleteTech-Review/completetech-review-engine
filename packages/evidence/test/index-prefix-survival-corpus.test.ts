import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationIndexColumnOrder,
  type MigrationIndexColumnOrderInput,
  type MigrationIndexColumnOrderDiagnostic,
} from '../src/migration-index-column-order.js';

type FindingLabel = {
  schema: string;
  table: string;
  name: string;
  afterName?: string;
  change: 'reordered' | 'replaced' | 'shortened';
  beforeKeyColumns: string[];
  afterKeyColumns: string[];
};

type InconclusiveLabel = {
  side: 'before' | 'after' | 'both';
  reason: string;
  schema?: string;
  table?: string;
  name?: string;
};

type CorpusCase = MigrationIndexColumnOrderInput & {
  id: string;
  description: string;
  expected: FindingLabel[];
  expectedInconclusive: InconclusiveLabel[];
};

type Corpus = {
  schemaVersion: number;
  corpusId: string;
  checkerVersion: string;
  scope: string;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/index-prefix-survival-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

const REQUIRED_CASE_IDS = [
  'rename-suffix-stable',
  'rename-reversal',
  'replacement-orders-table',
  'shortening-invoices-table',
  'included-column-only',
  'same-name-distinct-schemas',
  'ambiguous-rename-control',
  'expression-key-control',
] as const;

type FindingObservation = FindingLabel & { caseId: string };
type InconclusiveObservation = InconclusiveLabel & { caseId: string };

function findingIdentity(item: FindingObservation): string {
  return JSON.stringify([
    item.caseId,
    item.schema,
    item.table,
    item.name,
    item.afterName ?? '',
    item.beforeKeyColumns,
    item.afterKeyColumns,
    item.change,
  ]);
}

function inconclusiveIdentity(item: InconclusiveObservation): string {
  return JSON.stringify([
    item.caseId,
    item.side,
    item.reason,
    item.schema ?? '',
    item.table ?? '',
    item.name ?? '',
  ]);
}

function scoreOneToOne<T>(
  expected: readonly T[],
  actual: readonly T[],
  identity: (item: T) => string,
) {
  const remaining = expected.map(identity);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(identity(item));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('index-prefix-survival-corpus-v1');
  expect(corpus.checkerVersion).toBe('1.0.0');
  expect(corpus.scope).toMatch(/offline normalized.*excluded/i);
  const ids = corpus.cases.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  return corpus;
}

function isFinding(
  diagnostic: MigrationIndexColumnOrderDiagnostic,
): diagnostic is Extract<
  MigrationIndexColumnOrderDiagnostic,
  { code: 'index-leading-prefix-lost' }
> {
  return diagnostic.code === 'index-leading-prefix-lost';
}

function observeFindings(
  caseId: string,
  diagnostics: readonly MigrationIndexColumnOrderDiagnostic[],
) {
  return diagnostics.filter(isFinding).map((item) => ({
    caseId,
    schema: item.schema,
    table: item.table,
    name: item.name,
    ...(item.afterName ? { afterName: item.afterName } : {}),
    change: item.change,
    beforeKeyColumns: [...item.beforeKeyColumns],
    afterKeyColumns: [...item.afterKeyColumns],
  }));
}

function observeInconclusive(
  caseId: string,
  diagnostics: readonly MigrationIndexColumnOrderDiagnostic[],
) {
  return diagnostics
    .filter(
      (
        item,
      ): item is Extract<
        MigrationIndexColumnOrderDiagnostic,
        { code: 'index-order-inconclusive' }
      > => item.code === 'index-order-inconclusive',
    )
    .map((item) => ({
      caseId,
      side: item.side,
      reason: item.reason,
      ...(item.schema ? { schema: item.schema } : {}),
      ...(item.table ? { table: item.table } : {}),
      ...(item.name ? { name: item.name } : {}),
    }));
}

describe('DataGuard index-prefix survival corpus v1', () => {
  it('replays exact case coverage and matches independently authored labels one to one', () => {
    const corpus = loadCorpus();
    const expected: FindingObservation[] = [];
    const actual: FindingObservation[] = [];
    const expectedInconclusive: InconclusiveObservation[] = [];
    const actualInconclusive: InconclusiveObservation[] = [];
    let inconclusiveCases = 0;

    for (const entry of corpus.cases) {
      const result = compareMigrationIndexColumnOrder({
        before: entry.before,
        after: entry.after,
        ...(entry.renames ? { renames: entry.renames } : {}),
        sources: entry.sources,
      });
      expect(result.provenance).toEqual({
        validatorVersion: corpus.checkerVersion,
        maxEvidenceLevel: 'static_tool',
      });

      const findingObs = observeFindings(entry.id, result.diagnostics);
      const inconclusiveObs = observeInconclusive(entry.id, result.diagnostics);
      expected.push(...entry.expected.map((item) => ({ caseId: entry.id, ...item })));
      actual.push(...findingObs);
      expectedInconclusive.push(
        ...entry.expectedInconclusive.map((item) => ({ caseId: entry.id, ...item })),
      );
      actualInconclusive.push(...inconclusiveObs);
      if (entry.expectedInconclusive.length) inconclusiveCases++;

      // Source coordinates are validated independently from finding identity and scores.
      for (const diagnostic of result.diagnostics) {
        expect(diagnostic.sources, `${entry.id} source attribution`).toEqual(entry.sources);
      }
    }

    expect(scoreOneToOne(expected, actual, findingIdentity)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 4,
      recallDenominator: 4,
      precision: 1,
      recall: 1,
    });
    expect(scoreOneToOne(expectedInconclusive, actualInconclusive, inconclusiveIdentity)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 4,
      recallDenominator: 4,
      precision: 1,
      recall: 1,
    });
    expect({ scorableCases: corpus.cases.length - inconclusiveCases, inconclusiveCases }).toEqual({
      scorableCases: 6,
      inconclusiveCases: 2,
    });
  });

  it('scores a wrong finding label as one miss and one extra observation', () => {
    const corpus = loadCorpus();
    const entry = corpus.cases.find(({ id }) => id === 'rename-reversal');
    expect(entry).toBeDefined();
    const actual = observeFindings(
      entry!.id,
      compareMigrationIndexColumnOrder(entry as MigrationIndexColumnOrderInput).diagnostics,
    );
    const wrongLabels = entry!.expected.map((label) => ({
      caseId: entry!.id,
      ...label,
      afterKeyColumns: ['tenant_id', 'created_at'],
    }));
    expect(scoreOneToOne(wrongLabels, actual, findingIdentity)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 0,
      recall: 0,
    });
  });

  it('keeps clean controls free of findings and excludes inconclusive controls from finding scores', () => {
    const corpus = loadCorpus();
    const cleanIds = new Set(['rename-suffix-stable', 'included-column-only']);
    const inconclusiveIds = new Set(['ambiguous-rename-control', 'expression-key-control']);
    for (const entry of corpus.cases) {
      const result = compareMigrationIndexColumnOrder(entry);
      if (cleanIds.has(entry.id))
        expect(observeFindings(entry.id, result.diagnostics), entry.id).toEqual([]);
      if (inconclusiveIds.has(entry.id)) {
        expect(entry.expected, entry.id).toEqual([]);
        expect(observeFindings(entry.id, result.diagnostics), entry.id).toEqual([]);
        expect(observeInconclusive(entry.id, result.diagnostics).length, entry.id).toBeGreaterThan(
          0,
        );
      }
    }
  });
});
