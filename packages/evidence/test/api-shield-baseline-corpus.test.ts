import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareOpenApiOperations } from '../src/openapi-operation-delta.js';

type Diagnostic = ReturnType<typeof compareOpenApiOperations>['diagnostics'][number];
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
  new URL('../../../fixtures/evaluation/api-shield-baseline-v1/corpus.json', import.meta.url),
);
const requiredIds = [
  'seeded-removed-post-retains-get',
  'seeded-new-required-query-identity',
  'optional-addition-is-clean',
  'corrected-seeded-revision',
  'clean-head-adds-operation-and-optional-parameter',
  'unsupported-suppresses-partial-removal',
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

describe('APIShield baseline corpus v1', () => {
  it('runs every labeled case and reports exact diagnostic scores', () => {
    const corpus = loadCorpus();
    let total = { truePositives: 0, extras: 0, misses: 0 };
    let inconclusiveCases = 0;

    for (const item of corpus.cases) {
      const result = compareOpenApiOperations(item.before, item.after);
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
    console.info('APIShield complete-comparison diagnostic scores', {
      ...total,
      precision,
      recall,
      inconclusiveCases,
    });
    expect(total).toEqual({ truePositives: 2, extras: 0, misses: 0 });
    expect(inconclusiveCases).toBe(1);
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('fails exact matching for a changed label and gives no partial credit when inconclusive', () => {
    const corpus = loadCorpus();
    const seeded = corpus.cases.find(({ id }) => id === 'seeded-removed-post-retains-get')!;
    const actual = compareOpenApiOperations(seeded.before, seeded.after).diagnostics;
    const changed = [{ ...seeded.expected[0]!, method: 'get' } as Diagnostic];
    expect(score(actual, changed)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });

    const unsupported = corpus.cases.find(
      ({ id }) => id === 'unsupported-suppresses-partial-removal',
    )!;
    const result = compareOpenApiOperations(unsupported.before, unsupported.after);
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
    expect(score(result.diagnostics, unsupported.expected)).toMatchObject({
      truePositives: 1,
      extras: 0,
      misses: 0,
    });
  });
});
