import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  findMigrationUpdateCascadePaths,
  type ColumnRef,
  type ForeignKeyDefinition,
  type MigrationForeignKeyInput,
  type MigrationUpdateCascadePathDiagnostic,
  type UpdateCascadeStep,
} from '../src/migration-update-cascade-paths.js';

interface ExpectedReachability {
  readonly code: 'new-update-cascade-path';
  readonly source: ColumnRef;
  readonly target: ColumnRef;
  readonly minHops: number;
}

interface CorpusCase {
  readonly id: string;
  readonly kind: 'defect' | 'clean';
  readonly before: MigrationForeignKeyInput['before'];
  readonly after: MigrationForeignKeyInput['after'];
  readonly sources: MigrationForeignKeyInput['sources'];
  readonly expected: readonly ExpectedReachability[];
}

interface Corpus {
  readonly version: number;
  readonly cases: readonly CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/update-propagation-corpus-v1/corpus.json', import.meta.url),
);

function columnKey(ref: ColumnRef): string {
  return JSON.stringify([ref.schema, ref.table, ref.column]);
}

function pairKey(item: {
  readonly code: string;
  readonly source: ColumnRef;
  readonly target: ColumnRef;
}): string {
  return JSON.stringify([item.code, columnKey(item.source), columnKey(item.target)]);
}

function scorePairs(
  actual: readonly MigrationUpdateCascadePathDiagnostic[],
  expected: readonly ExpectedReachability[],
) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const key = pairKey(diagnostic);
    const index = remaining.findIndex((label) => pairKey(label) === key);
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

function constraintKey(fk: {
  readonly schema: string;
  readonly table: string;
  readonly constraint: string;
}): string {
  return JSON.stringify([fk.schema, fk.table, fk.constraint]);
}

function assertValidPositionalWitness(
  caseId: string,
  diagnostic: MigrationUpdateCascadePathDiagnostic,
  afterByKey: ReadonlyMap<string, ForeignKeyDefinition>,
  expectedMinHops: number,
): void {
  const steps: readonly UpdateCascadeStep[] = diagnostic.path;
  expect(steps.length, `${caseId}: indirect path length >= 2`).toBeGreaterThanOrEqual(2);
  expect(steps.length, `${caseId}: shortest witness length`).toBe(expectedMinHops);
  expect(steps[0]!.from, `${caseId}: witness starts at source`).toEqual(diagnostic.source);
  expect(steps[steps.length - 1]!.to, `${caseId}: witness ends at target`).toEqual(
    diagnostic.target,
  );

  const visited = new Set<string>([columnKey(diagnostic.source)]);
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!;
    const fk = afterByKey.get(constraintKey(step.constraint));
    expect(fk, `${caseId}: step ${i} constraint exists in after`).toBeDefined();
    expect(fk!.onUpdate, `${caseId}: step ${i} uses ON UPDATE CASCADE`).toBe('CASCADE');

    const matchesPosition = fk!.columns.some(
      (col, pos) =>
        fk!.referencedSchema === step.from.schema &&
        fk!.referencedTable === step.from.table &&
        fk!.referencedColumns[pos] === step.from.column &&
        fk!.schema === step.to.schema &&
        fk!.table === step.to.table &&
        col === step.to.column,
    );
    expect(matchesPosition, `${caseId}: step ${i} follows positional column mapping`).toBe(true);

    if (i > 0) {
      expect(step.from, `${caseId}: step ${i} chains from previous step`).toEqual(steps[i - 1]!.to);
    }

    const toKey = columnKey(step.to);
    expect(visited.has(toKey), `${caseId}: witness step ${i} does not revisit column`).toBe(false);
    visited.add(toKey);
  }
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id)).toEqual([
    'crossed-composite-cascade',
    'diamond-update-paths',
    'cyclic-update-cascade',
    'table-level-unrelated-columns',
    'redundant-path-already-reachable',
    'repaired-cascade-chain',
  ]);
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('DataGuard update propagation corpus v1', () => {
  it('matches independently labeled indirect pairs once each and verifies positional shortest witnesses', () => {
    const corpus = loadCorpus();
    const totals = { truePositives: 0, extras: 0, misses: 0, cases: 0 };

    for (const item of corpus.cases) {
      const result = findMigrationUpdateCascadePaths({
        before: item.before,
        after: item.after,
        sources: item.sources,
      });
      expect(result.conclusive, `${item.id}: conclusive`).toBe(true);

      const measured = scorePairs(result.diagnostics, item.expected);
      expect(measured.extras, `${item.id}: extra diagnostics`).toBe(0);
      expect(measured.misses, `${item.id}: missing diagnostics`).toBe(0);

      const seenPairs = new Set<string>();
      const afterByKey = new Map(item.after.foreignKeys.map((fk) => [constraintKey(fk), fk]));
      const expectedByPair = new Map(item.expected.map((label) => [pairKey(label), label]));

      for (const diagnostic of result.diagnostics) {
        const key = pairKey(diagnostic);
        expect(seenPairs.has(key), `${item.id}: pair matched only once`).toBe(false);
        seenPairs.add(key);

        const label = expectedByPair.get(key);
        expect(label, `${item.id}: diagnostic matches independent label`).toBeDefined();
        assertValidPositionalWitness(item.id, diagnostic, afterByKey, label!.minHops);
      }

      totals.truePositives += measured.truePositives;
      totals.extras += measured.extras;
      totals.misses += measured.misses;
      totals.cases++;
    }

    const precision = totals.truePositives / (totals.truePositives + totals.extras);
    const recall = totals.truePositives / (totals.truePositives + totals.misses);
    console.info('DataGuard update propagation corpus scores', {
      ...totals,
      precision,
      recall,
    });
    expect(totals).toEqual({ truePositives: 8, extras: 0, misses: 0, cases: 6 });
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('keeps selected shortest witnesses stable under reordered constraints', () => {
    const corpus = loadCorpus();

    for (const item of corpus.cases) {
      const forward = findMigrationUpdateCascadePaths({
        before: item.before,
        after: item.after,
        sources: item.sources,
      });
      const reversed = findMigrationUpdateCascadePaths({
        before: {
          ...item.before,
          foreignKeys: [...item.before.foreignKeys].reverse(),
        },
        after: {
          ...item.after,
          foreignKeys: [...item.after.foreignKeys].reverse(),
        },
        sources: item.sources,
      });

      expect(reversed, `${item.id}: stable under reversed constraint order`).toEqual(forward);
    }

    const diamond = corpus.cases.find(({ id }) => id === 'diamond-update-paths')!;
    const diamondResult = findMigrationUpdateCascadePaths({
      before: diamond.before,
      after: diamond.after,
      sources: diamond.sources,
    });
    const accountToLedger = diamondResult.diagnostics.find(
      (d) =>
        d.source.table === 'accounts' &&
        d.source.column === 'id' &&
        d.target.table === 'ledger' &&
        d.target.column === 'account_id',
    );
    expect(accountToLedger?.path.map((step) => step.constraint.constraint)).toEqual([
      'fk_branch_a_account',
      'fk_ledger_branch_a',
    ]);
  });

  it('counts a mutated expected target column as one miss and one extra', () => {
    const crossed = loadCorpus().cases[0]!;
    const actual = findMigrationUpdateCascadePaths({
      before: crossed.before,
      after: crossed.after,
      sources: crossed.sources,
    }).diagnostics;
    const mutatedExpected = crossed.expected.map((label, index) =>
      index === 0 ? { ...label, target: { ...label.target, column: 'x_id' } } : label,
    );

    expect(scorePairs(actual, mutatedExpected)).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
    });
  });
});
