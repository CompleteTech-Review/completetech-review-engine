import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareDbtIncrementalKeyTestFit,
  type DbtIncrementalKeyTestFitFinding as Finding,
} from '../src/dbt-incremental-key-test-fit.js';

type Case = {
  id: string;
  input: Parameters<typeof compareDbtIncrementalKeyTestFit>[0];
  expected: Finding[];
};

const path = new URL(
  '../../../fixtures/evaluation/dbt-combination-test-fit-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as { version: number; cases: Case[] };

function score(expected: readonly Finding[], observed: readonly Finding[]) {
  const remaining = [...expected];
  for (const finding of observed) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, finding));
    if (index !== -1) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return { truePositives, extras: observed.length - truePositives, misses: remaining.length };
}

function metrics(counts: ReturnType<typeof score>) {
  const { truePositives, extras, misses } = counts;
  const observed = truePositives + extras;
  const expected = truePositives + misses;
  return {
    ...counts,
    precision: observed ? truePositives / observed : null,
    recall: expected ? truePositives / expected : null,
  };
}

describe('dbt combination test fit corpus v1', () => {
  it('scores lost coverage within each case against literal model, key and test evidence', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'stale-combination',
      'updated-replacement',
      'order-only',
      'repeated-components',
      'two-partial-combinations',
      'only-one-model-covered',
      'both-models-uncovered',
    ]);

    const totals = { truePositives: 0, extras: 0, misses: 0 };
    for (const { id, input, expected } of corpus.cases) {
      const result = compareDbtIncrementalKeyTestFit(input);
      expect(result.validatorVersion, id).toBe('1.0.0');
      expect(result.evidenceLevel, id).toBe('model_inferred');
      expect(result.diagnostics, id).toEqual([]);
      const counts = score(expected, result.findings);
      expect(counts, id).toEqual({ truePositives: expected.length, extras: 0, misses: 0 });
      totals.truePositives += counts.truePositives;
      totals.extras += counts.extras;
      totals.misses += counts.misses;
    }
    const measured = metrics(totals);
    console.info('dbt combination test fit v1', measured);
    expect(measured).toEqual({
      truePositives: 5,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it.each([
    { field: 'model', change: { model_id: 'model.archive.orders' } },
    { field: 'head key', change: { head_columns: ['line_id', 'tenant_id'] } },
    { field: 'supporting test', change: { base_test_ids: ['test.archive.orders_key'] } },
  ])('counts a mislabelled $field as both an extra and a miss', ({ change }) => {
    const { input, expected } = corpus.cases.find(({ id }) => id === 'both-models-uncovered')!;
    const { findings } = compareDbtIncrementalKeyTestFit(input);
    const wrong = expected.map((label) =>
      label.model_id === 'model.shop.orders' ? { ...label, ...change } : label,
    );
    expect(metrics(score(wrong, findings))).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it('cannot use a duplicate observation to cover the other model', () => {
    const { input, expected } = corpus.cases.find(({ id }) => id === 'both-models-uncovered')!;
    const { findings } = compareDbtIncrementalKeyTestFit(input);
    expect(score(expected, [findings[0]!, findings[0]!])).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
    });
    expect(metrics(score(expected, [...findings, findings[0]!]))).toEqual({
      truePositives: 2,
      extras: 1,
      misses: 0,
      precision: 2 / 3,
      recall: 1,
    });
  });
});
