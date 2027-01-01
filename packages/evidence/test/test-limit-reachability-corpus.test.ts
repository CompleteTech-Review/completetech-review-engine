import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareDbtTestRowLimits,
  type DbtTestFailureComparator,
  type DbtTestRowLimit,
  type DbtTestRowLimitFinding,
  type DbtTestRowLimitManifest,
} from '../src/dbt-test-row-limit.js';

type Side = 'before' | 'after';
type Cap = number | 'unlimited';
type Input = {
  model_id: string;
  test_id: string;
  comparator: DbtTestFailureComparator;
  threshold: number;
  before: Cap | 'unknown';
  after: Cap | 'unknown';
  customSide?: Side;
};
type CountCase = Input & { before: Cap; after: Cap; customSide?: never };
type Corpus = {
  version: number;
  source: string;
  classifiedModelIds: string[];
  cases: (CountCase & { label: 'seeded' | 'clean' })[];
  unassessed: (Input & {
    diagnostic: { side: Side; code: 'unknown-limit' | 'custom-failure-calculation' };
  })[];
};

const path = new URL(
  '../../../fixtures/evaluation/test-limit-reachability-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as Corpus;

function limit(cap: Input[Side]): DbtTestRowLimit {
  return typeof cap === 'number' ? { state: 'limited', max_rows: cap } : { state: cap };
}

function manifest(inputs: Input[], side: Side): DbtTestRowLimitManifest {
  const { classifiedModelIds, source } = corpus;
  return {
    sources: [{ unique_id: source }],
    nodes: [
      ...classifiedModelIds.map((unique_id) => ({
        unique_id,
        resource_type: 'model',
        depends_on: { nodes: [source] },
      })),
      ...inputs.map((item) => ({
        unique_id: item.test_id,
        resource_type: 'test',
        depends_on: { nodes: [item.model_id, source] },
        limit: limit(item[side]),
        failure_calc:
          item.customSide === side
            ? { kind: 'custom' as const }
            : {
                kind: 'returned_row_count' as const,
                comparator: item.comparator,
                threshold: item.threshold,
              },
      })),
    ],
  };
}

function replay(inputs: Input[]) {
  const result = compareDbtTestRowLimits({
    classifiedModelIds: corpus.classifiedModelIds,
    before: manifest(inputs, 'before'),
    after: manifest(inputs, 'after'),
  });
  expect(result.evidenceLevel).toBe('model_inferred');
  return result;
}

// Evaluate the predicate on individual row counts, independently of the helper's cap rules.
const predicates: Record<DbtTestFailureComparator, (rows: number, threshold: number) => boolean> = {
  '>': (n, t) => n > t,
  '>=': (n, t) => n >= t,
  '=': (n, t) => n === t,
  '!=': (n, t) => n !== t,
  '<': (n, t) => n < t,
  '<=': (n, t) => n <= t,
};

function failingCounts({ comparator, threshold }: CountCase, cap: Cap) {
  // For unlimited inputs every count above the threshold has the same truth value.
  const last = cap === 'unlimited' ? threshold + 1 : cap;
  return Array.from({ length: last + 1 }, (_, n) => n).filter((n) =>
    predicates[comparator](n, threshold),
  );
}

function newlyBlocked(item: CountCase) {
  const before = failingCounts(item, item.before);
  const after = failingCounts(item, item.after);
  return before.length > 0 && after.length === 0 && item.after !== 'unlimited';
}

function expectedFinding(item: CountCase): DbtTestRowLimitFinding {
  if (item.after === 'unlimited') throw new Error(item.test_id);
  return {
    code: 'row-limit-prevents-failure',
    model_id: item.model_id,
    test_id: item.test_id,
    comparator: item.comparator,
    threshold: item.threshold,
    cap: item.after,
    previous_limit: limit(item.before),
    evidenceLevel: 'model_inferred',
  };
}

function score(expected: DbtTestRowLimitFinding[], observed: readonly DbtTestRowLimitFinding[]) {
  const remaining = [...expected];
  for (const finding of observed) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(finding, label));
    if (index !== -1) remaining.splice(index, 1);
  }
  const matches = expected.length - remaining.length;
  return {
    matches,
    extras: observed.length - matches,
    misses: remaining.length,
    precision: observed.length ? matches / observed.length : null,
    recall: expected.length ? matches / expected.length : null,
  };
}

const seeded = corpus.cases.filter((item) => item.label === 'seeded').map(expectedFinding);

describe('dbt test limit reachability corpus v1', () => {
  it('checks hand labels against enumerated counts and scores all assessed tests together', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases).toHaveLength(13);
    expect(corpus.classifiedModelIds).toEqual(['model.sales.orders', 'model.audit.orders']);
    for (const item of corpus.cases) {
      expect(newlyBlocked(item) ? 'seeded' : 'clean', item.test_id).toBe(item.label);
    }
    const result = replay(corpus.cases);
    expect(result.diagnostics).toEqual([]);
    expect(score(seeded, result.findings)).toEqual({
      matches: 5,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('compares every small cap transition for all six predicates with count enumeration', () => {
    const cases: CountCase[] = [];
    const caps: Cap[] = [0, 1, 2, 3, 'unlimited'];
    for (const comparator of Object.keys(predicates) as DbtTestFailureComparator[]) {
      for (const threshold of [0, 1, 2, 3]) {
        for (const before of caps) {
          for (const after of caps) {
            cases.push({
              model_id: 'model.sales.orders',
              test_id: `test.sales.grid_${cases.length}`,
              comparator,
              threshold,
              before,
              after,
            });
          }
        }
      }
    }
    expect(cases).toHaveLength(600);
    const expected = cases.filter(newlyBlocked).map(expectedFinding);
    const result = replay(cases);
    expect(result.diagnostics).toEqual([]);
    expect(score(expected, result.findings)).toEqual({
      matches: 56,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('keeps custom calculations and unknown limits outside both denominators', () => {
    expect(corpus.unassessed).toHaveLength(2);
    for (const item of corpus.unassessed) {
      const result = replay([item]);
      expect(result.findings, item.test_id).toEqual([]);
      expect(result.diagnostics, item.test_id).toEqual([
        {
          ...item.diagnostic,
          model_id: item.model_id,
          test_id: item.test_id,
          evidenceLevel: 'model_inferred',
        },
      ]);
    }
  });

  it.each(['model_id', 'test_id'] as const)(
    'penalizes swapping only %s between packages',
    (field) => {
      const { findings } = replay(corpus.cases);
      const sales = findings.find((f) => f.test_id === 'test.sales.duplicates')!;
      const audit = findings.find((f) => f.test_id === 'test.audit.duplicates')!;
      const scrambled = findings.map((finding) => {
        if (finding === sales) return { ...finding, [field]: audit[field] };
        if (finding === audit) return { ...finding, [field]: sales[field] };
        return finding;
      });
      expect(score(seeded, scrambled)).toEqual({
        matches: 3,
        extras: 2,
        misses: 2,
        precision: 3 / 5,
        recall: 3 / 5,
      });
    },
  );

  it('counts a duplicate observation only once against its label', () => {
    const { findings } = replay(corpus.cases);
    expect(score(seeded, [...findings, findings[0]!])).toEqual({
      matches: 5,
      extras: 1,
      misses: 0,
      precision: 5 / 6,
      recall: 1,
    });
  });
});
