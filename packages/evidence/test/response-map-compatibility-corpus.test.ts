import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { compareOpenApiResponseMapValues } from '../src/openapi-response-map-values.js';

type Diagnostic = ReturnType<typeof compareOpenApiResponseMapValues>['diagnostics'][number];
type Finding = Extract<Diagnostic, { code: 'incompatible-response-map-value-type' }>;
type Primitive = Finding['beforeType'];
type Media = { schema: { additionalProperties: { type: Primitive } } };
type Responses = Record<string, { content: Record<string, Media> }>;
type Document = { paths: { '/metrics': { get: { responses: Responses } } } };
interface CorpusCase {
  id: string;
  head: 'seeded' | 'clean';
  before: Document;
  after: Document;
  expected: Finding[];
}

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/response-map-compatibility-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

// Each old response type lists all new types its consumers can still accept.
const compatible: Record<Primitive, Primitive[]> = {
  boolean: ['boolean'],
  string: ['string'],
  integer: ['integer'],
  number: ['integer', 'number'],
};

function valueTypes(document: Document, status: string) {
  const { content } = document.paths['/metrics'].get.responses[status]!;
  return new Map(
    Object.entries(content).map(([media, { schema }]) => [
      media.toLowerCase(),
      schema.additionalProperties.type,
    ]),
  );
}

function tableLabels({ before, after }: CorpusCase) {
  const labels: Finding[] = [];
  for (const status of Object.keys(before.paths['/metrics'].get.responses)) {
    const current = valueTypes(after, status);
    for (const [mediaType, beforeType] of valueTypes(before, status)) {
      const afterType = current.get(mediaType);
      if (!afterType) throw new Error(`Missing retained map at ${status} ${mediaType}`);
      if (compatible[beforeType].includes(afterType)) continue;
      labels.push({
        code: 'incompatible-response-map-value-type',
        path: '/metrics',
        method: 'get',
        status,
        mediaType,
        location: 'additionalProperties',
        beforeType,
        afterType,
        evidenceLevel: 'static_tool',
      });
    }
  }
  return labels;
}

function replay({ id, before, after, expected }: CorpusCase) {
  const result = compareOpenApiResponseMapValues(before, after);
  expect(result.status, id).toBe('complete');
  const actual = result.diagnostics.map((diagnostic) => {
    if (diagnostic.code === 'inconclusive') throw new Error(`Inconclusive diagnostic in ${id}`);
    return diagnostic;
  });
  return { actual, expected };
}

function score(cases: { actual: Finding[]; expected: Finding[] }[]) {
  let truePositives = 0;
  let extras = 0;
  let misses = 0;
  for (const { actual, expected } of cases) {
    const remaining = [...expected];
    for (const observation of actual) {
      const index = remaining.findIndex((label) => isDeepStrictEqual(label, observation));
      if (index === -1) {
        extras++;
      } else {
        remaining.splice(index, 1);
        truePositives++;
      }
    }
    misses += remaining.length;
  }
  return {
    truePositives,
    extras,
    misses,
    precision: truePositives / (truePositives + extras),
    recall: truePositives / (truePositives + misses),
  };
}

describe('APIShield response map compatibility corpus v1', () => {
  it('checks the hand labels against the compatibility table before replay', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id, head }) => [id, head])).toEqual([
      ['mixed-response-changes', 'seeded'],
      ['widen-only-partial-detail', 'seeded'],
      ['narrow-only-partial-detail', 'clean'],
      ['unchanged-reordered-media', 'clean'],
    ]);
    for (const item of corpus.cases) {
      expect(item.expected, item.id).toStrictEqual(tableLabels(item));
      expect(item.expected.length > 0, item.id).toBe(item.head === 'seeded');
    }
  });

  it('matches full diagnostics once within each case, including clean controls', () => {
    const measured = score(corpus.cases.map(replay));
    console.info('APIShield response map compatibility', measured);
    expect(measured).toEqual({ truePositives: 4, extras: 0, misses: 0, precision: 1, recall: 1 });
  });

  it.each(['status', 'mediaType'] as const)(
    'penalizes swapping only the %s of two findings',
    (field) => {
      const mixed = corpus.cases.find(({ id }) => id === 'mixed-response-changes')!;
      const { actual, expected } = replay(mixed);
      const [first, second] = actual.filter((finding) =>
        field === 'status' ? finding.mediaType === 'application/json' : finding.status === '200',
      );
      if (!first || !second) throw new Error(`Missing pair for ${field} swap`);
      const swapped = actual.map((finding) => {
        if (finding === first) return { ...finding, [field]: second[field] };
        if (finding === second) return { ...finding, [field]: first[field] };
        return finding;
      });
      expect(score([{ actual: swapped, expected }])).toEqual({
        truePositives: 1,
        extras: 2,
        misses: 2,
        precision: 1 / 3,
        recall: 1 / 3,
      });
    },
  );

  it('consumes each observation and each label at most once', () => {
    const single = corpus.cases.find(({ id }) => id === 'widen-only-partial-detail')!;
    const { actual, expected } = replay(single);
    expect(score([{ actual: [...actual, ...actual], expected }])).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
    expect(score([{ actual, expected: [...expected, ...expected] }])).toEqual({
      truePositives: 1,
      extras: 0,
      misses: 1,
      precision: 1,
      recall: 0.5,
    });
  });
});
