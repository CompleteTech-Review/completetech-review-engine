import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareOpenApiParameterSerialization } from '../src/openapi-parameter-serialization.js';

type Diagnostic = ReturnType<typeof compareOpenApiParameterSerialization>['diagnostics'][number];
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
    '../../../fixtures/evaluation/query-serialization-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'style-explode-changes-across-repeated-identities',
  'implicit-defaults-equal-explicit-settings',
  'removed-operation-is-outside-comparison',
  'unsupported-reference-keeps-partition-inconclusive',
];

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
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

function permuteKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(permuteKeys);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .reverse()
        .map(([key, item]) => [key, permuteKeys(item)]),
    );
  }
  return value;
}

describe('APIShield query serialization corpus v1', () => {
  it('replays exact labels and scores complete comparisons one to one', () => {
    const corpus = loadCorpus();
    let total = { truePositives: 0, extras: 0, misses: 0 };
    let inconclusiveCases = 0;

    for (const item of corpus.cases) {
      const result = compareOpenApiParameterSerialization(item.before, item.after);
      const expectedStatus = item.expected.some(({ code }) => code === 'inconclusive')
        ? 'inconclusive'
        : 'complete';
      expect(result.status, `${item.id}: status`).toBe(expectedStatus);
      const measured = score(result.diagnostics, item.expected);
      expect(measured.extras, `${item.id}: extra labels`).toBe(0);
      expect(measured.misses, `${item.id}: missing labels`).toBe(0);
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
    console.info('APIShield query serialization complete-comparison scores', {
      ...total,
      precision,
      recall,
      inconclusiveCases,
    });
    expect(total).toEqual({ truePositives: 4, extras: 0, misses: 0 });
    expect(inconclusiveCases).toBe(1);
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('keeps output ordered when document keys are permuted and projects no prose or examples', () => {
    const item = loadCorpus().cases[0]!;
    const expected = item.expected;
    const result = compareOpenApiParameterSerialization(item.before, item.after);
    const permuted = compareOpenApiParameterSerialization(
      permuteKeys(item.before),
      permuteKeys(item.after),
    );
    expect(permuted.diagnostics).toEqual(result.diagnostics);
    expect(canonical(result.diagnostics)).not.toContain('Visible response prose');
    expect(canonical(result.diagnostics)).not.toContain('Description prose');
    expect(canonical(result.diagnostics)).not.toContain('private-looking');
    expect(result.diagnostics).toEqual(expected);
  });

  it('rejects a deliberately wrong identity label and scores the unsupported partition separately', () => {
    const corpus = loadCorpus();
    const seeded = corpus.cases[0]!;
    const actual = compareOpenApiParameterSerialization(seeded.before, seeded.after).diagnostics;
    const firstLabel = seeded.expected[0] as Extract<
      Diagnostic,
      { code: 'changed-parameter-serialization' }
    >;
    const wrong: Diagnostic[] = [{ ...firstLabel, method: 'put' }];
    expect(score(actual, wrong)).toEqual({
      truePositives: 0,
      extras: 4,
      misses: 1,
      precision: 0,
      recall: 0,
    });

    const unsupported = corpus.cases.find(
      ({ id }) => id === 'unsupported-reference-keeps-partition-inconclusive',
    )!;
    const result = compareOpenApiParameterSerialization(unsupported.before, unsupported.after);
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual(unsupported.expected);
  });
});
