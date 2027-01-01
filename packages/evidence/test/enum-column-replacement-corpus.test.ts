import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationEnumColumnFit,
  type MigrationEnumColumnFitDiagnostic,
  type MigrationEnumColumnFitInput,
} from '../src/migration-enum-column-fit.js';
import {
  compareMigrationEnumLabels,
  type MigrationEnumDiagnostic,
} from '../src/migration-enum-label-loss.js';

interface Example {
  id: string;
  input: MigrationEnumColumnFitInput;
  expected: readonly MigrationEnumColumnFitDiagnostic[];
  globalRemovals?: readonly MigrationEnumDiagnostic[];
}

interface Corpus {
  version: number;
  cases: Example[];
  unresolved: {
    id: string;
    input: MigrationEnumColumnFitInput;
    error: 'missing enum definition' | 'incomplete inventory';
  }[];
}

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/enum-column-replacement-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as Corpus;

function score(cases: readonly Example[]) {
  let truePositives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;
  for (const { input, expected } of cases) {
    const remaining = [...expected];
    for (const diagnostic of compareMigrationEnumColumnFit(input).diagnostics) {
      const index = remaining.findIndex((label) => isDeepStrictEqual(label, diagnostic));
      if (index === -1) {
        falsePositives++;
      } else {
        remaining.splice(index, 1);
        truePositives++;
      }
    }
    falseNegatives += remaining.length;
  }
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: truePositives / (truePositives + falsePositives),
    recall: truePositives / (truePositives + falseNegatives),
  };
}

describe('DataGuard enum column replacement corpus v1', () => {
  it('pins the scored cases and keeps unresolved inventories separate', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'exchange-two-columns',
      'exchange-across-schemas',
      'replace-one-shared-column',
      'superset-replacement',
      'reordered-replacement',
      'label-order-only',
      'same-type-label-removal',
    ]);
    expect(corpus.unresolved.map(({ id }) => id)).toEqual([
      'missing-original-type',
      'missing-replacement-type',
      'incomplete-inventory',
    ]);
  });

  it.each(corpus.cases)(
    '$id reports exactly the attributed column losses',
    ({ id, input, expected, globalRemovals = [] }) => {
      if (id === 'label-order-only' || id === 'same-type-label-removal') {
        expect(input.after.columns).toStrictEqual(input.before.columns);
      } else {
        expect(input.after.enums).toStrictEqual(input.before.enums);
        expect(input.after.columns).not.toStrictEqual(input.before.columns);
      }
      expect(compareMigrationEnumLabels(input).diagnostics).toStrictEqual(globalRemovals);
      expect(compareMigrationEnumColumnFit(input)).toStrictEqual({
        provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
        diagnostics: expected,
      });
    },
  );

  it.each(corpus.unresolved)('$id rejects the comparison', ({ input, error }) => {
    expect(() => compareMigrationEnumColumnFit(input)).toThrow(new Error(error));
  });

  it('measures precision and recall per column over conclusive cases', () => {
    const scores = score(corpus.cases);
    console.info('Enum column replacement v1', {
      scored: corpus.cases.length,
      unresolved: corpus.unresolved.length,
      ...scores,
    });
    expect(scores).toEqual({
      truePositives: 5,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts a mislabelled identity, loss or source as both an extra and a miss', () => {
    const exchange = corpus.cases.find(({ id }) => id === 'exchange-across-schemas')!;
    const first = exchange.expected[0]!;
    const second = exchange.expected[1]!;
    for (const wrong of [
      { ...first, column: second.column },
      { ...first, beforeType: second.beforeType },
      { ...first, afterType: second.afterType },
      { ...first, lostLabels: second.lostLabels },
      { ...first, sources: [{ ...first.sources[0]!, line: 99 }] },
    ]) {
      expect(score([{ ...exchange, expected: [wrong, second] }])).toEqual({
        truePositives: 1,
        falsePositives: 1,
        falseNegatives: 1,
        precision: 0.5,
        recall: 0.5,
      });
    }
  });

  it('cannot use one observed column twice for duplicate expectations', () => {
    const exchange = corpus.cases.find(({ id }) => id === 'exchange-two-columns')!;
    const duplicated = [...exchange.expected, exchange.expected[0]!];
    expect(score([{ ...exchange, expected: duplicated }])).toEqual({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 1,
      precision: 1,
      recall: 2 / 3,
    });
  });
});
