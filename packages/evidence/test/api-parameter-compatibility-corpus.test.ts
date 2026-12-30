import { describe, expect, it } from 'vitest';
import { compareOpenApiParameterSerialization } from '../src/openapi-parameter-serialization.js';
import { compareOpenApiParameterTypes } from '../src/openapi-parameter-types.js';

type Diagnostic = { code: string; [key: string]: unknown };
type Comparison = { status: 'complete' | 'inconclusive'; diagnostics: readonly Diagnostic[] };
type Comparator = 'serialization' | 'types';
type RevisionPair = { before: unknown; after: unknown };
interface CorpusCase {
  id: string;
  kind: 'seeded' | 'corrected' | 'clean' | 'unsupported';
  revisions: Record<Comparator, RevisionPair>;
  labels: Record<Comparator, Diagnostic[]>;
}

const document = (paths: unknown) => ({
  openapi: '3.0.3',
  info: { title: 'Synthetic APIShield corpus', version: '1.0.0' },
  paths,
});
const array = (name: string, style?: string) => ({
  name,
  in: 'query',
  ...(style === undefined ? {} : { style }),
  schema: { type: 'array', items: { type: 'string' } },
});
const primitive = (name: string, type: string, required = false) => ({
  name,
  in: 'query',
  required,
  schema: { type },
});

// Each view is a projection of one synthetic revision pair. The existing
// comparators intentionally reject retained parameters outside their subset.
const seededSerialization = {
  before: document({
    '/items': {
      parameters: [array('tags')],
      get: { parameters: [array('tags')] },
      post: {},
    },
  }),
  after: document({
    '/items': {
      parameters: [array('tags', 'spaceDelimited')],
      // Explicit form is the same effective default and shields this operation.
      get: { parameters: [array('tags', 'form')] },
      post: {},
    },
  }),
};
const seededTypes = {
  before: document({
    '/items': {
      parameters: [primitive('count', 'integer')],
      get: { parameters: [primitive('count', 'boolean')] },
      post: {},
    },
  }),
  after: document({
    '/items': {
      parameters: [primitive('count', 'string')],
      get: { parameters: [primitive('count', 'boolean')] },
      post: {},
    },
  }),
};

const serialLabel: Diagnostic = {
  code: 'changed-parameter-serialization',
  path: '/items',
  method: 'post',
  parameter: { name: 'tags', in: 'query' },
  before: { style: 'form', explode: true },
  after: { style: 'spaceDelimited', explode: false },
  evidenceLevel: 'static_tool',
};
const typeLabel: Diagnostic = {
  code: 'changed-parameter-type',
  path: '/items',
  method: 'post',
  parameter: { name: 'count', in: 'query' },
  oldType: 'integer',
  newType: 'string',
  evidenceLevel: 'static_tool',
};

const cleanSerialization = {
  before: document({ '/items': { get: { parameters: [array('tags')] } } }),
  after: document({ '/items': { get: { parameters: [array('tags', 'form')] } } }),
};
const cleanTypes = {
  before: document({ '/items': { get: { parameters: [primitive('count', 'integer')] } } }),
  after: document({ '/items': { get: { parameters: [primitive('count', 'integer')] } } }),
};
const unsupportedSerialization = {
  before: document({ '/items': { get: { parameters: [array('tags')] } } }),
  after: document({
    '/items': {
      get: {
        parameters: [{ name: 'tags', in: 'query', schema: { $ref: '#/components/schemas/Tags' } }],
      },
    },
  }),
};
const unsupportedTypes = {
  before: document({ '/items': { get: { parameters: [primitive('count', 'integer')] } } }),
  after: document({
    '/items': {
      get: {
        parameters: [
          { name: 'count', in: 'query', schema: { $ref: '#/components/schemas/Count' } },
        ],
      },
    },
  }),
};

const corpus: CorpusCase[] = [
  {
    id: 'seeded-retained-parameter-changes',
    kind: 'seeded',
    revisions: { serialization: seededSerialization, types: seededTypes },
    labels: { serialization: [serialLabel], types: [typeLabel] },
  },
  {
    id: 'corrected-head',
    kind: 'corrected',
    revisions: { serialization: cleanSerialization, types: cleanTypes },
    labels: { serialization: [], types: [] },
  },
  {
    id: 'clean-head',
    kind: 'clean',
    revisions: { serialization: cleanSerialization, types: cleanTypes },
    labels: { serialization: [], types: [] },
  },
  {
    id: 'unsupported-reference',
    kind: 'unsupported',
    revisions: { serialization: unsupportedSerialization, types: unsupportedTypes },
    labels: { serialization: [{ code: 'inconclusive' }], types: [{ code: 'inconclusive' }] },
  },
];

const comparators: Record<Comparator, (before: unknown, after: unknown) => Comparison> = {
  serialization: compareOpenApiParameterSerialization,
  types: compareOpenApiParameterTypes,
};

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
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(diagnostic));
    if (index >= 0) {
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

function evaluate(item: CorpusCase, comparator: Comparator): Comparison {
  const pair = item.revisions[comparator];
  return comparators[comparator](pair.before, pair.after);
}

describe('APIShield retained parameter compatibility corpus v1', () => {
  it('matches independently labeled seeded, corrected, clean and unsupported cases', () => {
    expect(corpus.map(({ id }) => id)).toEqual([
      'seeded-retained-parameter-changes',
      'corrected-head',
      'clean-head',
      'unsupported-reference',
    ]);
    for (const item of corpus) {
      for (const comparator of Object.keys(comparators) as Comparator[]) {
        const result = evaluate(item, comparator);
        const expected = item.labels[comparator];
        const unsupported = item.kind === 'unsupported';
        expect(result.status, `${item.id}/${comparator} status`).toBe(
          unsupported ? 'inconclusive' : 'complete',
        );
        expect(score(result.diagnostics, expected), `${item.id}/${comparator} labels`).toEqual({
          truePositives: expected.length,
          extras: 0,
          misses: 0,
          precision: expected.length ? 1 : null,
          recall: expected.length ? 1 : null,
        });
      }
    }
  });

  it('counts duplicate diagnostics and incorrect parameter labels as comparison failures', () => {
    const seeded = corpus.find(({ kind }) => kind === 'seeded')!;
    const expected = seeded.labels.serialization;
    const actual = evaluate(seeded, 'serialization').diagnostics;
    expect(score([...actual, ...actual], expected)).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
    expect(
      score([{ ...expected[0]!, parameter: { name: 'wrong', in: 'query' } }, ...[]], expected),
    ).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
