import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationColumnCapacity,
  type MigrationColumnCapacityDiagnostic,
  type MigrationColumnCapacityInput,
} from '../src/migration-column-capacity.js';

type ReductionDiagnostic = Extract<
  MigrationColumnCapacityDiagnostic,
  { code: 'reduced-column-capacity' }
>;
interface ReductionLabel {
  schema: string;
  table: string;
  column: string;
  previous: number;
  next: number;
  family: string;
  unit: string;
  sources: ReductionDiagnostic['sources'];
}
type IncomparableLabel = Extract<
  MigrationColumnCapacityDiagnostic,
  { code: 'column-capacity-incomparable' }
>;
type UnknownLabel = Extract<MigrationColumnCapacityDiagnostic, { code: 'column-capacity-unknown' }>;
type IncomparableExpected = {
  schema: string;
  table: string;
  column: string;
  beforeFamily: string;
  beforeUnit: string;
  afterFamily: string;
  afterUnit: string;
  sources: IncomparableLabel['sources'];
};
type UnknownExpected = {
  schema: string;
  table: string;
  column: string;
  side: UnknownLabel['side'];
  sources: UnknownLabel['sources'];
};

interface CorpusCase {
  id: string;
  description: string;
  before: MigrationColumnCapacityInput['before'];
  after: MigrationColumnCapacityInput['after'];
  sources: MigrationColumnCapacityInput['sources'];
  labels:
    | {
        reductions: ReductionLabel[];
        incomparable: IncomparableExpected[];
        unknown: UnknownExpected[];
      }
    | { error: 'incomplete inventory' };
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/column-capacity-corpus-v1/corpus.json', import.meta.url),
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
  version: number;
  cases: CorpusCase[];
};

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function reductionLabel(diagnostic: ReductionDiagnostic): ReductionLabel {
  return {
    schema: diagnostic.column.schema,
    table: diagnostic.column.table,
    column: diagnostic.column.column,
    previous: diagnostic.before.length,
    next: diagnostic.after.length,
    family: diagnostic.family,
    unit: diagnostic.before.unit,
    sources: diagnostic.sources,
  };
}

function incomparableLabel(diagnostic: IncomparableLabel): IncomparableExpected {
  return {
    ...diagnostic.column,
    beforeFamily: diagnostic.before.family,
    beforeUnit: diagnostic.before.unit,
    afterFamily: diagnostic.after.family,
    afterUnit: diagnostic.after.unit,
    sources: diagnostic.sources,
  };
}

function unknownLabel(diagnostic: UnknownLabel): UnknownExpected {
  return { ...diagnostic.column, side: diagnostic.side, sources: diagnostic.sources };
}

function score(actual: readonly ReductionLabel[], expected: readonly ReductionLabel[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(diagnostic));
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision:
      truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : null,
    recall:
      truePositives + falseNegatives ? truePositives / (truePositives + falseNegatives) : null,
  };
}

describe('DataGuard column capacity corpus v1', () => {
  it('replays stable cases against independent labels and scores reductions one to one', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'cross-schema-growth-and-reduction',
      'repaired-final-migration',
      'equal-bounds',
      'changed-length-unit',
      'unknown-bound',
      'incomplete-inventory',
    ]);
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    const actualReductions: ReductionLabel[] = [];
    const expectedReductions: ReductionLabel[] = [];
    for (const item of corpus.cases) {
      const input = { before: item.before, after: item.after, sources: item.sources };
      if ('error' in item.labels) {
        expect(() => compareMigrationColumnCapacity(input), item.id).toThrow(item.labels.error);
        continue;
      }

      const observed = compareMigrationColumnCapacity(input).diagnostics;
      const reductions = observed
        .filter(
          (diagnostic): diagnostic is ReductionDiagnostic =>
            diagnostic.code === 'reduced-column-capacity',
        )
        .map(reductionLabel);
      const incomparable = observed.filter(
        (diagnostic): diagnostic is IncomparableLabel =>
          diagnostic.code === 'column-capacity-incomparable',
      );
      const unknown = observed.filter(
        (diagnostic): diagnostic is UnknownLabel => diagnostic.code === 'column-capacity-unknown',
      );

      expect(score(reductions, item.labels.reductions), `${item.id}: reduction labels`).toEqual({
        truePositives: item.labels.reductions.length,
        falsePositives: 0,
        falseNegatives: 0,
        precision: item.labels.reductions.length ? 1 : null,
        recall: item.labels.reductions.length ? 1 : null,
      });
      expect(incomparable.map(incomparableLabel), `${item.id}: incomparable labels`).toEqual(
        item.labels.incomparable,
      );
      expect(unknown.map(unknownLabel), `${item.id}: unknown labels`).toEqual(item.labels.unknown);
      actualReductions.push(...reductions);
      expectedReductions.push(...item.labels.reductions);
    }

    const result = score(actualReductions, expectedReductions);
    console.info(`column capacity reductions: ${JSON.stringify(result)}`);
    expect(result).toEqual({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts a changed expected reduction label as both a miss and an extra', () => {
    const item = corpus.cases.find(({ id }) => id === 'cross-schema-growth-and-reduction');
    expect(item && !('error' in item.labels)).toBe(true);
    if (!item || 'error' in item.labels) throw new Error('missing labeled reduction case');

    const actual = compareMigrationColumnCapacity({
      before: item.before,
      after: item.after,
      sources: item.sources,
    })
      .diagnostics.filter(
        (diagnostic): diagnostic is ReductionDiagnostic =>
          diagnostic.code === 'reduced-column-capacity',
      )
      .map(reductionLabel);
    const changed = item.labels.reductions.map((label) => ({
      ...label,
      previous: label.previous + 1,
    }));
    expect(score(actual, changed)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
  });
});
