import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareOpenApiResponseProperties } from '../src/openapi-response-properties.js';
import { compareOpenApiResponseTypes } from '../src/openapi-response-types.js';

type Diagnostic =
  | ReturnType<typeof compareOpenApiResponseProperties>['diagnostics'][number]
  | ReturnType<typeof compareOpenApiResponseTypes>['diagnostics'][number];
interface Case {
  id: string;
  head: 'seeded' | 'clean' | 'incomplete';
  before: unknown;
  after: unknown;
  expectedProperties: Diagnostic[];
  expectedTypes: Diagnostic[];
}
interface Corpus {
  version: number;
  cases: Case[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/response-property-contract-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'seeded-requiredness-and-type-drift',
  'clean-property-contract-restored',
  'unsupported-response-schema-reference',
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

describe('APIShield response property contract corpus v1', () => {
  it('replays independent property and primitive type labels', () => {
    const corpus = loadCorpus();
    const totals = {
      properties: { truePositives: 0, extras: 0, misses: 0 },
      types: { truePositives: 0, extras: 0, misses: 0 },
    };
    let incompleteCases = 0;

    for (const item of corpus.cases) {
      const properties = compareOpenApiResponseProperties(item.before, item.after);
      const types = compareOpenApiResponseTypes(item.before, item.after);
      const incomplete = item.head === 'incomplete';
      expect(properties.status, `${item.id}: property status`).toBe(
        incomplete ? 'inconclusive' : 'complete',
      );
      expect(types.status, `${item.id}: type status`).toBe(
        incomplete ? 'inconclusive' : 'complete',
      );
      const propertyScore = score(properties.diagnostics, item.expectedProperties);
      const typeScore = score(types.diagnostics, item.expectedTypes);
      expect(propertyScore.extras, `${item.id}: extra property diagnostics`).toBe(0);
      expect(propertyScore.misses, `${item.id}: missing property diagnostics`).toBe(0);
      expect(typeScore.extras, `${item.id}: extra type diagnostics`).toBe(0);
      expect(typeScore.misses, `${item.id}: missing type diagnostics`).toBe(0);
      if (incomplete) {
        incompleteCases++;
        continue;
      }
      for (const [key, value] of Object.entries(propertyScore)) {
        if (key === 'precision' || key === 'recall') continue;
        totals.properties[key as keyof typeof totals.properties] += value as number;
      }
      for (const [key, value] of Object.entries(typeScore)) {
        if (key === 'precision' || key === 'recall') continue;
        totals.types[key as keyof typeof totals.types] += value as number;
      }
    }

    const propertyPrecision =
      totals.properties.truePositives /
      (totals.properties.truePositives + totals.properties.extras);
    const propertyRecall =
      totals.properties.truePositives /
      (totals.properties.truePositives + totals.properties.misses);
    const typePrecision =
      totals.types.truePositives / (totals.types.truePositives + totals.types.extras);
    const typeRecall =
      totals.types.truePositives / (totals.types.truePositives + totals.types.misses);
    console.info('APIShield response property contract complete-case scores', {
      properties: { ...totals.properties, precision: propertyPrecision, recall: propertyRecall },
      types: { ...totals.types, precision: typePrecision, recall: typeRecall },
      incompleteCases,
    });
    expect(totals.properties).toEqual({ truePositives: 2, extras: 0, misses: 0 });
    expect(totals.types).toEqual({ truePositives: 2, extras: 0, misses: 0 });
    expect(incompleteCases).toBe(1);
    expect(propertyPrecision).toBe(1);
    expect(propertyRecall).toBe(1);
    expect(typePrecision).toBe(1);
    expect(typeRecall).toBe(1);
  });

  it('counts a wrong status as one extra and one miss even when counts match', () => {
    const seeded = loadCorpus().cases.find(
      ({ id }) => id === 'seeded-requiredness-and-type-drift',
    )!;
    const actual = compareOpenApiResponseTypes(seeded.before, seeded.after).diagnostics;
    const wrongStatus = seeded.expectedTypes.map((label) =>
      'status' in label && label.method === 'get' ? { ...label, status: '206' } : label,
    );
    expect(actual).toHaveLength(wrongStatus.length);
    expect(score(actual, wrongStatus)).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
