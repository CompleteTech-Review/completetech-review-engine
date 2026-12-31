import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationIntegerRanges,
  type IntegerColumn,
} from '../src/migration-integer-ranges.js';

interface Label {
  column: { schema: string; table: string; column: string };
  before: { min: string; max: string };
  after: { min: string; max: string };
}
interface Case {
  id: string;
  before: IntegerColumn[];
  after: IntegerColumn[];
  beforeComplete?: boolean;
  afterComplete?: boolean;
  expected: Label[];
  expectedInconclusive?: { code: string; reason: string }[];
  expectedError?: string;
}
interface Corpus {
  version: number;
  cases: Case[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/integer-domain-corpus-v1/corpus.json', import.meta.url),
);
const requiredCaseIds = [
  'signedness-change-64-bit-exact',
  'narrower-signed-width',
  'unsigned-32-to-signed-64-preserves-range',
  'signed-to-wider-unsigned-loses-negative-values',
  'qualified-identities-and-removed-column',
  'incomplete-inventory-excluded',
  'malformed-width-excluded',
];
const source = { path: 'fictional/migrations/001.sql', line: 1 };

function key(label: Label): string {
  return JSON.stringify([
    label.column.schema,
    label.column.table,
    label.column.column,
    label.before.min,
    label.before.max,
    label.after.min,
    label.after.max,
  ]);
}

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => key(label) === key(observation));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredCaseIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('DataGuard integer domain corpus v1', () => {
  it('scores exact qualified endpoint labels and separates incomplete and invalid inputs', () => {
    const cases = loadCorpus().cases;
    const expected: Label[] = [];
    const actual: Label[] = [];
    const clean: string[] = [];
    const incomplete: string[] = [];
    const malformed: string[] = [];

    for (const item of cases) {
      const input = {
        before: { complete: item.beforeComplete ?? true, columns: item.before },
        after: { complete: item.afterComplete ?? true, columns: item.after },
        renames: [],
        sources: [source],
      };
      if (item.expectedError) {
        expect(() => compareMigrationIntegerRanges(input), item.id).toThrow(item.expectedError);
        malformed.push(item.id);
        continue;
      }

      const result = compareMigrationIntegerRanges(input);
      const labels: Label[] = result.diagnostics.map(({ column, before, after }) => ({
        column: { ...column },
        before: { ...before },
        after: { ...after },
      }));
      expect(
        result.inconclusive.map(({ code, reason }) => ({ code, reason })),
        item.id,
      ).toEqual(item.expectedInconclusive ?? []);
      expect(score(item.expected, labels), item.id).toEqual({
        truePositives: item.expected.length,
        falsePositives: 0,
        misses: 0,
        precision: item.expected.length ? 1 : null,
        recall: item.expected.length ? 1 : null,
      });
      if (item.expectedInconclusive) incomplete.push(item.id);
      else if (item.expected.length === 0) clean.push(item.id);
      expected.push(...item.expected);
      actual.push(...labels);
    }

    const measured = score(expected, actual);
    console.info('complete integer endpoint labels', measured);
    console.info('clean cases', clean);
    console.info('incomplete cases (excluded)', incomplete);
    console.info('malformed cases (excluded)', malformed);
    expect(measured).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(clean).toEqual(['unsigned-32-to-signed-64-preserves-range']);
    expect(incomplete).toEqual(['incomplete-inventory-excluded']);
    expect(malformed).toEqual(['malformed-width-excluded']);
  });

  it('detects a one digit error beyond JavaScript safe integer precision', () => {
    const [item] = loadCorpus().cases;
    expect(item?.id).toBe('signedness-change-64-bit-exact');
    if (!item) throw new Error('missing mutation case');
    const result = compareMigrationIntegerRanges({
      before: { complete: true, columns: item.before },
      after: { complete: true, columns: item.after },
      renames: [],
      sources: [source],
    });
    const correct: Label[] = result.diagnostics.map(({ column, before, after }) => ({
      column,
      before,
      after,
    }));
    const mutated = correct.map((label) => ({
      ...label,
      after: { ...label.after, max: '18446744073709551614' },
    }));
    expect(score(item.expected, correct).recall).toBe(1);
    expect(score(item.expected, mutated)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
