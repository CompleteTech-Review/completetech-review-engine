import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { compareOpenApiRequestArrayUniqueDefaults } from '../src/openapi-request-array-unique-default.js';

type Result = ReturnType<typeof compareOpenApiRequestArrayUniqueDefaults>;
type Diagnostic = Result['diagnostics'][number];
type Primitive = boolean | number | string;
type Properties = Record<string, { type: 'array'; default: Primitive[]; uniqueItems?: boolean }>;
interface Case {
  id: string;
  path: string;
  method: 'post' | 'patch';
  before: Properties;
  after: Properties;
  status: Result['status'];
  expected: Diagnostic[];
}

const fixture = new URL(
  '../../../fixtures/evaluation/array-default-uniqueness-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(fixture, 'utf8')) as { version: number; cases: Case[] };

function replay({ path, method, before, after }: Case) {
  function document(properties: Properties) {
    return {
      openapi: '3.1.0',
      paths: {
        [path]: {
          [method]: {
            requestBody: {
              content: { 'application/json': { schema: { type: 'object', properties } } },
            },
            responses: { '204': { description: 'Saved' } },
          },
        },
      },
    };
  }
  return compareOpenApiRequestArrayUniqueDefaults(document(before), document(after));
}

// Strict equality keeps primitive types distinct. Enumerate all i < j independently
// of the comparator's key encoding, then count a colliding property only once.
function equalPairs(values: Primitive[]) {
  const pairs: [number, number][] = [];
  for (let i = 0; i < values.length; i++) {
    for (let j = i + 1; j < values.length; j++) {
      if (values[i] === values[j]) pairs.push([i, j]);
    }
  }
  return pairs;
}

function conflicts({ path, method, before, after }: Case) {
  const labels: Diagnostic[] = [];
  for (const [property, next] of Object.entries(after)) {
    const previous = before[property];
    if (!previous || previous.uniqueItems === true || next.uniqueItems !== true) continue;
    const retained =
      previous.default.length === next.default.length &&
      previous.default.every((value, i) => value === next.default[i]);
    if (retained && equalPairs(next.default).length > 0) {
      labels.push({
        code: 'duplicate-array-default-with-unique-items',
        path,
        method,
        property,
        evidenceLevel: 'static_tool',
      });
    }
  }
  return labels;
}

function score(actual: readonly Diagnostic[], expected: readonly Diagnostic[]) {
  const unmatched = [...expected];
  for (const diagnostic of actual) {
    const index = unmatched.findIndex((label) => isDeepStrictEqual(label, diagnostic));
    if (index >= 0) unmatched.splice(index, 1);
  }
  const truePositives = expected.length - unmatched.length;
  return { truePositives, extras: actual.length - truePositives, misses: unmatched.length };
}

describe('APIShield array default uniqueness corpus v1', () => {
  it('keeps the seeded comparisons, clean controls and inconclusive case', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'already-active-constraint',
      'boolean-collision-reordered-properties',
      'corrected-default',
      'distinct-primitive-types',
      'numeric-collisions',
      'reordered-default',
      'unsupported-item-reference',
    ]);
  });

  it('checks the stored labels independently and scores exact evidence within each case', () => {
    const totals = { truePositives: 0, extras: 0, misses: 0, clean: 0, inconclusive: 0 };
    for (const item of corpus.cases) {
      const { id, status, expected } = item;
      if (status === 'complete') expect(conflicts(item), id).toStrictEqual(expected);
      const result = replay(item);
      expect(result.validatorVersion, id).toBe('1.0.0');
      expect(result.status, id).toBe(status);
      if (status === 'inconclusive') {
        expect(id).toBe('unsupported-item-reference');
        expect(expected).toStrictEqual([{ code: 'inconclusive' }]);
        expect(result.diagnostics, id).toStrictEqual(expected);
        totals.inconclusive++;
        continue;
      }

      const measured = score(result.diagnostics, expected);
      expect(measured, id).toEqual({ truePositives: expected.length, extras: 0, misses: 0 });
      if (expected.length === 0) totals.clean++;
      totals.truePositives += measured.truePositives;
      totals.extras += measured.extras;
      totals.misses += measured.misses;
    }

    const precision = totals.truePositives / (totals.truePositives + totals.extras);
    const recall = totals.truePositives / (totals.truePositives + totals.misses);
    console.info('APIShield local array default uniqueness', { ...totals, precision, recall });
    expect(totals).toEqual({ truePositives: 3, extras: 0, misses: 0, clean: 4, inconclusive: 1 });
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('counts three equal pairs in weights but matches its diagnostic only once', () => {
    const item = corpus.cases.find(({ id }) => id === 'numeric-collisions')!;
    expect(equalPairs(item.after.weights!.default)).toEqual([
      [0, 2],
      [0, 3],
      [2, 3],
    ]);
    const { diagnostics } = replay(item);
    const weights = diagnostics.find((d) => d.code !== 'inconclusive' && d.property === 'weights')!;
    expect(score([...diagnostics, weights], item.expected)).toEqual({
      truePositives: 2,
      extras: 1,
      misses: 0,
    });
  });

  it('counts one miss and one extra for a label on the clean sibling', () => {
    const item = corpus.cases.find(({ id }) => id === 'boolean-collision-reordered-properties')!;
    const misplaced = item.expected.map((label) => ({ ...label, property: 'fallbackFlags' }));
    expect(score(replay(item).diagnostics, misplaced)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
    });
  });
});
