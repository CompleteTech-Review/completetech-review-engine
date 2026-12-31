import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareDbtTestSeverityDelta,
  DBT_TEST_SEVERITY_DELTA_VERSION,
  type DbtTestSeverityDowngrade,
  type DbtTestSeverityUncomparable,
} from '../src/dbt-test-severity-delta.js';

type CorpusCase = {
  id: string;
  category: 'scored' | 'unavailable';
  input: Parameters<typeof compareDbtTestSeverityDelta>[0];
  expected: {
    downgrades: DbtTestSeverityDowngrade[];
    uncomparable: DbtTestSeverityUncomparable[];
  };
};

const corpusPath = new URL(
  '../../../fixtures/evaluation/dbt-severity-coverage-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
  version: number;
  cases: CorpusCase[];
};

const scoredIds = ['mixed-package-changes', 'unrelated-upgrade', 'corrected-severities'];
const unavailableIds = ['unresolved-configuration', 'partial-head-inventory'];

function match<T>(expected: readonly T[], actual: readonly T[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const output of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, output));
    if (index === -1) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

function score(counts: ReturnType<typeof match>[]) {
  let truePositives = 0;
  let extras = 0;
  let misses = 0;
  for (const count of counts) {
    truePositives += count.truePositives;
    extras += count.extras;
    misses += count.misses;
  }
  const observed = truePositives + extras;
  const expected = truePositives + misses;
  return {
    truePositives,
    extras,
    misses,
    precision: observed ? truePositives / observed : null,
    recall: expected ? truePositives / expected : null,
  };
}

describe('DataSteward dbt severity coverage corpus v1', () => {
  it('requires the unique v1 cases in their scoring groups', () => {
    expect(corpus.version).toBe(1);
    const ids = corpus.cases.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.sort()).toEqual([...scoredIds, ...unavailableIds].sort());
    for (const { id, category } of corpus.cases) {
      expect(category, id).toBe(scoredIds.includes(id) ? 'scored' : 'unavailable');
    }
  });

  it('matches full downgrade and uncomparable labels independently within each case', () => {
    const downgrades = [];
    const uncomparable = [];
    for (const { id, category, input, expected } of corpus.cases) {
      const snapshot = structuredClone(input);
      const result = compareDbtTestSeverityDelta(input);
      expect(input, id).toStrictEqual(snapshot);
      expect(result.validatorVersion, id).toBe(DBT_TEST_SEVERITY_DELTA_VERSION);
      expect(result.evidenceLevel, id).toBe('model_inferred');

      const reasons = match(expected.uncomparable, result.uncomparable);
      expect(reasons, id).toEqual({
        truePositives: expected.uncomparable.length,
        extras: 0,
        misses: 0,
      });
      uncomparable.push(reasons);

      if (category === 'unavailable') {
        expect(expected.uncomparable.length, id).toBeGreaterThan(0);
        expect(expected.downgrades, id).toEqual([]);
        expect(result.downgrades, id).toEqual([]);
        continue;
      }
      const findings = match(expected.downgrades, result.downgrades);
      expect(findings, id).toEqual({
        truePositives: expected.downgrades.length,
        extras: 0,
        misses: 0,
      });
      downgrades.push(findings);
    }

    expect(score(downgrades)).toEqual({
      truePositives: 3,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(score(uncomparable)).toEqual({
      truePositives: 5,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('preserves both outputs when inventories are reordered independently', () => {
    for (const { id, input } of corpus.cases) {
      const baseline = compareDbtTestSeverityDelta(input);
      for (const side of ['base', 'head'] as const) {
        const reordered = {
          ...input,
          [side]: { ...input[side], tests: [...input[side].tests].reverse() },
        };
        expect(compareDbtTestSeverityDelta(reordered), id).toStrictEqual(baseline);
      }
    }
  });

  it('counts a wrong test, resource or column as one miss and one extra', () => {
    const item = corpus.cases.find(({ id }) => id === 'unrelated-upgrade')!;
    const actual = compareDbtTestSeverityDelta(item.input).downgrades;
    const label = item.expected.downgrades[0]!;
    for (const wrong of [
      { ...label, testId: 'test.billing.not_null_orders_customer_id' },
      { ...label, modelId: 'model.billing.orders' },
      { ...label, columnName: 'Customer_ID' },
    ]) {
      expect(score([match([wrong], actual)])).toEqual({
        truePositives: 0,
        extras: 1,
        misses: 1,
        precision: 0,
        recall: 0,
      });
    }
  });

  it('cannot consume a label twice for duplicate output', () => {
    const item = corpus.cases.find(({ id }) => id === 'mixed-package-changes')!;
    const [first] = compareDbtTestSeverityDelta(item.input).downgrades;
    expect(score([match(item.expected.downgrades, [first!, first!])])).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
