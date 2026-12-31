import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareOpenApiParameterNullability } from '../src/openapi-parameter-nullability.js';

type Diagnostic = { code: string; path?: string; method?: string; [key: string]: unknown };
interface Case {
  id: string;
  status: 'determinate' | 'unavailable';
  before: unknown;
  after: unknown;
  expected: Diagnostic[];
}
interface Corpus {
  version: number;
  cases: Case[];
}
const path = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/parameter-nullability-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'two-method-attributions',
  'path-inheritance-and-operation-override',
  'same-name-query-and-header',
  'false-omission-and-optionality-controls',
  'clean-head',
  'unsupported-schema-reference',
  'ambiguous-duplicate-parameters',
];

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

function score(actual: readonly Diagnostic[], expected: readonly Diagnostic[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(observation));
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

function corpus(): Corpus {
  const loaded = JSON.parse(readFileSync(path, 'utf8')) as Corpus;
  expect(loaded.version).toBe(1);
  expect(loaded.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(loaded.cases.map(({ id }) => id)).size).toBe(loaded.cases.length);
  return loaded;
}

describe('OpenAPI parameter nullability paired corpus v1', () => {
  it('replays independently labeled cases and measures determinate precision and recall', () => {
    const cases = corpus().cases;
    let truePositives = 0;
    let extras = 0;
    let misses = 0;
    let determinateCases = 0;
    let unavailableCases = 0;

    for (const item of cases) {
      const result = compareOpenApiParameterNullability(item.before, item.after);
      if (item.status === 'unavailable') {
        unavailableCases++;
        expect(result.status, item.id).toBe('inconclusive');
        expect(result.diagnostics).toEqual(item.expected);
        continue;
      }
      determinateCases++;
      expect(result.status, item.id).toBe('complete');
      const measured = score(result.diagnostics, item.expected);
      truePositives += measured.truePositives;
      extras += measured.extras;
      misses += measured.misses;
      expect(measured.extras, `${item.id}: extras`).toBe(0);
      expect(measured.misses, `${item.id}: misses`).toBe(0);
    }

    const precision = truePositives / (truePositives + extras);
    const recall = truePositives / (truePositives + misses);
    console.info('OpenAPI parameter nullability determinate scores', {
      truePositives,
      extras,
      misses,
      precision,
      recall,
      determinateCases,
      unavailableCases,
    });
    expect({ truePositives, extras, misses, precision, recall }).toEqual({
      truePositives: 8,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(determinateCases).toBe(5);
    expect(unavailableCases).toBe(2);
  });

  it('rejects wrong labels and swapped operation attribution even when totals match', () => {
    const seeded = corpus().cases.find(({ id }) => id === 'two-method-attributions')!;
    const actual = compareOpenApiParameterNullability(seeded.before, seeded.after).diagnostics;
    const wrong = [{ ...seeded.expected[0]!, method: 'put' }];
    expect(score([actual[0]!], wrong)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });

    const swapped = actual.map((diagnostic) => {
      if (!('path' in diagnostic)) throw new Error('expected a determinate diagnostic');
      return diagnostic.path === '/alpha'
        ? { ...diagnostic, path: '/beta', method: 'post' }
        : { ...diagnostic, path: '/alpha', method: 'get' };
    });
    expect(swapped).toHaveLength(actual.length);
    expect(score(swapped, seeded.expected)).toEqual({
      truePositives: 0,
      extras: 2,
      misses: 2,
      precision: 0,
      recall: 0,
    });
    expect(swapped.map(({ code }) => code)).toEqual(actual.map(({ code }) => code));
  });
});
