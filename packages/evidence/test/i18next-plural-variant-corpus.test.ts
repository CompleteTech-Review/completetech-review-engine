import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  checkI18nextPluralCoverage,
  type I18nextPluralDiagnostic,
} from '../src/i18next-plural-coverage.js';

type Diagnostic = I18nextPluralDiagnostic;
interface Case {
  id: string;
  head: 'seeded' | 'seeded-corrected' | 'clean' | 'inconclusive';
  input: Parameters<typeof checkI18nextPluralCoverage>[0];
  expected: { status: 'checked' | 'inconclusive'; diagnostics: Diagnostic[] };
}
interface Corpus {
  version: number;
  cases: Case[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/i18next-plural-variant-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'seeded-en-us-missing-other-suffix',
  'extra-suffix-outside-supplied-category-set',
  'seeded-loss-confined-to-nested-namespace',
  'corrected-nested-namespace-head',
  'complete-simple-language-inventory',
  'complete-rich-language-inventory',
  'locale-data-absent-is-inconclusive',
  'object-valued-required-suffix-is-unsupported',
];

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function score(actual: readonly Diagnostic[], expected: readonly Diagnostic[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(diagnostic));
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

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('i18next plural variant corpus v1', () => {
  it('replays every case and matches full diagnostic identities one to one', () => {
    const corpus = loadCorpus();
    let completeCases = 0;
    let truePositives = 0;
    let extras = 0;
    let misses = 0;
    let inconclusiveCases = 0;

    for (const item of corpus.cases) {
      const result = checkI18nextPluralCoverage(item.input);
      expect(result.status, `${item.id}: comparison status`).toBe(item.expected.status);
      expect(result.cldrVersion, `${item.id}: supplied category data version`).toBe(
        item.input.cldrData?.version,
      );
      const measured = score(result.diagnostics, item.expected.diagnostics);
      expect(measured.extras, `${item.id}: extra diagnostics`).toBe(0);
      expect(measured.misses, `${item.id}: missing diagnostics`).toBe(0);

      if (item.expected.status === 'inconclusive') {
        inconclusiveCases++;
      } else {
        completeCases++;
        truePositives += measured.truePositives;
        extras += measured.extras;
        misses += measured.misses;
      }
    }

    const precision = truePositives / (truePositives + extras);
    const recall = truePositives / (truePositives + misses);
    console.info('i18next plural complete-comparison scores', {
      completeCases,
      truePositives,
      extras,
      misses,
      precision,
      recall,
      inconclusiveCases,
    });
    expect({ completeCases, truePositives, extras, misses, inconclusiveCases }).toEqual({
      completeCases: 6,
      truePositives: 2,
      extras: 0,
      misses: 0,
      inconclusiveCases: 2,
    });
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('scores a changed expected identity as both an extra and a miss', () => {
    const corpus = loadCorpus();
    const seeded = corpus.cases.find(({ id }) => id === 'seeded-en-us-missing-other-suffix')!;
    const actual = checkI18nextPluralCoverage(seeded.input).diagnostics;
    const changed = [{ ...seeded.expected.diagnostics[0]!, variantKey: 'item_one' }];
    expect(score(actual, changed)).toEqual({ truePositives: 0, extras: 1, misses: 1 });
  });
});
