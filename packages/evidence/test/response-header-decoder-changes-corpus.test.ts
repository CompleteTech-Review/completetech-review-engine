import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareOpenApiResponseHeaderMedia } from '../src/openapi-response-header-media.js';

type Diagnostic = ReturnType<typeof compareOpenApiResponseHeaderMedia>['diagnostics'][number];
interface Case {
  id: string;
  head: 'seeded' | 'clean';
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
    '../../../fixtures/evaluation/response-header-decoder-changes-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'seeded-statuses-exchange-header-decoders',
  'case-only-header-rename-is-clean',
  'removed-header-is-outside-media-change-rule',
  'content-type-change-is-ignored',
  'reused-header-name-on-another-operation-is-independent',
  'mixed-content-and-schema-is-inconclusive',
  'malformed-schema-declaration-is-inconclusive',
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

describe('APIShield response header decoder changes corpus v1', () => {
  it('matches hand labels by case and scores complete observations one to one', () => {
    const corpus = loadCorpus();
    let total = { truePositives: 0, extras: 0, misses: 0 };
    let completeCases = 0;
    let inconclusiveCases = 0;

    for (const item of corpus.cases) {
      const result = compareOpenApiResponseHeaderMedia(item.before, item.after);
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
        completeCases++;
        total = {
          truePositives: total.truePositives + measured.truePositives,
          extras: total.extras + measured.extras,
          misses: total.misses + measured.misses,
        };
      }
    }

    const precision = total.truePositives / (total.truePositives + total.extras);
    const recall = total.truePositives / (total.truePositives + total.misses);
    console.info('APIShield complete-comparison response header media scores', {
      ...total,
      precision,
      recall,
      completeCases,
      inconclusiveCases,
    });
    expect(total).toEqual({ truePositives: 3, extras: 0, misses: 0 });
    expect(completeCases).toBe(5);
    expect(inconclusiveCases).toBe(2);
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('counts a perturbed expected label as one extra and one miss', () => {
    const corpus = loadCorpus();
    const seeded = corpus.cases.find(
      ({ id }) => id === 'seeded-statuses-exchange-header-decoders',
    )!;
    const actual = compareOpenApiResponseHeaderMedia(seeded.before, seeded.after).diagnostics;
    const changed = seeded.expected.map((diagnostic, index) =>
      index === 0 && diagnostic.code !== 'inconclusive'
        ? { ...diagnostic, status: '201' }
        : diagnostic,
    ) as Diagnostic[];
    expect(score(actual, changed)).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
