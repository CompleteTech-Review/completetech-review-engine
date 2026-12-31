import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareDbtSeedHeaderContracts,
  type DbtSeedHeaderDiagnostic,
} from '../src/dbt-seed-header-contracts.js';

type Input = Parameters<typeof compareDbtSeedHeaderContracts>[0];
type Corpus = {
  version: number;
  validatorVersion: string;
  cases: {
    id: string;
    label: 'positive' | 'clean';
    input: Input;
    expected: DbtSeedHeaderDiagnostic[];
  }[];
  unsupported: { id: string; input: Input }[];
};

const corpusPath = new URL(
  '../../../fixtures/evaluation/seed-consumer-header-loss-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;

function score(
  actual: readonly DbtSeedHeaderDiagnostic[],
  expected: readonly DbtSeedHeaderDiagnostic[],
) {
  const unmatched = [...expected];
  for (const diagnostic of actual) {
    const index = unmatched.findIndex((label) => isDeepStrictEqual(label, diagnostic));
    if (index !== -1) unmatched.splice(index, 1);
  }
  const truePositives = expected.length - unmatched.length;
  return { truePositives, extras: actual.length - truePositives, misses: unmatched.length };
}

describe('dbt seed consumer header loss corpus v1', () => {
  it('scores exact diagnostics once within each labeled revision', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id, label, expected }) => [id, label, expected.length])).toEqual([
      ['partial-rename', 'positive', 1],
      ['shared-column-removed', 'positive', 2],
      ['synchronized-rename', 'clean', 0],
      ['reordered-headers', 'clean', 0],
    ]);

    const totals = { truePositives: 0, extras: 0, misses: 0 };
    for (const { id, input, expected } of corpus.cases) {
      const result = compareDbtSeedHeaderContracts(input);
      expect(result.validatorVersion, id).toBe(corpus.validatorVersion);
      expect(result.evidenceLevel, id).toBe('model_inferred');
      const counts = score(result.diagnostics, expected);
      expect(counts, id).toEqual({ truePositives: expected.length, extras: 0, misses: 0 });
      totals.truePositives += counts.truePositives;
      totals.extras += counts.extras;
      totals.misses += counts.misses;
    }

    const precision = totals.truePositives / (totals.truePositives + totals.extras);
    const recall = totals.truePositives / (totals.truePositives + totals.misses);
    console.info('Seed consumer header loss v1', { ...totals, precision, recall });
    expect(totals).toEqual({ truePositives: 3, extras: 0, misses: 0 });
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('counts a wrong seed package as one extra and one miss', () => {
    const { input, expected } = corpus.cases.find(({ id }) => id === 'partial-rename')!;
    const { diagnostics } = compareDbtSeedHeaderContracts(input);
    const changed = [{ ...expected[0]!, seed_id: 'seed.ferry.stops' }];
    expect(score(diagnostics, changed)).toEqual({ truePositives: 0, extras: 1, misses: 1 });
  });

  it('cannot reuse a match for a duplicate observation or label', () => {
    const { input, expected } = corpus.cases.find(({ id }) => id === 'partial-rename')!;
    const { diagnostics } = compareDbtSeedHeaderContracts(input);
    expect(score([...diagnostics, ...diagnostics], expected)).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 0,
    });
    expect(score(diagnostics, [...expected, ...expected])).toEqual({
      truePositives: 1,
      extras: 0,
      misses: 1,
    });
  });

  it('checks unsupported snapshots separately from clean cases', () => {
    expect(corpus.unsupported.map(({ id }) => id)).toEqual(['unbound-seed']);
    for (const { input } of corpus.unsupported) {
      expect(() => compareDbtSeedHeaderContracts(input)).toThrow('invalid dbt seed header input');
    }
  });
});
