import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareOpenApiResponseHeaders } from '../src/openapi-response-headers.js';

type Diagnostic = ReturnType<typeof compareOpenApiResponseHeaders>['diagnostics'][number];
interface Case {
  id: string;
  head: 'seeded' | 'seeded-corrected' | 'clean';
  before: unknown;
  after: unknown;
  expected: Diagnostic[];
}
interface Corpus {
  version: number;
  cases: Case[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/response-header-loss-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'seeded-post-201-header-loss-retained-elsewhere',
  'corrected-seeded-header-restored',
  'case-only-header-rename-is-clean',
  'added-response-header-is-clean',
  'ambiguous-header-case-variants-inconclusive',
  'unresolved-header-reference-inconclusive',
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
  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

function reversePaths(document: unknown): unknown {
  const copy = structuredClone(document) as { paths: Record<string, unknown> };
  copy.paths = Object.fromEntries(Object.entries(copy.paths).reverse());
  return copy;
}

describe('APIShield response header loss corpus v1', () => {
  it('runs independently labeled cases and scores exact header diagnostics one to one', () => {
    const corpus = loadCorpus();
    let total = { truePositives: 0, extras: 0, misses: 0 };
    let inconclusiveCases = 0;

    for (const item of corpus.cases) {
      const result = compareOpenApiResponseHeaders(item.before, item.after);
      const expectedStatus = item.expected.some(({ code }) => code === 'inconclusive')
        ? 'inconclusive'
        : 'complete';
      expect(result.status, `${item.id}: comparison status`).toBe(expectedStatus);
      const measured = score(result.diagnostics, item.expected);
      expect(measured.extras, `${item.id}: extra diagnostics`).toBe(0);
      expect(measured.misses, `${item.id}: missing diagnostics`).toBe(0);
      if (expectedStatus === 'inconclusive') {
        inconclusiveCases++;
      } else {
        total = {
          truePositives: total.truePositives + measured.truePositives,
          extras: total.extras + measured.extras,
          misses: total.misses + measured.misses,
        };
      }
    }

    const precision = total.truePositives / (total.truePositives + total.extras);
    const recall = total.truePositives / (total.truePositives + total.misses);
    console.info('APIShield complete-comparison response header scores', {
      ...total,
      precision,
      recall,
      inconclusiveCases,
    });
    expect(total).toEqual({ truePositives: 1, extras: 0, misses: 0 });
    expect(inconclusiveCases).toBe(2);
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('attributes the seeded loss identically after path reordering', () => {
    const corpus = loadCorpus();
    const seeded = corpus.cases.find(
      ({ id }) => id === 'seeded-post-201-header-loss-retained-elsewhere',
    )!;
    expect(
      compareOpenApiResponseHeaders(reversePaths(seeded.before), reversePaths(seeded.after)),
    ).toEqual(compareOpenApiResponseHeaders(seeded.before, seeded.after));
  });

  it('scores a changed label as one extra and one miss', () => {
    const corpus = loadCorpus();
    const seeded = corpus.cases.find(
      ({ id }) => id === 'seeded-post-201-header-loss-retained-elsewhere',
    )!;
    const actual = compareOpenApiResponseHeaders(seeded.before, seeded.after).diagnostics;
    const changed = [{ ...seeded.expected[0]!, method: 'get' } as Diagnostic];
    expect(score(actual, changed)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
