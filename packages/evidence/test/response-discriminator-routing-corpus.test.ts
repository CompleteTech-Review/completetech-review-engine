import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareOpenApiResponseDiscriminators } from '../src/openapi-response-discriminator.js';

type Descriptor = {
  path: string;
  method: string;
  status: string;
  mediaType: string;
  propertyName: string;
  alternatives: string[];
  mapping: Record<string, string>;
};
type Diagnostic = { code: string; [key: string]: unknown };
type Case = {
  id: string;
  schemas: string[];
  before: Descriptor[];
  after: Descriptor[];
  expected: Diagnostic[];
  expectedStatus?: 'inconclusive';
};
type Corpus = { version: number; cases: Case[] };

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/response-discriminator-routing-v1/corpus.json',
    import.meta.url,
  ),
);

function document(schemas: string[], descriptors: Descriptor[]) {
  const paths: Record<
    string,
    Record<string, { responses: Record<string, { content: Record<string, unknown> }> }>
  > = {};
  for (const item of descriptors) {
    const operation = ((paths[item.path] ??= {})[item.method] ??= { responses: {} });
    const response = (operation.responses[item.status] ??= { content: {} });
    response.content[item.mediaType] = {
      schema: {
        oneOf: item.alternatives.map((name) => ({ $ref: `#/components/schemas/${name}` })),
        discriminator: {
          propertyName: item.propertyName,
          mapping: Object.fromEntries(
            Object.entries(item.mapping).map(([value, name]) => [
              value,
              `#/components/schemas/${name}`,
            ]),
          ),
        },
      },
    };
  }
  return {
    openapi: '3.0.3',
    paths,
    components: { schemas: Object.fromEntries(schemas.map((name) => [name, { type: 'object' }])) },
  };
}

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
    if (index >= 0) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  return { truePositives, falsePositives: actual.length - truePositives, misses: remaining.length };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id)).toEqual([
    'multi-status-media-routing-changes',
    'reorder-and-add-value-clean',
    'same-discriminator-other-operation-scope',
    'implicit-mapping-inconclusive',
    'unresolved-target-inconclusive',
  ]);
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

function evaluate(item: Case) {
  return compareOpenApiResponseDiscriminators(
    document(item.schemas, item.before),
    document(item.schemas, item.after),
  );
}

describe('OpenAPI response discriminator routing corpus v1', () => {
  it('scores independently labeled diagnostics one to one by full response and change identity', () => {
    const corpus = loadCorpus();
    const totals = { truePositives: 0, falsePositives: 0, misses: 0 };
    let comparisons = 0;
    let inconclusiveCases = 0;
    for (const item of corpus.cases) {
      const result = evaluate(item);
      expect(result.status, `${item.id}: status`).toBe(item.expectedStatus ?? 'complete');
      if (item.expectedStatus === 'inconclusive') {
        inconclusiveCases++;
        expect(item.expected).toEqual([]);
        expect(result.diagnostics).toEqual([{ code: 'inconclusive' }]);
      } else {
        const measured = score(result.diagnostics, item.expected);
        expect(measured.falsePositives, `${item.id}: false positives`).toBe(0);
        expect(measured.misses, `${item.id}: misses`).toBe(0);
        comparisons++;
        totals.truePositives += measured.truePositives;
        totals.falsePositives += measured.falsePositives;
        totals.misses += measured.misses;
      }
    }
    const precision = totals.truePositives / (totals.truePositives + totals.falsePositives);
    const recall = totals.truePositives / (totals.truePositives + totals.misses);
    console.info('OpenAPI response discriminator routing scores', {
      ...totals,
      precision,
      recall,
      comparisons,
      inconclusiveCases,
    });
    expect(totals).toEqual({ truePositives: 4, falsePositives: 0, misses: 0 });
    expect({ precision, recall, comparisons, inconclusiveCases }).toEqual({
      precision: 1,
      recall: 1,
      comparisons: 3,
      inconclusiveCases: 2,
    });
  });

  it('keeps both clean controls free of diagnostics', () => {
    for (const item of loadCorpus().cases.filter(({ id }) => id.endsWith('-clean'))) {
      expect(evaluate(item).diagnostics, item.id).toEqual([]);
    }
  });

  it('treats a wrong status identity as one false positive and one miss', () => {
    const item = loadCorpus().cases[0]!;
    const actual = evaluate(item).diagnostics;
    const changed = item.expected.map((label, index) =>
      index === 0 ? { ...label, status: '201' } : label,
    );
    expect(score(actual, changed)).toEqual({ truePositives: 2, falsePositives: 1, misses: 1 });
  });
});
